// Trae 签到面板：GET /api/trae-checkin（三号签到状态）+ POST /api/trae-checkin/claim（手动补签）
// 2026-12-15 第三刀从 startConsoleServer 整段搬出，逻辑零改动；返回 true = 已处理，false = 交给下游。
// 内聚点：都围着 D:/TraeAccounts 的账号快照 + 补签脚本转，和桥接 state 无关，外来依赖只有 4 个注入的小工具。
import { execFile } from 'node:child_process';

const ACCOUNTS_FILE = 'D:/TraeAccounts/accounts.json';
const HEARTBEAT_FILE = 'D:/TraeAccounts/inbox/daemon-heartbeat.json';

/**
 * 客户端快照里的 token 是加密的，得借 Trae 自己的解密脚本捅开（它读环境变量里的快照串）。
 * run 可注入：默认就是 execFile，测试里换成假的就能验「解密成功/失败/输出没结果」三条路，
 * 否则这三条路只能靠真跑 D:/TraeAccounts 下的脚本，等于没人守（变异冒烟实测这块全裸）。
 */
function decryptSnapshot(snapshot, run) {
  return new Promise((resolve) => {
    run(process.execPath, ['D:/TraeAccounts/tools/decrypt-token.js'], {
      timeout: 20_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, TRAE_CHECKIN_STORAGE: String(snapshot || '') },
    }, (err, stdout) => {
      if (err) { resolve({ error: String(err?.message || err).slice(0, 120) }); return; }
      const token = /^DECRYPT_RESULT:(.+)$/m.exec(String(stdout || ''))?.[1]?.trim();
      resolve(token ? { token } : { error: '解密结果为空' });
    });
  });
}

/**
 * 错误码翻译（2026-11-20）：面板原来直接显示官方英文原文，
 * 看不出「该重登」还是「该等」。
 */
function trFriendly(m) {
  const s = String(m || '').slice(0, 120);
  if (/not able to authenticate/i.test(s)) return '登录态已失效（1001），需重新登录';
  if (/9004/.test(s)) return '缺少设备号（9004），确认桌面端已登录';
  if (/9074/.test(s)) return '活动限流（9074），稍后自动重试';
  return s;
}

/** 单个账号的签到状态：网页型直接用 token，客户端快照型要先解密。 */
async function statusOfAccount(acct, run) {
  const item = {
    // 只回后 6 位当句柄（同号唯一，够控制台按钮回传），完整 userId 不下发页面。
    key: acct.uid.slice(-6),
    // 2026-11-25 用户要求显示「手机号前三位」别名（152/131），以账号库 label 为准；
    // 没有别名时回退 uid 前三位，仅作临时可辨识用。
    label: String(acct.acct?.label || acct.uid).slice(0, 3),
    source: acct.acct?.source === 'web' ? '网页版' : '客户端快照',
    deviceTail: String(acct.acct?.deviceId || '').slice(-4),
    checkedIn: null,
    credits: null,
    tokenLeftH: null,
    // 2026-12-10：cookie 已经连用几天，是判断「这串登录态还能撑多久」的唯一可观测事实
    // （cookie 本身没有可读的过期时间，sid_guard 里那个时间戳实测不是生死线）。
    cookieDays: acct.acct?.cookieAt ? Math.floor((Date.now() - Date.parse(acct.acct.cookieAt)) / 86_400_000) : null,
    error: '',
  };
  // 网页型：token 只有 8 小时，签到前会自动用 cookie 续期；这里把剩余时间透出来，
  // 「为什么突然要重登」才能在页面上看明白（cookie 失效时才会走到那一步）。
  if (acct.acct?.source === 'web') {
    try {
      const p = String(acct.acct?.token || '').split('.')[1];
      const j = JSON.parse(Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      item.tokenLeftH = Math.round((Number(j.exp) * 1000 - Date.now()) / 360_000) / 10;
    } catch { /* token 解析不了就不显示 */ }
  }
  let token = '';
  if (acct.acct?.source === 'web') token = String(acct.acct?.token || '');
  else {
    const d = await decryptSnapshot(acct.acct?.snapshot, run);
    token = d.token || '';
    if (!token) item.error = '凭据解密失败：' + (d.error || '未知');
  }
  if (!token) {
    if (!item.error) item.error = '无 token';
    return item;
  }
  try {
    const r = await fetch('https://api.trae.cn/trae/api/v2/ug/checkin_credits/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Cloud-IDE-JWT ' + token,
        Origin: 'https://www.trae.cn',
        Referer: 'https://www.trae.cn/',
        ...(acct.acct?.deviceId ? { 'x-device-id': String(acct.acct.deviceId) } : {}),
      },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status !== 200) item.error = 'status HTTP ' + r.status;
    else {
      const j = await r.json().catch(() => null);
      if (j && typeof j === 'object') {
        item.checkedIn = !!j.checked_in;
        if (Number.isFinite(Number(j.credits))) item.credits = Number(j.credits);
        if (j.message && j.message !== 'success') item.error = trFriendly(j.message);
      } else item.error = '接口返回非 JSON';
    }
  } catch (e) { item.error = String(e?.message || e).slice(0, 120); }
  return item;
}

/** GET：三号签到状态 + 保活守护心跳。60 秒内存缓存，面板 5 秒轮询不会打爆上游。 */
async function handleTraeCheckin(deps, run) {
  const { sendJson, readJsonSafe } = deps;
  try {
    const cache = (globalThis.__traeCheckin ??= { at: 0, data: null });
    if (cache.data && Date.now() - cache.at < 60_000) { sendJson(cache.data); return; }
    const raw = readJsonSafe(ACCOUNTS_FILE, {}) || {};
    const accounts = [];
    for (const [uid, acct] of Object.entries(raw)) {
      accounts.push(await statusOfAccount({ uid, acct }, run));
    }
    // 保活守护的存活（2026-12-10）：续期本身由 keepalive-daemon 每 4 小时跑一次，
    // 它要是没在跑，三个号迟早全部过期，但签到接口照样能返回 200 —— 光看「今日已签」
    // 看不出这个故障，所以把守护心跳一并透出来。
    const hb = readJsonSafe(HEARTBEAT_FILE, null);
    const daemon = {
      alive: hb ? (Date.now() - Date.parse(hb.at) < 30 * 60_000) : false,
      lastAt: hb?.at || '',
      intervalH: 4,
    };
    const data = { ok: true, at: Date.now(), accounts, daemon };
    cache.at = Date.now(); cache.data = data;
    sendJson(data);
  } catch (e) {
    sendJson({ ok: false, error: `Trae 签到状态读取失败：${e?.message ?? e}` }, 500);
  }
}

/** POST：body {userId?}，不传=全量。跑 daily-checkin.mjs，单号靠 TRAE_CHECKIN_ONLY。 */
async function handleTraeCheckinClaim(deps, req, run) {
  const { sendJson, readJsonSafe, readBody, log } = deps;
  try {
    const body = await readBody(64 * 1024);
    let only = String(body?.userId || '').trim();
    if (only && !/^\d{4,}$/.test(only)) { sendJson({ ok: false, error: 'userId 格式不对' }, 400); return; }
    if (only) {
      // 控制台只拿得到后 6 位句柄，这里换回完整 userId；后缀撞号就不猜，直接报错。
      const raw = readJsonSafe(ACCOUNTS_FILE, {}) || {};
      if (!raw[only]) {
        const hit = Object.keys(raw).filter((k) => k.endsWith(only));
        if (hit.length !== 1) { sendJson({ ok: false, error: '找不到该账号（句柄不唯一或已移除）' }, 400); return; }
        only = hit[0];
      }
    }
    const r = await new Promise((resolve) => {
      run(process.execPath, ['D:/TraeAccounts/daily-checkin.mjs'], {
        timeout: 240_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, TRAE_CHECKIN_ONLY: only },
      }, (err, stdout) => resolve({
        // 脚本用退出码 1 表示「今天有号没签成」（9074 限流等业务失败），那不算执行错误：
        // 真错误看 err.code 是不是字符串（ENOENT/EACCES 这类），此时才把 message 透出去。
        spawnErr: err && typeof err.code === 'string' ? String(err?.message || err).slice(0, 160) : null,
        exitCode: err && typeof err.code === 'number' ? err.code : 0,
        out: String(stdout || ''),
      }));
    });
    // 签到后有效期内的旧缓存必须作废，否则按钮点了「成功」卡片还显示未签。
    (globalThis.__traeCheckin ??= { at: 0, data: null }).at = 0;
    const lines = r.out.split(/\r?\n/).filter(Boolean).slice(-4)
      .map((l) => l.replace(/^\[[^\]]*\]\s*/, '').slice(0, 160))
      // 手动补签的提示同样别甩英文原文（2026-11-20）
      .map((l) => l
        .replace(/We're sorry[^"]*?(?=$|")/i, '登录态已失效（1001），需重新登录')
        .replace(/code=9074/g, 'code=9074 活动限流'));
    log(`控制台：Trae 签到 ${only ? '单号 ' + only.slice(0, 4) + '****' : '全量'} → ${lines[lines.length - 1] || r.spawnErr || '无输出'}`);
    sendJson({ ok: !r.spawnErr && r.exitCode === 0, error: r.spawnErr || undefined, exitCode: r.exitCode, lines });
  } catch (e) {
    sendJson({ ok: false, error: `Trae 签到执行失败：${e?.message ?? e}` }, 500);
  }
}

export function createTraeCheckinRoutes(deps) {
  // 子进程执行器可注入（默认就是 child_process.execFile）：签到、补签、解密三条路
  // 都是「跑外部脚本再读输出」，不注入就只能靠真跑，等于这几条分支没人守。
  const run = typeof deps.execFile === 'function' ? deps.execFile : execFile;
  return async ({ req, url }) => {
    if (req.method === 'GET' && url.pathname === '/api/trae-checkin') {
      await handleTraeCheckin(deps, run);
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/trae-checkin/claim') {
      await handleTraeCheckinClaim(deps, req, run);
      return true;
    }
    return false;
  };
}