#!/usr/bin/env node
/**
 * 小浣熊积分守卫（2026-11-28）
 *
 * 老大要的是「剩余 ≤10% 就把这档从链上摘掉，攒回来再自动放回」，不是发消息提醒 ——
 * 提醒的时点积分已经烧穿了，那档还会被拿去做真实回合、撞一次 402 就是一次「不理人」。
 *
 * ── 余额从哪来（2026-11-28 两个号实测，别凭印象改）──────────────────────────
 *   GET https://xiaohuanxiong.com/api/web/points/v1/balance
 *   → { code:0, message:"success", data:{
 *         available_points, daily_points, monthly_points, reward_points, topup_points,
 *         enterprise_topup_points, total_chargeable_points, enterprise_reserved,
 *         topup_frozen, owner_type, owner_id } }
 *   **余额字段就是 data.available_points**（实测两号均 6000）。
 *   注意：channel-pack 的 probeCredential 走的 `/points/records?…` 在本网关是 **404**
 *   （那是 Loomy 的表单布局），小浣熊只有 /balance 这条真能取到数字。
 *
 * ── 百分比的分母 ─────────────────────────────────────────────────────────
 *   pct = available_points / baselinePoints × 100
 *   data 里没有「总池」字段可用：total_chargeable_points 与 available_points 同步下降，
 *   拿它当分母恒等于 100%。所以 baselinePoints 只能是**外部参考**：首次运行取当前余额，
 *   之后取历史最高观测值（--baseline 可写死）。首次运行必然判定「100%，不隔离」，
 *   这是刻意的 —— 没历史参考时宁可不动。
 *
 * ── 隔离复用什么 ─────────────────────────────────────────────────────────
 *   复用桥接现成的档位隔离桶（state/model-chain-state.json 的 quarantine[<tier>]），
 *   不动 config.json 的链数组：改链数组会踩 test-model-allocation 等写死断言，还会
 *   让 DSH 侧重载链。doctor.mjs / model-chain-tiers.mjs 都能直接看到这条隔离。
 *
 *   ⚠️ 关键限制：桥接只在**启动时** loadModelChainState()，运行中改文件不生效。
 *   所以落盘后默认请求一次 /api/restart（--no-restart 关掉），由守护重新拉起再读到。
 *
 *   ⚠️ 只解自己设的：桥接自己封的隔离是故障隔离，绝不能顺手解掉。判据是「文件里的 until
 *   是否等于本脚本上次记下的那个 until（精确到毫秒）」—— 对不上就一律不动。
 *
 * ── 失败语义（硬约束）─────────────────────────────────────────────────────
 *   任一账号取不到余额 → **不隔离、也不解除**，退出码 2。一次网络抖动就把主力档摘掉，
 *   代价远大于晚一天隔离；同理，读不到时也不能把状态判成「恢复了」而误放故障隔离。
 *
 * 用法：
 *   node scripts/raccoon-points-guard.mjs                      # 默认 dry-run：只读 + 打印判定
 *   node scripts/raccoon-points-guard.mjs --apply              # 真跑（该隔离隔离、该解除解除）
 *   node scripts/raccoon-points-guard.mjs --apply --if-due     # 今天跑过就跳过（守护接线用）
 *   node scripts/raccoon-points-guard.mjs --apply --restart    # 落盘后请求桥接重启，立刻生效
 *   node scripts/raccoon-points-guard.mjs --fake-balance 5     # 假读数演练判定（绝不落盘）
 *   node scripts/raccoon-points-guard.mjs --fake-balance 5 --simulate  # 在 .tmp 沙箱里真写一遍
 *   node scripts/raccoon-points-guard.mjs --fake-error        # 演练「取不到余额」：应退 2 且不动状态
 *
 * 退出码：0 正常；1 参数/环境错；2 有账号余额取不到（未做任何状态变更）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state');
const SIM_DIR = path.join(ROOT, '.tmp', 'raccoon-guard-sim');

// 链上被守卫的档位。写死是故意的：守卫只服务 rcaoon 这几档，
// 跟着 config 漂移反而会在链改名后悄悄失效。
// 2026-11-28：免费档（sn-sensenova-6-9-flash）不花积分，
// 但花积分的 sn-glm-5-3-flash / sn-deepseek-v4-1-flash 已接链尾备用，一并没有积分时也要停。
// 2026-12-15：上游把 6-8 改名 6-9（config 与 patch.yml 同步改），此处写死项必须跟手，
// 否则守卫盯的是一个不存在的档、悄悄失效。
// 2026-12-15 深夜：sn-deepseek-v4-1-flash 已从 DSH 下线（selectModel 选不上，probe-model-live 实跑），
// internalChain 那一位换成同池在册的 sn-sensenova-6-8-flash-lite，守卫名单同步跟手。
const TIERS = [
  'raccoon/sn-sensenova-6-9-flash',
  'raccoon/sn-glm-5-3-flash',
  'raccoon/sn-sensenova-6-8-flash-lite',
];
const TIER_LABEL = TIERS.join(',');
const API_BASE = 'https://xiaohuanxiong.com';
const BALANCE_PATH = '/api/web/points/v1/balance';
// 2026-11-28 补：每日 300 分不是"签到"POST，而是 GET 这个设置接口、带桌面端身份头，
// 服务端按天幂等发放（社区包 magpie-raccoon-auth 的做法，本机实测余额 6000→6300、daily=300）。
// 拿它的副作用只是读设置，重复调用同一天不会再发。
const SETTING_INFO_PATH = '/api/web/office/v3/setting_info';
// 头与 channel-pack 的 raccoonHeaders 对齐（实测缺 X-Client-* 也能过，但带上更稳）。
const UA = 'Raccoon Work/1.0.35 (Windows)';
const DEFAULT_THRESHOLD_PCT = 10;
const DEFAULT_BASELINE = 6000; // 首次运行且账号全读不到时的兜底参考（当前满额实测值）

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
function argOf(name) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === `--${name}`) return argv[i + 1] ?? '';
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return undefined;
}

const simulate = flag('simulate');
const fakeInput = argOf('fake-balance');
const fakePct = fakeInput === undefined ? null : Number(fakeInput);
if (fakePct !== null && !Number.isFinite(fakePct)) {
  console.error(`--fake-balance 需要百分比数字，收到：${fakeInput}`);
  process.exit(1);
}
// 落盘三态：只有 --apply 或 --simulate 才写；--fake-balance 单独用永远只做内存判定。
const writesEnabled = (flag('apply') || simulate) && !flag('dry-run') && !(fakePct !== null && !simulate);
const ifDue = flag('if-due');

const thresholdArg = Number(argOf('threshold'));
const thresholdPct = Number.isFinite(thresholdArg) && thresholdArg > 0 ? thresholdArg : DEFAULT_THRESHOLD_PCT;
const baselineArg = Number(argOf('baseline'));

const stateDir = simulate ? SIM_DIR : STATE_DIR;
const chainStatePath = path.join(stateDir, 'model-chain-state.json');
const guardStatePath = path.join(stateDir, 'raccoon-points-guard.json');
const logPath = path.join(stateDir, 'raccoon-points-guard.log');
const credFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');
const accountsFile = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');

function readJson(file, fallback = null) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function log(line) {
  // dry-run 只打印到终端，一个字节都不落盘（「只读演练」必须真的只读）。
  if (!writesEnabled) return;
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.appendFileSync(logPath, `${new Date().toLocaleString('zh-CN')} [raccoon-guard] ${line}\n`, 'utf8');
  } catch { /* 日志失败不影响判定 */ }
}

const now = new Date();
const stamp = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const localDate = (d = new Date()) => stamp(d).slice(0, 10);

/** 与桥接 nextMidnightTs() 同口径：次日 00:05，给服务端额度重置留余量。 */
function nextMidnightFive() {
  const d = new Date();
  d.setHours(24, 5, 0, 0);
  return d.getTime();
}

/** 读账号清单：只要 provider=raccoon 且没被停用的。昵称进日志，凭据只在内存。 */
function loadAccounts() {
  const doc = readJson(accountsFile, null);
  if (!doc || !Array.isArray(doc.accounts)) throw new Error(`读不到账号池：${accountsFile}`);
  return doc.accounts
    .filter((a) => a && a.provider === 'raccoon' && a.enabled !== false)
    .map((a) => ({ nickname: String(a.nickname || a.id || 'raccoon'), credentialRef: String(a.credentialRef || '') }));
}

function readCredential(ref) {
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(credFile, 'utf8')) || {};
  } catch (error) {
    throw new Error(`凭据文件读取失败：${error?.message ?? error}`);
  }
  const raw = doc?.refs?.[ref];
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 真读一次余额。成功返回 { ok:true, available }；任何一步不明确都算失败，绝不猜。 */
async function fetchBalance(cred) {
  const token = cred?.access_token;
  if (typeof token !== 'string' || !token) return { ok: false, error: '凭据里没有 access_token' };
  const exp = Number(cred?.expires_at);
  if (Number.isFinite(exp) && exp > 0 && exp <= Date.now()) {
    return { ok: false, error: 'access_token 已过期（需要重新登录，不做刷新）' };
  }
  let res;
  try {
    res = await fetch(API_BASE + BALANCE_PATH, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Org-Code': '',
        'X-Raccoon-Language': 'zh',
        'X-Client-Platform': 'desktop-windows',
        'X-Client-Version': 'v1.0.35',
        'User-Agent': UA,
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    return { ok: false, error: `请求失败：${error?.message ?? error}` };
  }
  let body;
  try {
    body = await res.json();
  } catch {
    return { ok: false, error: `响应不是 JSON（HTTP ${res.status}）` };
  }
  if (Number(body?.code) !== 0) {
    return { ok: false, error: `接口返回 code=${JSON.stringify(body?.code)} message=${JSON.stringify(body?.message ?? '')}` };
  }
  const available = Number(body?.data?.available_points);
  if (!Number.isFinite(available)) {
    return { ok: false, error: '响应里没有 data.available_points（字段可能改名，停止判定）' };
  }
  // 常驻池 = 奖励 + 充值 + 会员；每日积分（daily_points）7 天内会到期清零，不计入分母，
  // 否则每天领 300 会把基准一路抬高，阈值永远触发不了。
  const parts = ['reward_points', 'topup_points', 'monthly_points']
    .map((k) => Number(body?.data?.[k]))
    .filter((n) => Number.isFinite(n));
  const persistent = parts.length > 0 ? parts.reduce((a, b) => a + b, 0) : available;
  return { ok: true, available, persistent };
}

/** 触发每日赠送积分：GET 设置接口即可，服务端按天幂等发放。只在 --apply 时调用。 */
async function claimDailyPoints(cred) {
  const token = cred?.access_token;
  if (typeof token !== 'string' || !token) return { ok: false, error: '凭据里没有 access_token' };
  try {
    const res = await fetch(API_BASE + SETTING_INFO_PATH, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Org-Code': '',
        'X-Raccoon-Language': 'zh',
        'X-Client-Platform': 'desktop-windows',
        'X-Client-Version': 'v1.0.35',
        'User-Agent': UA,
      },
      signal: AbortSignal.timeout(20000),
    });
    // 2026-12-03：HTTP 200 ≠ 真发分。实测 6281/6591 当天 status=claimed + points=0、
    // 账单无 daily_grant——服务端标记已领却没到账。把领取状态记进日志，别再假装成功。
    let body = null;
    try { body = await res.json(); } catch { /* 非 JSON 也按 200 记，下面字段留空 */ }
    const claim = body?.data?.daily_point_claim || {};
    // 2026-12-15：平台从「登录即发」改成「手动领取 + 阿里云验证」（12-09 起生效）。
    // status=claimable 表示今天还没领、必须有人去网页/客户端过滑块；本脚本领不了，只能报告。
    return {
      ok: res.ok, status: res.status,
      claimed: claim.status === 'claimed',
      claimable: claim.status === 'claimable',
      claimStatus: String(claim.status || ''),
      points: Number(claim.points) || 0,
    };
  } catch (error) {
    return { ok: false, error: `请求失败：${error?.message ?? error}` };
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * 写/清隔离条目，并确认没被运行中的桥接覆盖（桥接会整体 saveModelChainState）。
 * 返回 { changed, note, keep, missing }。
 */
function writeQuarantine(kind, until) {
  const apply = () => {
    let state = readJson(chainStatePath, null);
    if (!state && simulate) state = { quarantine: {} }; // 沙箱首跑：造一个最小文件
    if (!state || typeof state !== 'object') return { ok: false, unreadable: true };
    state.quarantine = state.quarantine && typeof state.quarantine === 'object' ? state.quarantine : {};
    let kept = 0;
    let missing = 0;
    for (const tier of TIERS) {
      const before = state.quarantine[tier] === undefined ? null : Number(state.quarantine[tier]);
      if (kind === 'set') {
        // 别人（桥接自己）封得更久 → 那是故障隔离，绝不用我们的到期时间把它缩短。
        if (before !== null && before > until) { kept += 1; continue; }
        state.quarantine[tier] = until;
      } else {
        if (before === null) { missing += 1; continue; }
        delete state.quarantine[tier];
      }
    }
    writeJsonAtomic(chainStatePath, state);
    return { ok: true, kept, missing };
  };

  const intact = () => {
    const q = readJson(chainStatePath, null)?.quarantine ?? {};
    return TIERS.every((tier) => (kind === 'set' ? Number(q[tier]) === until : q[tier] === undefined));
  };

  const first = apply();
  if (!first.ok) return { changed: false, note: `状态文件不可读，未改动：${chainStatePath}` };
  if (first.kept === TIERS.length) {
    const q = readJson(chainStatePath, null)?.quarantine ?? {};
    const longest = Math.max(...TIERS.map((tier) => Number(q[tier]) || 0));
    return { changed: false, keep: true, note: `已存在更长的隔离（至 ${new Date(longest).toLocaleString('zh-CN')}），保留原样不接管` };
  }
  if (first.missing === TIERS.length) return { changed: false, missing: true, note: '隔离条目已不存在（无需解除）' };
  sleep(300);
  if (intact()) return { changed: true, note: '' };

  // 被桥接覆盖了一次：再写一遍。连续被覆盖说明桥接正忙，交给下次重启/下次巡检。
  const second = apply();
  sleep(300);
  const ok = second.ok && intact();
  return { changed: ok, note: ok ? '' : '落盘后被桥接覆盖，改动可能要到下次重启才生效' };
}

async function requestRestart(reason) {
  const cfg = readJson(path.join(ROOT, 'config.json'), {}) || {};
  let token = String(cfg.consoleToken || cfg.console?.token || '').trim();
  if (!token) {
    try { token = fs.readFileSync(path.join(STATE_DIR, 'console-token'), 'utf8').trim(); } catch { /* 没令牌就试 */ }
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch('http://127.0.0.1:3100/api/restart', {
        method: 'POST',
        headers: {
          ...(token ? { 'x-console-token': token } : {}),
          'x-restart-source': 'raccoon-points-guard',
          'x-restart-reason': encodeURIComponent(reason),
        },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) return { ok: true, detail: '已请求桥接重启（约 15 秒后读到新隔离）' };
      if (res.status === 401) return { ok: false, detail: '重启接口 401（控制台令牌不对），隔离将在下次重启生效' };
      if (attempt === 3) return { ok: false, detail: `重启接口返回 ${res.status}，隔离将在下次重启生效` };
    } catch (error) {
      if (attempt === 3) return { ok: false, detail: `重启请求失败（${error?.message ?? error}），隔离将在下次重启生效` };
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  return { ok: false, detail: '重启未成功' };
}

function pad(text, width) {
  const s = String(text);
  // 中文按 2 个字符宽估算，只为对齐好看，不对齐也不影响判定。
  let w = 0;
  for (const ch of s) w += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  return s + ' '.repeat(Math.max(0, width - w));
}

async function main() {
  const prev = readJson(guardStatePath, {}) || {};
  const today = localDate(now);

  if (ifDue && writesEnabled && prev.lastRunDate === today) {
    console.log(`积分守卫：今天（${today}）已跑过，跳过。`);
    return 0;
  }

  const accounts = loadAccounts();
  if (!accounts.length) throw new Error('账号池里没有 enabled 的 raccoon 账号');

  // 假读数的基准必须独立于假读数本身，否则 300/300 又算成 100%（首版就踩了这个坑）。
  const fakeBase = fakePct === null
    ? null
    : (Number.isFinite(baselineArg) && baselineArg > 0
      ? baselineArg
      : (Number(prev.baselinePoints) > 0 ? Number(prev.baselinePoints) : DEFAULT_BASELINE));

  const rows = [];
  for (const acct of accounts) {
    // 演练用：证明「取不到余额」这一路真的不隔离、不解除、退 2（现实里由网络/令牌自己造）。
    if (flag('fake-error')) {
      rows.push({ ...acct, ok: false, available: null, pct: null, error: '（演练）余额接口不可达' });
      continue;
    }
    const cred = readCredential(acct.credentialRef);
    if (!cred) {
      rows.push({ ...acct, ok: false, available: null, pct: null, error: '凭据缺失/无法解析' });
      continue;
    }
    if (fakePct !== null) {
      const available = Math.round((fakeBase * fakePct) / 100);
      rows.push({ ...acct, ok: true, available, pct: fakePct, error: null });
      log(`[模拟] ${acct.nickname} 假读数 ${fakePct}%（${available} 分）`);
      continue;
    }
    // 每日 300 分：12-09 起服务端改成手动领取（阿里云验证码），脚本只能读状态、报告待领。
    let claimRes = null;
    if (writesEnabled) {
      claimRes = await claimDailyPoints(cred);
      if (claimRes.ok) {
        if (claimRes.claimable) log(`[待领取] ${acct.nickname} 今日 ${claimRes.points || 300} 分待手动领取（网页版过滑块，逾期作废）`);
        else if (claimRes.claimed) log(`[已领取] ${acct.nickname} 今日已领${claimRes.points ? `，本次 ${claimRes.points} 分` : '（服务端已标记，到账以账单为准）'}`);
        else log(`[状态未知] ${acct.nickname} 接口 ${claimRes.status} · status=${claimRes.claimStatus || '空'} · points=${claimRes.points}`);
      } else log(`[签到] ${acct.nickname} 领取状态请求失败：${claimRes.error || `HTTP ${claimRes.status}`}`);
    }
    const r = await fetchBalance(cred);
    rows.push({ ...acct, ok: r.ok, available: r.ok ? r.available : null, persistent: r.ok ? r.persistent : null, pct: null, error: r.ok ? null : r.error, claimable: claimRes?.ok ? claimRes.claimable : null });
  }

  const pendingClaim = rows.filter((r) => r.claimable === true);
  if (pendingClaim.length) log(`[提醒] ${pendingClaim.length} 个号今日积分待手动领取（${pendingClaim.map((r) => r.nickname).join('、')}）：小浣熊网页版 → 设置→资源用量→领取每日积分，需过滑块，当天 24:00 前有效`);

  const observedMax = rows.filter((r) => r.ok).reduce((m, r) => Math.max(m, r.persistent ?? r.available), 0);
  let baseline = fakeBase ?? (Number.isFinite(baselineArg) && baselineArg > 0 ? baselineArg : Number(prev.baselinePoints) > 0 ? Number(prev.baselinePoints) : 0);
  if (!baseline) baseline = observedMax || DEFAULT_BASELINE;
  if (writesEnabled && fakeBase === null) baseline = Math.max(baseline, observedMax);

  const thresholdPoints = Math.round((baseline * thresholdPct) / 100);
  for (const r of rows) {
    const value = r.persistent ?? r.available;
    r.pct = r.ok ? Math.min(100, Math.round((value / baseline) * 1000) / 10) : null;
  }

  const failed = rows.filter((r) => !r.ok);
  const minPct = rows.every((r) => r.ok) ? Math.min(...rows.map((r) => r.pct)) : null;

  console.log(`\n小浣熊积分守卫  ${stamp(now)}  ${writesEnabled ? (simulate ? '[simulate 沙箱]' : '[apply]') : '[dry-run]'}${fakePct !== null ? `  [假读数 ${fakePct}%]` : ''}`);
  console.log(`阈值 ${thresholdPct}%（基准 ${baseline} 分 → 低于 ${thresholdPoints} 分触发隔离；隔离至次日 00:05）`);
  console.log(`\n${pad('昵称', 24)}｜${pad('余额', 10)}｜${pad('阈值', 10)}｜判定`);
  for (const r of rows) {
    const value = r.persistent ?? r.available;
    const verdict = r.ok
      ? `${r.pct}%  ${value <= thresholdPoints ? '⛔ 低于阈值' : '正常'}`
      : `✗ 取不到（${r.error}）`;
    const shown = r.ok ? (r.persistent !== undefined && r.persistent !== r.available ? `${r.available}(常驻${r.persistent})` : r.available) : '—';
    console.log(`${pad(r.nickname, 24)}｜${pad(shown, 16)}｜${pad(thresholdPoints, 10)}｜${verdict}`);
    log(`${r.nickname} ${r.ok ? `余额 ${r.available}（常驻 ${value}，${r.pct}%）` : `读取失败：${r.error}`}`);
  }

  // 失败优先：一个号读不到就什么都不动（不能把「读不到」当成「恢复了」去解隔离）。
  if (failed.length) {
    console.log(`\n结论：有 ${failed.length} 个账号取不到余额 → 不隔离、不解除（退出码 2）。`);
    log(`有 ${failed.length} 个账号取不到余额，本轮不做任何状态变更`);
    return 2;
  }

  const ours = prev.isolation && prev.isolation.tier === TIER_LABEL ? prev.isolation : null;
  const chainState = readJson(chainStatePath, null);
  const tierUntils = TIERS.map((tier) => Number(chainState?.quarantine?.[tier] ?? NaN));
  const fileUntil = tierUntils.every((v) => Number.isFinite(v)) ? Math.min(...tierUntils) : null;
  const shouldQuarantine = minPct <= thresholdPct;
  let result = '无变化';
  let changed = false;
  let nextIsolation = ours;

  if (shouldQuarantine) {
    const until = nextMidnightFive();
    const reason = `积分守卫：最低剩 ${minPct}%（阈值 ${thresholdPct}%，基准 ${baseline} 分）`;
    if (fileUntil !== null && fileUntil >= until) {
      result = `已隔离中（至 ${new Date(fileUntil).toLocaleString('zh-CN')}），无需重复写`;
      // 别人设的更长的隔离：不接管，也不记成自己的。
      nextIsolation = ours && Number(ours.until) === fileUntil ? ours : null;
    } else if (!writesEnabled) {
      result = `会隔离 ${TIER_LABEL}（至 ${stamp(new Date(until))}，理由：${reason}）`;
      nextIsolation = { tier: TIER_LABEL, until, reason, since: now.getTime() };
    } else {
      const w = writeQuarantine('set', until);
      result = w.changed
        ? `已隔离 ${TIER_LABEL}（至 ${stamp(new Date(until))}；${reason}）${w.note ? `；${w.note}` : ''}`
        : `未隔离：${w.note}`;
      changed = w.changed;
      nextIsolation = w.changed ? { tier: TIER_LABEL, until, reason, since: now.getTime() } : (w.keep ? null : ours);
    }
  } else if (ours) {
    if (fileUntil === null) {
      result = '隔离条目已不存在（可能已到期/被清），记录一并清掉';
      nextIsolation = null;
      if (writesEnabled) changed = false;
    } else if (Number(fileUntil) !== Number(ours.until)) {
      result = `文件里的隔离不是本脚本设的（${new Date(fileUntil).toLocaleString('zh-CN')}），不解除`;
      nextIsolation = null;
    } else if (!writesEnabled) {
      result = `会解除本脚本设的隔离（原定至 ${new Date(ours.until).toLocaleString('zh-CN')}）`;
      nextIsolation = null;
    } else {
      const w = writeQuarantine('clear');
      result = w.changed ? `已解除本脚本设的隔离${w.note ? `；${w.note}` : ''}` : `未解除：${w.note}`;
      changed = w.changed;
      nextIsolation = null;
    }
  } else {
    result = `全部正常（最低 ${minPct}% > 阈值 ${thresholdPct}%），链上无本脚本设的隔离`;
  }

  console.log(`\n结论：${result}`);

  if (writesEnabled) {
    writeJsonAtomic(guardStatePath, {
      at: now.getTime(),
      lastRunDate: today,
      baselinePoints: baseline,
      thresholdPct,
      accounts: rows.map((r) => ({ nickname: r.nickname, available: r.available, pct: r.pct, ok: r.ok })),
      isolation: nextIsolation,
      lastResult: result,
    });
    log(`结论：${result}`);
    if (changed && flag('restart') && !flag('no-restart')) {
      const rr = await requestRestart(result.slice(0, 120));
      console.log(`重启：${rr.detail}`);
      log(`重启：${rr.detail}`);
    } else if (changed) {
      console.log('（未请求重启：隔离/解除要到下次桥接重启才被读到，加 --restart 可立刻生效）');
    }
  }
  return 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    console.error(`积分守卫失败：${error?.message ?? error}`);
    process.exitCode = 1;
  });
