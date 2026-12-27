#!/usr/bin/env node
// 魔搭 ModelScope 多账号「每日领取」巡检 + 状态落盘。
//
// 规则（2026-11 官方）：每日登录自动发 200 魔粒（短期 24h），绑定阿里云账号再自动 +50，
// 没有需要手点的「签到」按钮 —— 所以这里做的是「用登录态把当天额度打出来 + 记余额」，
// 而不是点按钮。真正的失败形态只有两种：登录态过期、没绑阿里云。
//
// 用法：
//   node scripts/modelscope-checkin.mjs            # 巡检全部账号（先从浏览器自动刷新登录态）并写 state/modelscope-checkin.json
//   node scripts/modelscope-checkin.mjs --account 1 # 只跑号1
//   node scripts/modelscope-checkin.mjs --warm     # 今日额度没发时，用 CDP 开标签页催一次（含轮询等到账）
//   node scripts/modelscope-checkin.mjs --no-refresh # 不刷 Cookie，直接用已有登录态文件
//   node scripts/modelscope-checkin.mjs --json     # 只打印 JSON（给桥接接口复用）
//
// 账号来源：state/modelscope-session.json（号1）、state/modelscope-session-2.json（号2）
// 登录态失效时退出码 2，并在 state 文件里标 needLogin —— 不静默失败。
import fs from 'node:fs';
import path from 'node:path';
import { refreshSession, ensureBrowser, closeBrowser, BROWSERS } from './ms-cdp.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const STATE_DIR = path.join(ROOT, 'state');
const OUT = path.join(STATE_DIR, 'modelscope-checkin.json');

const ACCOUNTS = [
  // 端口一律从 BROWSERS 取，别在这里再写一遍数字 —— 两处硬编码必然漂移（2026-11-26 号1 换口后就踩过）
  { key: 'ms1', label: '号1', session: 'modelscope-session.json', cdpPort: BROWSERS.ms1.port, userDataDir: BROWSERS.ms1.userDataDir, offScreen: false },
  { key: 'ms2', label: '号2', session: 'modelscope-session-2.json', cdpPort: BROWSERS.ms2.port, userDataDir: BROWSERS.ms2.userDataDir, offScreen: true },
  { key: 'ms3', label: '号3', session: 'modelscope-session-3.json', cdpPort: BROWSERS.ms3.port, userDataDir: BROWSERS.ms3.userDataDir, offScreen: true },
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const BASE = 'https://modelscope.cn';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本机调试口不能走系统代理
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
const onlyAccount = val('--account');
const doWarm = has('--warm');
const jsonOnly = has('--json');
const noRefresh = has('--no-refresh'); // 默认每次都从浏览器刷 Cookie；调试时可关

function readJson(p, def = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; }
}

function cookieHeader(session) {
  const list = Array.isArray(session?.cookies) ? session.cookies : [];
  return list.filter((c) => /modelscope/.test(c.domain)).map((c) => `${c.name}=${c.value}`).join('; ');
}

async function api(cookie, p, opts = {}) {
  const r = await fetch(BASE + p, {
    method: opts.method || 'GET',
    headers: {
      Cookie: cookie,
      'User-Agent': UA,
      Accept: 'application/json',
      Referer: BASE + '/',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeout || 15000),
  });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON 就留 null */ }
  return { status: r.status, body, text };
}

// 列出实例里当前的 page 标签（CDP /json/list）。
// 查询失败（非 2xx / 超时 / JSON 解析失败）返回 null；必须与"成功查到空列表"区分——
// 否则回读失败被当成空数组，closeTab 会误判标签已消失、把残留计为已清。
async function listTabs(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const list = await r.json();
    return list.filter((t) => t.type === 'page');
  } catch { return null; }
}

// 关单个标签并确认它真的消失；关掉返回 true，失败/仍在/回读失败返回 false
async function closeTab(port, tabId) {
  if (!tabId) return false;
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${tabId}`, { method: 'PUT', signal: AbortSignal.timeout(4000) });
    await sleep(300);
    const left = await listTabs(port);
    if (left === null) return false; // 回读失败：不能确认标签已消失，按未关掉处理（触发重试）
    return !left.some((t) => t.id === tabId);
  } catch { return false; }
}

// 清掉本实例里残留的 modelscope 标签（about:blank 与其他站点不动）。
// 复用已有浏览器实例时，上一轮若有关不掉的标签会留在里面，跨巡检累积成标签堆积。
// 这三个 profile 是脚本专用隔离配置，用户不在里面手动浏览，可安全按域名清理。
async function cleanupModelscopeTabs(port) {
  const tabs = await listTabs(port);
  if (tabs === null) return 0; // 回读失败：保守不把残留计为已清，留待下一轮再试
  let closed = 0;
  for (const t of tabs) {
    if (/modelscope\.(cn|com)/.test(t.url) && t.url !== 'about:blank') {
      if (await closeTab(port, t.id)) closed++;
    }
  }
  return closed;
}

// 当日额度没发出来时，用 CDP 在已开的浏览器里开个标签访问一次魔粒页（页面加载会触发服务端「登录」记账）。
async function warmViaCdp(port, url = BASE + '/magicube/usage', waitMs = 7000) {
  try {
    const v = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
    if (!v.ok) return { ok: false, reason: `CDP ${port} 不可用` };
  } catch (e) {
    return { ok: false, reason: `CDP ${port} 未开（${e.message.slice(0, 40)}）` };
  }
  let tab = null;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT', signal: AbortSignal.timeout(8000) });
    tab = await r.json();
  } catch (e) {
    return { ok: false, reason: `开标签失败 ${e.message.slice(0, 40)}` };
  }
  await sleep(waitMs);
  // 旧版关标签是 fire-and-forget：关闭失败被静默吞掉，标签残留跨巡检累积。
  // 现在必须确认关掉，失败重试一次；收尾再清一遍本实例残留的 modelscope 标签。
  let closed = tab?.id ? await closeTab(port, tab.id) : false;
  if (!closed && tab?.id) closed = await closeTab(port, tab.id);
  const left = await cleanupModelscopeTabs(port);
  return { ok: true, reason: `已在 ${port} 打开魔粒页 ${Math.round(waitMs / 1000)}s` + (left ? `，清残留 ${left} 个` : '') };
}

async function runAccount(acc) {
  const file = path.join(STATE_DIR, acc.session);
  const row = {
    key: acc.key, label: acc.label, sessionFile: path.basename(file),
    nickname: '', uid: '', balance: null, bound: false, yunName: '',
    dailyActive: null, dailyBind: null, needLogin: false, ok: false,
    message: '', warmed: '', session: '', at: new Date().toISOString(),
  };

  // 0) 自动登录（2026-11-25 改：今日已领且登录态有效时不再拉浏览器）。
  //    原逻辑每次巡检都 refreshSession() → ensureBrowser()，CDP 端口没开就 spawn 一个有窗口 Edge，
  //    哪怕当天魔粒早到账了也一样弹 —— 老大反馈「签完了还一直启动浏览器」。
  //    新逻辑先用存档 Cookie 做两个只读探针（users/info + earn/rules）：
  //      · 身份有效（HTTP 200 + user_id）且今日 200 魔粒 used>0 → 判定无需刷新，跳过浏览器；
  //      · 其余情况（登录过期 / 今日没领 / 探针异常）→ 照旧 refreshSession 补登录态，不影响补领。
  //    注意：这一步不能只看 state 里的旧戳，必须实时问服务端 —— 存档 Cookie 可能已过期，
  //    误判会导致「明明没领却跳过」，所以探测失败一律走原路径。
  let skipRefresh = false;
  if (!noRefresh) {
    const saved = readJson(file);
    const savedCookie = cookieHeader(saved);
    if (savedCookie) {
      try {
        const [infoProbe, rulesProbe] = await Promise.all([
          api(savedCookie, '/api/v1/users/info'),
          api(savedCookie, '/openapi/v1/magicubes/earn/rules'),
        ]);
        const d = infoProbe.body?.Data;
        const rules = Array.isArray(rulesProbe.body?.data) ? rulesProbe.body.data : [];
        const active = rules.find((x) => x.rule_key === 'daily_active');
        skipRefresh = infoProbe.status === 200 && !!d?.user_id && Number(active?.today_used) > 0;
      } catch { /* 探针失败 → 走原路径刷新，不冒险跳过 */ }
    }
  }
  if (skipRefresh) {
    row.session = '存档 Cookie 有效且今日已领，跳过浏览器刷新';
  } else if (!noRefresh) {
    try {
      // 2026-11-26：刷新登录态改 headless（不开窗口、不导航魔搭页面，只做 Storage.getCookies），
      // 且只关「本次自己拉起的」那个实例 —— 用户本来开着的 Edge 不碰。
      const r = await refreshSession(acc.cdpPort, file, {
        userDataDir: acc.userDataDir, headless: true, closeWhenStarted: true,
      });
      row.session = r.reason + (r.started ? '（浏览器由脚本拉起）' : '');
    } catch (e) {
      row.session = '刷新登录态异常：' + String(e?.message || e).slice(0, 60);
    }
  }

  const session = readJson(file);
  if (!session || !Array.isArray(session.cookies) || !session.cookies.length) {
    row.needLogin = true;
    row.message = '还没有登录态文件（需要在这个号的浏览器窗口里登录一次）';
    return row;
  }
  const cookie = cookieHeader(session);
  if (!cookie) { row.needLogin = true; row.message = '登录态文件里没有 modelscope 域 Cookie'; return row; }

  // 1) 登录态探针：users/info 是最轻的身份接口
  let info;
  try {
    info = await api(cookie, '/api/v1/users/info');
  } catch (e) {
    row.message = `用户接口不通：${e.message.slice(0, 60)}`;
    return row;
  }
  const d = info.body?.Data;
  if (info.status !== 200 || !d || !d.user_id) {
    row.needLogin = true;
    row.message = `登录态失效（HTTP ${info.status}${info.body?.Message ? '：' + String(info.body.Message).slice(0, 40) : ''}）`;
    return row;
  }
  row.nickname = d.user_name || '';
  row.uid = String(d.user_id || '');

  // 2) 阿里云绑定
  try {
    const b = await api(cookie, '/api/v1/users/binding/check');
    const bd = b.body?.Data || {};
    row.bound = bd.IsBindingYun === true;
    row.yunName = bd.YunInfo?.login_name || '';
  } catch { /* 绑不绑不影响后面读余额 */ }

  // 3) 每日发放状态（today_used=1 表示今天这笔已经到账）
  try {
    const e = await api(cookie, '/openapi/v1/magicubes/earn/rules');
    const rules = Array.isArray(e.body?.data) ? e.body.data : [];
    const pick = (k) => rules.find((x) => x.rule_key === k) || null;
    const fmt = (r) => (r ? { used: Number(r.today_used) || 0, amount: Number(r.amount) || 0, earned: Number(r.today_earned_amount) || 0 } : null);
    row.dailyActive = fmt(pick('daily_active'));
    row.dailyBind = fmt(pick('aliyun_bindlogin'));
  } catch { /* 规则接口挂了就只看余额 */ }

  // 4) 今日没发 → 用浏览器催一次（--warm 才做，避免每次都开标签）
  //    实测发放不是页面加载瞬间到账，会晚几秒到几十秒，所以要轮询等，不能开完标签读一次就判失败。
  //    2026-11-26：以前这一步默认「浏览器已开」，没开就直接报 CDP 未开、催了个寂寞；
  //    现在先确保浏览器在（窗口挪到屏幕外，不抢注意力），催完到账就把自己拉起的那个关掉，
  //    免得用户看到「领取成功了网页还开在那儿」。
  const needWarm = doWarm && row.dailyActive && row.dailyActive.used === 0;
  if (needWarm) {
    let started = false;
    const ens = await ensureBrowser(acc.cdpPort, {
      userDataDir: acc.userDataDir, offScreen: true, startUrl: 'about:blank', waitMs: 20000,
    }).catch((e) => ({ ok: false, started: false, reason: String(e?.message || e).slice(0, 50) }));
    started = !!ens.started;
    const w = await warmViaCdp(acc.cdpPort, BASE + '/magicube/usage', 8000);
    row.warmed = w.reason;
    if (w.ok) {
      for (let i = 0; i < 6; i++) {
        await sleep(5000);
        try {
          const e2 = await api(cookie, '/openapi/v1/magicubes/earn/rules');
          const rules = Array.isArray(e2.body?.data) ? e2.body.data : [];
          const r1 = rules.find((x) => x.rule_key === 'daily_active');
          const r2 = rules.find((x) => x.rule_key === 'aliyun_bindlogin');
          const fmt = (r) => (r ? { used: Number(r.today_used) || 0, amount: Number(r.amount) || 0, earned: Number(r.today_earned_amount) || 0 } : null);
          if (r1) row.dailyActive = fmt(r1);
          if (r2) row.dailyBind = fmt(r2);
          if (row.dailyActive && row.dailyActive.used > 0) { row.warmed += `，${(i + 1) * 5}s 后到账`; break; }
        } catch { /* 读不到继续等 */ }
      }
    }
    if (started) {
      const closed = await closeBrowser(acc.cdpPort);
      row.warmed += closed ? '，已关闭临时浏览器' : '（临时浏览器没关掉，下次巡检会复用）';
    } else {
      // 复用已有实例：浏览器不关，但兜底清掉本实例残留的 modelscope 标签，避免跨巡检堆积。
      const left = await cleanupModelscopeTabs(acc.cdpPort);
      if (left) row.warmed += `，清残留标签 ${left} 个`;
    }
  }

  // 5) 余额
  try {
    const bal = await api(cookie, '/openapi/v1/magicubes/balance');
    row.balance = Number(bal.body?.data?.total_balance ?? NaN);
    if (Number.isNaN(row.balance)) row.balance = null;
  } catch { /* 余额读不到不算失败，前面已经证明登录态是活的 */ }

  const activeOk = row.dailyActive ? row.dailyActive.used > 0 : null;
  const bindOk = row.dailyBind ? row.dailyBind.used > 0 : null;
  row.ok = activeOk !== false && bindOk !== false;
  if (activeOk === false) row.message = '今日 200 魔粒还没到账' + (row.warmed ? `（已催：${row.warmed}）` : '');
  else if (!row.bound) row.message = '未绑阿里云：每天少 50 魔粒，API 会被 403 拦';
  else if (bindOk === false) row.message = '已绑阿里云但今日 50 魔粒未到账';
  else row.message = '今日已领 ' + ((row.dailyActive?.earned || 0) + (row.dailyBind?.earned || 0)) + ' 魔粒';
  return row;
}

function summarize(rows) {
  const total = rows.length;
  const logged = rows.filter((r) => !r.needLogin).length;
  const bound = rows.filter((r) => r.bound).length;
  const done = rows.filter((r) => r.dailyActive && r.dailyActive.used > 0).length;
  const balance = rows.reduce((s, r) => s + (Number(r.balance) || 0), 0);
  return { total, logged, bound, done, balance };
}

const list = ACCOUNTS.filter((a) => !onlyAccount || a.key === 'ms' + onlyAccount);
const rows = [];
// 2026-12-04 防风控：账号间 20–40s 随机错峰（只签一个号时不触发，不拖慢单号）
if (!onlyAccount) {
  for (let i = 0; i < list.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 20_000 + Math.floor(Math.random() * 20_000)));
    rows.push(await runAccount(list[i]));
  }
} else {
  for (const acc of list) rows.push(await runAccount(acc));
}

// 2026-11-26：顺手把刚确认过的登录态换成访问令牌写进账号池（src/ms-pool.js）。
// 为什么挂在这里：池子给桥接做「一个号用完换下一个」用，如果令牌只在手工
// `node src/ms-pool.js sync` 时才刷新，新号第一次扫码后只要没人跑过 sync，
// 池里就一直没有它 —— 表现是「登录态明明好的，桥接却调不通这个号」。
// 巡检每天必跑，于是把它当成「登录态 → 令牌 → 池」的收口动作。
let tokenSync = [];
try {
  const { syncTokens } = await import('../src/ms-pool.js');
  tokenSync = await syncTokens({ only: onlyAccount ? `ms${onlyAccount}` : null });
} catch (err) {
  tokenSync = [{ key: '-', ok: false, reason: `令牌同步失败：${String(err?.message || err).slice(0, 80)}` }];
}

const prev = readJson(OUT);
const out = {
  at: new Date().toISOString(),
  date: new Date().toLocaleDateString('sv-SE'),
  accounts: rows,
  pool: tokenSync,
  summary: summarize(rows),
};
if (prev?.accounts) {
  // 记下与上次相比的余额变化，控制台能显示「今天进账多少」
  out.accounts = rows.map((r) => {
    const p = (prev.accounts || []).find((x) => x.key === r.key);
    const delta = p && Number.isFinite(p.balance) && Number.isFinite(r.balance) ? r.balance - p.balance : null;
    return { ...r, prevBalance: p ? p.balance : null, prevAt: p ? p.at : null, delta };
  });
}
// 只跑单个账号时不能把另一个号的行冲掉（控制台会少一行）——把旧行原样带回来
if (onlyAccount && prev?.accounts) {
  for (const p of prev.accounts) {
    if (!out.accounts.some((x) => x.key === p.key)) out.accounts.push(p);
  }
  out.accounts.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  out.summary = summarize(out.accounts);
}

fs.mkdirSync(STATE_DIR, { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2));

if (jsonOnly) {
  console.log(JSON.stringify(out));
} else {
  console.log(`魔搭签到巡检 ${out.date} → ${OUT}`);
  for (const r of out.accounts) {
    const t = r.needLogin ? '✗ 登录态失效' : r.ok ? '✓' : '!';
    console.log(` ${t} ${r.label} ${r.nickname || r.uid || '(未登录)'} 余额 ${r.balance ?? '-'} 绑定 ${r.bound ? '是' : '否'} · ${r.message}`);
    if (r.session) console.log(`    登录态：${r.session}`);
  }
  const s = out.summary;
  console.log(`合计：${s.done}/${s.total} 今日已领 · 已绑阿里云 ${s.bound}/${s.total} · 余额合计 ${s.balance}`);
}

process.exit(rows.some((r) => r.needLogin) ? 2 : 0);
