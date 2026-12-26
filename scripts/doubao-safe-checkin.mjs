/**
 * doubao-safe-checkin.mjs — 豆包安全自动签到（协议直调 + 防废号四闸）
 *
 * 2026-12-04 改造：原版 checkinWithBrowser 走活动页 headless（独立浏览器 +
 * 桌面客户端 UA + 真点击），实测在本机必失败（BROWSER_CLEANUP_FAILED /
 * 活动页仅电脑版渲染、网页端不渲染按钮）。改为移植 doubao-work-gateway
 * (github.com/245678000000/doubao-work-gateway) 的 native/doubao-client.mjs
 * 协议层：不打开任何窗口，直接调客户端 campaign API，请求头/查询串把自己
 * 伪装成真 PC 客户端，复用 dock 账号池里已抓好的 Cookie。
 *
 * 流程：launch → detail/list 查任务 → 一次 claim → 复查 detail 确认。
 * 全套固定伪装参数：aid=1044603、version_code=20800、samantha_web=1、
 * web_platform=desktop、doubao_device_platform=desktop、client_platform=pc_client、
 * pc_version/doubao_pc_version=2.33.5、use-olympus-account=1、language=zh、
 * region=CN、sys_region=CN；device_id/web_id/fp 从 Cookie 取。
 *
 * 防废号四闸（保留并加强）：
 *  ① 幂等闸：北京日历日读 state.json 的 checkins[id]；success/already/submitted
 *     今日直接跳过。claim 前先写 submitted 占位，即便中断也不会重复提交。
 *  ② 风控熔断闸：命中 710022004 / decision.type=verify / 401/403 / <qq-id>
 *     立即熔断该号 24h 并停止后续账号，不重试（社区实测风控后继续点会废号）。
 *  ③ 串行 + 错峰闸：账号间 180–300s 随机间隔，绝不并发，每号每轮一次 claim。
 *  ④ 凭证零回显闸：Cookie / 请求体 / URL / 响应体一律不进日志、不进结果文件；
 *     失败文案用固定话术，不带上游原文。
 *  ⑤ 防串号闸（新增）：Cookie 里的 flow_cur_user_sec_id 必须与该号绑定的
 *     identity.userId 一致，否则停止，避免 A 号 Cookie 签到 B 号。
 *
 * 触发：事件驱动，不建定时任务（PC 不开则时钟任务空过且不会补跑）。
 *   node scripts/doubao-safe-checkin.mjs            # 真签全部池成员
 *   node scripts/doubao-safe-checkin.mjs --dry-run  # 只查任务状态，不 claim
 *   node scripts/doubao-safe-checkin.mjs --account <id> --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/(\w):/, '$1:'));
const STATE = path.join(ROOT, 'state');
const DOCK_DIR = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'dsh-doubao-dock')
  : '/home/user/AppData/Roaming/dsh-doubao-dock';
const DOCK_MOD = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-doubao-dock/dist';
const OUT = path.join(STATE, 'doubao-checkin.json');
const GUARD = path.join(STATE, 'doubao-checkin-guard.json');

const argv = process.argv.slice(2);
const jsonOnly = argv.includes('--json');
const dryRun = argv.includes('--dry-run');
const noJitter = argv.includes('--no-jitter');
const accountArg = argv.includes('--account') ? argv[argv.indexOf('--account') + 1] : null;

const ORIGIN = 'https://www.doubao.com';
const ROUTES = {
  launch: '/alice/user/launch',
  detail: '/alice/ug/campaign/v3/detail/',
  list: '/alice/ug/campaign/list/',
  claim: '/alice/ug/campaign/item/reward/claim/',
};
const RISK_CODES = new Set(['710022004', '710010202', '710010702', 'RISK_CONTROL', 'RISK_CHALLENGE']);
const CLIENT_VERSION = '2.33.5';
const DAILY_GROUP = 'pc_incentive_task_mvp_v3';
const SKIP_STATUS = new Set(['success', 'already', 'submitted']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bjDate = (at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10);
const readJson = (p, def = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
const log = (...a) => { if (!jsonOnly) console.log(...a); };
const str = (v) => typeof v === 'string' && v.length ? v : (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => Array.isArray(v) ? v : [];
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };

function fail(code, message, risk = false) {
  return Object.assign(new Error(message), { code, risk });
}
function cookieMap(header) {
  const m = new Map();
  for (const pair of String(header || '').split(';')) {
    const i = pair.indexOf('=');
    if (i > 0) m.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return m;
}
/** 固定客户端伪装查询串；identity 走网页 aid，其余走桌面 aid。 */
function endpoint(route, session) {
  const u = new URL(ROUTES[route], ORIGIN);
  const q = route === 'identity'
    ? { account_sdk_source: 'web', sdk_version: '2.2.5', aid: '582478', real_aid: '582478', device_platform: 'web', samantha_web: '1', 'use-olympus-account': '1' }
    : {
        aid: '1044603', real_aid: '1044603', device_platform: 'web', version_code: '20800',
        samantha_web: '1', web_platform: 'desktop', doubao_device_platform: 'desktop',
        client_platform: 'pc_client', pkg_type: 'release_version', runtime: 'web',
        runtime_version: '3.42.2', pc_version: CLIENT_VERSION, doubao_pc_version: CLIENT_VERSION,
        'use-olympus-account': '1', language: 'zh', region: 'CN', sys_region: 'CN',
      };
  const ck = cookieMap(session.cookie);
  const extra = route === 'identity' ? {} : {
    device_id: session.deviceId || ck.get('device_id'),
    web_id: session.webId || ck.get('web_id'),
    fp: session.fingerprint || ck.get('s_v_web_id') || ck.get('fp'),
  };
  for (const [k, v] of Object.entries({ ...q, ...extra })) if (v) u.searchParams.set(k, v);
  return u.href;
}
function upstreamCode(v) {
  for (const k of ['code', 'error_code', 'errorCode']) if (v?.[k] != null) return v[k];
  return undefined;
}
/** 只回固定文案 + 状态码，绝不回显上游 body / URL / 凭证。 */
function classify(status, payload) {
  const code = num(upstreamCode(payload) ?? 0);
  let decision = payload?.extra?.decision ?? payload?.decision;
  if (typeof decision === 'string') { try { decision = JSON.parse(decision); } catch { decision = null; } }
  if (code === 710022004 || decision?.type === 'verify') return '710022004';
  if (status === 401 || status === 403 || code === 710012001) return 'SESSION_EXPIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (RISK_CODES.has(String(code))) return String(code);
  if (!status || status < 200 || status >= 300 || ![0, 200].includes(code)) return `UPSTREAM_${code}`;
  return null;
}
async function request(session, route, data) {
  const method = route === 'identity' ? 'GET' : 'POST';
  let res, text;
  try {
    res = await fetch(endpoint(route, session), {
      method, redirect: 'error', signal: AbortSignal.timeout(25_000),
      headers: {
        Cookie: session.cookie, Origin: ORIGIN, Referer: `${ORIGIN}/chat/`,
        'Agw-Js-Conv': 'str', Accept: 'application/json', 'Content-Type': 'application/json',
        ...(session.userAgent ? { 'User-Agent': session.userAgent } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify(data ?? {}) } : {}),
    });
    text = await res.text();
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw fail('TIMEOUT', '连接豆包工作超时。');
    throw fail('NETWORK_ERROR', '连接豆包工作失败。');
  }
  if (text.length > 4 * 1024 * 1024) throw fail('BAD_RESPONSE', '豆包工作响应格式有误。');
  let payload;
  try { payload = JSON.parse(text); } catch { throw fail('BAD_RESPONSE', '豆包工作响应格式有误。'); }
  const bad = classify(res.status, payload);
  if (bad) {
    const risk = RISK_CODES.has(bad);
    const msg = risk ? '豆包要求人机验证，已停止并熔断该账号。'
      : bad === 'SESSION_EXPIRED' ? '登录会话已失效，请重新登录。'
      : bad === 'RATE_LIMITED' ? '豆包暂时限制了请求，请稍后再试。'
      : '签到请求未获豆包接受，请稍后在官方页面核对。';
    throw fail(bad, msg, risk);
  }
  return payload;
}
/** 从 detail/list 响应里解析唯一签到任务（移植网关 dailyTasks）。 */
function dailyTasks(value, group) {
  const results = new Map();
  const visit = (o, current, depth) => {
    if (!plain(o) || depth > 8 || results.size > 20) return;
    current = o.campaign_group_code || o.campaign_code || current;
    for (const key of ['tasks', 'campaigns', 'milestones']) {
      for (const t of arr(o[key])) {
        if (typeof t?.campaign_code !== 'string' || typeof t.daily_checkin?.checked_in_today !== 'boolean') continue;
        const g = t.campaign_group_code || current, code = t.campaign_code;
        const direct = num(t.reward_mode) === 2 || key === 'milestones';
        const status = num(t.task_status);
        const claimable = status === 2 || (direct && [1, 4].includes(status));
        const body = claimable
          ? (direct ? { task_id: '', campaign_group_code: g, campaign_item_code: code } : (t.task_id ? { task_id: t.task_id } : null))
          : null;
        results.set(`${g}:${code}`, { group: g, code, checked: t.daily_checkin.checked_in_today, body });
      }
    }
    visit(o.campaign_group, current, depth + 1);
    for (const c of arr(o.campaign_groups)) visit(c, current, depth + 1);
  };
  visit(plain(value?.data) ? value.data : value, group, 0);
  return [...results.values()];
}
/** 协议签到主流程；queryOnly=true 只查任务不 claim（dry-run）。 */
async function checkinViaApi(session, expectedSecId, { queryOnly = false, reserve = async () => {} } = {}) {
  const sec = cookieMap(session.cookie).get('flow_cur_user_sec_id');
  if (!sec) throw fail('IDENTITY_INCOMPLETE', 'Cookie 缺少稳定用户身份，请重新登录。');
  if (expectedSecId && sec !== expectedSecId) throw fail('ACCOUNT_CHANGED', 'Cookie 身份与所选账号不一致，已停止。');

  const launch = await request(session, 'launch', {});
  const group = str(launch?.data?.ug_campaign_info?.campaign_group_code);
  if (!group) return { status: 'inactive' };
  const detail = () => request(session, group === DAILY_GROUP ? 'detail' : 'list', { campaign_group_code: group })
    .then((v) => dailyTasks(v, group));

  const tasks = await detail();
  if (tasks.length !== 1) return { status: 'inactive' };
  const task = tasks[0];
  if (task.checked) return { status: 'already' };
  if (queryOnly) return { status: 'pending' };
  if (!task.body) return { status: 'ineligible' };

  await reserve();
  let claimErr;
  try { await request(session, 'claim', task.body); }
  catch (e) {
    if (e.risk || ['SESSION_EXPIRED', 'RATE_LIMITED'].includes(e.code)) throw e;
    claimErr = e;
  }
  const after = (await detail()).find((t) => t.group === task.group && t.code === task.code);
  if (after?.checked) return { status: claimErr ? 'already' : 'success', ...(claimErr ? { verifiedAfterError: true } : {}) };
  return { status: 'submitted', reason: '已提交一次领取，官方页面尚未确认，请勿重复提交' };
}

const { DockStore } = await import(pathToFileURL(`${DOCK_MOD}/store.js`).href);
const store = new DockStore(DOCK_DIR);
const snap = store.snapshot();
// guard 文件独立于 dock，承载两类本机状态：
//   - until/code：风控熔断 24h
//   - submitted.date：「今日已提交待确认」幂等占位（dock 的 checkins 白名单不认 submitted，
//     写进 dock 会被 readCheckin 丢弃，所以放这里）
const guard = readJson(GUARD, {});
const saveGuard = () => writeJson(GUARD, guard);
const today = bjDate();
const poolIds = accountArg ? [accountArg] : snap.accountPoolIds;
const results = [];
let abortedByRisk = false;

for (let i = 0; i < poolIds.length; i++) {
  const id = poolIds[i];
  const acc = snap.accounts.find((a) => a.id === id);
  if (!acc) { results.push({ id, status: 'error', reason: '账号不在 dock 池中' }); continue; }

  const session = {
    cookie: acc.session?.cookie || '',
    userAgent: acc.session?.userAgent || '',
    deviceId: '', webId: '', fingerprint: '',
  };
  const expectedSecId = str(acc.identity?.userId);
  const prev = snap.checkins[id];
  const g = guard[id] || {};

  // ① 风控熔断闸
  if (g.until && Date.now() < g.until) {
    const mins = Math.ceil((g.until - Date.now()) / 60000);
    results.push({ label: acc.label, status: 'frozen', reason: `风控熔断，剩 ${mins} 分钟` });
    log(`[frozen] ${acc.label} 熔断剩 ${mins}min`);
    continue;
  }
  // ② 今日已签（dock 认的 success/already）
  if (prev?.date === today && SKIP_STATUS.has(prev.status)) {
    results.push({ label: acc.label, status: 'already', reason: '今日已签（本机账，跳过防重复）' });
    log(`[skip] ${acc.label} 今日已签`);
    continue;
  }
  // ③ 今日已提交待确认：只做只读回查，绝不再发 claim（网关口径）
  if (g.submitted?.date === today) {
    try {
      const r = await checkinViaApi(session, expectedSecId, { queryOnly: true });
      if (r.status === 'already') {
        store.mutate((d) => {
          d.checkins[id] = { date: today, checkedAt: new Date().toISOString(), status: 'success', message: '回查确认已签', source: 'api-checkin' };
        });
        delete g.submitted;
        guard[id] = g;
        saveGuard();
        results.push({ label: acc.label, status: 'success', reason: '回查确认已签' });
        log(`[confirm] ${acc.label} 回查确认已签`);
        continue;
      }
    } catch { /* 回查失败保持占位，次日再查，绝不重复 claim */ }
    results.push({ label: acc.label, status: 'submitted', reason: '今日已提交，服务端尚未确认，未重复领取' });
    log(`[skip] ${acc.label} 已提交待确认（只回查、未重复领取）`);
    continue;
  }

  // 多账号强制错峰：--no-jitter 仅供单号/测试，控制台传此参数也不能关掉错峰闸
  if (!dryRun && i > 0 && (!noJitter || poolIds.length > 1)) {
    const wait = 180_000 + Math.floor(Math.random() * 120_000);
    log(`[jitter] 等待 ${Math.round(wait / 1000)}s 再签下一个…`);
    await sleep(wait);
  }

  const attempts = (prev?.attempts ?? 0) + 1;

  if (dryRun) {
    try {
      const r = await checkinViaApi(session, expectedSecId, { queryOnly: true });
      results.push({ label: acc.label, status: 'dry-run', reason: `任务状态 ${r.status}，未提交 claim` });
      log(`[dry] ${acc.label} 任务状态 ${r.status}，未提交`);
    } catch (e) {
      const code = str(e?.code) || 'CHECKIN_ERROR';
      results.push({ label: acc.label, status: 'dry-run', reason: `只查失败 ${code}` });
      log(`[dry] ${acc.label} 只查失败 ${code}`);
    }
    continue;
  }

  try {
    const r = await checkinViaApi(session, expectedSecId, {
      // claim 前先写本机占位（放 guard 文件，不受 dock status 白名单影响）
      reserve: () => {
        guard[id] = { ...g, submitted: { date: today, at: new Date().toISOString() } };
        saveGuard();
      },
    });
    if (r.status === 'success' || r.status === 'already') {
      store.mutate((d) => {
        d.checkins[id] = {
          date: today, checkedAt: new Date().toISOString(), status: r.status,
          message: r.reason || '', attempts, source: 'api-checkin',
        };
      });
      delete g.submitted;
      guard[id] = g;
      saveGuard();
    } else {
      // submitted/pending/inactive：保留 guard 占位，等次日/重跑只读回查
      guard[id] = { ...g, submitted: { date: today, at: new Date().toISOString(), status: r.status } };
      saveGuard();
      store.mutate((d) => {
        d.checkins[id] = { date: today, checkedAt: new Date().toISOString(), status: 'unavailable', message: r.reason || r.status, attempts, source: 'api-checkin' };
      });
    }
    results.push({ label: acc.label, status: r.status, ...(r.reason ? { reason: r.reason } : {}) });
    log(`[ok] ${acc.label} ${r.status}${r.verifiedAfterError ? '（复查确认）' : ''}`);
  } catch (e) {
    const code = str(e?.code) || 'CHECKIN_ERROR';
    const risk = Boolean(e?.risk) || RISK_CODES.has(code);
    store.mutate((d) => {
      d.checkins[id] = { date: today, checkedAt: new Date().toISOString(), status: 'error', code, message: str(e?.message).slice(0, 200), attempts, source: 'api-checkin' };
    });
    if (risk) {
      guard[id] = { ...g, until: Date.now() + 24 * 3600_000, code, at: new Date().toISOString() };
      delete guard[id].submitted;
      saveGuard();
      results.push({ label: acc.label, status: 'frozen', reason: `风控 ${code}，熔断 24h，停止后续账号` });
      log(`[RISK] ${acc.label} 命中风控码 ${code}，熔断 24h，停止后续账号`);
      abortedByRisk = true;
      break;
    }
    results.push({ label: acc.label, status: 'error', reason: code });
    log(`[err] ${acc.label} ${code}`);
  }
}

const summary = {
  at: new Date().toISOString(), date: today, dryRun, abortedByRisk,
  accounts: snap.accounts.length, pool: poolIds.length, results,
};
writeJson(OUT, summary);
if (jsonOnly) {
  console.log(JSON.stringify(summary));
} else {
  log(`\n完成：池 ${poolIds.length} 号，结果 ${results.length} 条，明细 ${OUT}`);
}
