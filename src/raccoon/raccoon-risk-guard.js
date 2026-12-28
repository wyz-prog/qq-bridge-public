// raccoon-risk-guard.js —— 小浣熊（商汤 Raccoon Work）账号级风控的本地闸。
//
// 为什么要单独一个闸（2026-12-18，社区口径 magpie-raccoon-auth 0.9.0 + agent2api providers/raccoon）：
//   · 200108 / 200109 是 HTTP 429 但**不是限流**，是整号被定性；
//   · 封禁期内每重试一次，都会被上游记成一次新的异常调用并延长封禁 → 「撞了就停手」比「重试」有用；
//   · 实测时长：200109「几小时」→ 取 4h；200108 封禁中位 388min → 取 12h；
//   · 解封后 4 小时是慢启动期，各项限额降到 1/4（社区默认 RACCOON_SLOW_START_MS=4h）；
//   · 上游第 6 个在途调用才开始回 429 user_model_rate_limited，连续撞限流正是升级成整号封的路径，
//     所以除了并发（config 里 providerConcurrency.raccoon=1），还要有「次数」闸：
//     5 分钟 40 次 / 30 分钟 120 次（社区默认 RACCOON_MAX_PER_5MIN / MAX_PER_30MIN）。
//
// 2026-12-18 二版：按**账号**分开计数。账号标识取 ~/.dsh/channel-pack/state.json 里
// provider=raccoon 且 enabled 的那条的 credentialRef（如 RACCOON_ACCOUNT_263F90E8）；
// 换号后下一次调用自动换 key，不会把新号的用量算进旧号的封禁窗口。
//
// 闸只管「模型调用」，读接口（积分/目录/登录）不该被它拦——本模块只暴露给 pluginSessionChat 那条路。
// 被本地拦下的请求**不打上游、也不计入窗口**（与社区实现同口径）。
// 状态落盘在 state\raccoon-risk.json：桥接重启后封禁期还在，不会重启就忘。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_FILE = '/srv/\qq-bridge\\state\\raccoon-risk.json';
const ACCOUNTS_STATE = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');
const LIMITS = { per5min: 40, per30min: 120 };
const SLOW_DIV = 4;
const SLOW_MS = 4 * 3600_000;
const RESTRICT_MS = { 200109: 4 * 3600_000, 200108: 12 * 3600_000 };
const RESTRICT_RE = /(200109|200108|ACCOUNT_RESTRICTED|账号暂时受限|非官方客户端)/i;
const FALLBACK_KEY = 'raccoon';

let state = null;
let stateMtime = 0;
let keyCache = { at: 0, key: FALLBACK_KEY };

function emptyAccount() {
  return { hits: [], restrictedUntil: 0, restrictedCode: null, slowUntil: 0, lastBanAt: 0, bans: 0 };
}

function load() {
  // 外部脚本（raccoon-risk-status --clear、手工补记封禁）改了文件也要能立刻生效：
  // 按 mtime 判断，文件变过就重读，不依赖进程重启。
  let mtime = 0;
  try { mtime = fs.statSync(STATE_FILE).mtimeMs; } catch { mtime = 0; }
  if (state && mtime === stateMtime) return state;
  state = { accounts: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object' && raw.accounts && typeof raw.accounts === 'object') state = raw;
  } catch { /* 首次运行/文件坏了都从空开始 */ }
  stateMtime = mtime;
  return state;
}

function save() {
  try {
    const dir = path.dirname(STATE_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_FILE);
  } catch { /* 落盘失败不该让回合挂掉 */ }
}

/** 当前链上用的是哪个号：读 channel-pack/state.json（30 秒缓存）。换号自动跟着换。 */
export function resolveRaccoonAccountKey(now = Date.now()) {
  if (now - keyCache.at < 30_000) return keyCache.key;
  let key = FALLBACK_KEY;
  try {
    const st = JSON.parse(fs.readFileSync(ACCOUNTS_STATE, 'utf8'));
    const acc = (st?.accounts || []).find((a) => a && a.provider === 'raccoon' && a.enabled !== false);
    if (acc) key = String(acc.credentialRef || acc.nickname || acc.id || FALLBACK_KEY);
  } catch { /* 读不到就退化到单号 key */ }
  keyCache = { at: now, key };
  return key;
}

function acct(create = false, accountKey) {
  const s = load();
  const key = accountKey || resolveRaccoonAccountKey();
  // 兼容一版留下的单号桶（key 固定为 'raccoon'）：第一次按账号取用时把它的计数并到当前号上。
  if (key !== FALLBACK_KEY && s.accounts[FALLBACK_KEY]) {
    if (!s.accounts[key]) s.accounts[key] = s.accounts[FALLBACK_KEY];
    delete s.accounts[FALLBACK_KEY];
    save();
  }
  if (!s.accounts[key] && create) s.accounts[key] = emptyAccount();
  return s.accounts[key] || emptyAccount();
}

/** 当前生效的窗口阈值：慢启动期内按 1/4（封禁期内一切拒发，慢启动只在解封后才开始算）。 */
export function raccoonRiskLimits(now = Date.now(), accountKey) {
  const a = acct(false, accountKey);
  const banned = Number(a.restrictedUntil) > now;
  const slow = !banned && Number(a.slowUntil) > now;
  const div = slow ? SLOW_DIV : 1;
  return {
    slow,
    slowLeftMin: slow ? Math.ceil((a.slowUntil - now) / 60_000) : 0,
    per5min: Math.max(1, Math.floor(LIMITS.per5min / div)),
    per30min: Math.max(1, Math.floor(LIMITS.per30min / div)),
  };
}

/**
 * 请求前问能不能发。
 * @returns {{ok:boolean, why?:string, retryAfterSec?:number, slow?:boolean, accountKey:string}}
 */
export function raccoonRiskCheck(now = Date.now(), accountKey) {
  const key = accountKey || resolveRaccoonAccountKey(now);
  const a = acct(false, key);
  if (Number(a.restrictedUntil) > now) {
    const leftSec = Math.ceil((a.restrictedUntil - now) / 1000);
    return {
      ok: false,
      accountKey: key,
      retryAfterSec: leftSec,
      why: `小浣熊账号风控冷却中（${a.restrictedCode || '200109'}），还剩 ${Math.ceil(leftSec / 60)} 分钟；`
        + '期间一次都不发（重试会被记成新的异常调用、延长封禁）',
    };
  }
  const lim = raccoonRiskLimits(now, key);
  const hits = (Array.isArray(a.hits) ? a.hits : []).filter((t) => Number(t) > now - 30 * 60_000);
  const in5 = hits.filter((t) => Number(t) > now - 5 * 60_000);
  if (in5.length >= lim.per5min) {
    const oldest = Math.min(...in5);
    return { ok: false, accountKey: key, retryAfterSec: Math.max(1, Math.ceil((oldest + 5 * 60_000 - now) / 1000)), slow: lim.slow, why: `本地节流：5 分钟已发 ${in5.length}/${lim.per5min} 次` };
  }
  if (hits.length >= lim.per30min) {
    const oldest = Math.min(...hits);
    return { ok: false, accountKey: key, retryAfterSec: Math.max(1, Math.ceil((oldest + 30 * 60_000 - now) / 1000)), slow: lim.slow, why: `本地节流：30 分钟已发 ${hits.length}/${lim.per30min} 次` };
  }
  return { ok: true, accountKey: key, slow: lim.slow };
}

/** 真的发出去才记一次（被本地拦下的不记）。顺手裁掉 30 分钟外的旧点。 */
export function raccoonRiskNoteAttempt(now = Date.now(), accountKey) {
  const key = accountKey || resolveRaccoonAccountKey(now);
  const a = acct(true, key);
  const hits = (Array.isArray(a.hits) ? a.hits : []).filter((t) => Number(t) > now - 30 * 60_000);
  hits.push(now);
  a.hits = hits;
  save();
}

/** 上游回话了：命中风控码就把这个号停手，并给解封后挂 4 小时慢启动。 */
export function raccoonRiskNoteFailure(why, now = Date.now(), accountKey) {
  const text = String(why || '');
  if (!RESTRICT_RE.test(text)) return { recorded: false };
  const key = accountKey || resolveRaccoonAccountKey(now);
  const code = /200108/.test(text) ? '200108' : '200109';
  const a = acct(true, key);
  const span = RESTRICT_MS[code] || RESTRICT_MS['200109'];
  const until = now + span;
  // 已在更长的封禁里就保持原样，不缩短
  if (Number(a.restrictedUntil) > until) return { recorded: false, accountKey: key, code, until: Number(a.restrictedUntil) };
  a.restrictedUntil = until;
  a.restrictedCode = code;
  a.slowUntil = until + SLOW_MS;
  a.lastBanAt = now;
  a.bans = Number(a.bans || 0) + 1;
  save();
  return { recorded: true, accountKey: key, code, span, until, slowUntil: a.slowUntil };
}

// ── token 预算闸（2026-12-18 三版）────────────────────────────────────────
// 社区默认 RACCOON_TPM 1min=1e6 / 5min=4e6 / 日=2e7。为什么要加：本机私聊单轮上下文能到
// 30 万 token（doctor 实测最重 34 万），40 次 5 分钟的「次数闸」在 token 上等于没闸——
// 一分钟灌几百万 token，上游看到的就是异常调用。token 用估算（字符/3），只求量级对，
// 不求精确：估算值偏大宁可早停，也不去读真实 usage（读 usage 要额外请求）。
// 2026-12-18 三版改用社区 0.9.2 的**上调**阈值：他们实测 1 分钟 100 万那一档才是主要误拦源
// （12-08 起本地 323 次 429 里 283 次是它拦的），而 200109 前兆是**请求密度**不是 token 量；
// 单号日用量 12-17 已到 15~18M。所以取 1min 300 万 / 5min 800 万 / 日 4000 万。
const TOKEN_LIMITS = { per1min: 3_000_000, per5min: 8_000_000, perDay: 40_000_000 };

export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  return Math.max(1, Math.ceil(s.length / 3));
}

/** 发之前问：这个预估 token 量在当前号上还装得下吗。 */
export function raccoonRiskTokenCheck(estTokens, now = Date.now(), accountKey) {
  const need = Math.max(0, Number(estTokens) || 0);
  const key = accountKey || resolveRaccoonAccountKey(now);
  const a = acct(false, key);
  const lim = raccoonRiskLimits(now, key);
  const div = lim.slow ? SLOW_DIV : 1;
  const used = (Array.isArray(a.tokens) ? a.tokens : []).filter((r) => r && Number(r.t) > now - 24 * 3600_000);
  const sum = (ms) => used.filter((r) => Number(r.t) > now - ms).reduce((s, r) => s + (Number(r.n) || 0), 0);
  const in1 = sum(60_000);
  const in5 = sum(5 * 60_000);
  const inDay = sum(24 * 3600_000);
  const caps = {
    per1min: Math.max(1, Math.floor(TOKEN_LIMITS.per1min / div)),
    per5min: Math.max(1, Math.floor(TOKEN_LIMITS.per5min / div)),
    perDay: TOKEN_LIMITS.perDay,
  };
  if (in1 + need > caps.per1min) return { ok: false, accountKey: key, why: `token 预算：1 分钟已用 ${in1}+${need} > ${caps.per1min}` };
  if (in5 + need > caps.per5min) return { ok: false, accountKey: key, why: `token 预算：5 分钟已用 ${in5}+${need} > ${caps.per5min}` };
  if (inDay + need > caps.perDay) return { ok: false, accountKey: key, why: `token 预算：今日已用 ${inDay}+${need} > ${caps.perDay}` };
  return { ok: true, accountKey: key, used1min: in1, used5min: in5, usedDay: inDay, caps };
}

/** 发出去之后记一笔用量（估算）。 */
export function raccoonRiskNoteTokens(tokens, now = Date.now(), accountKey) {
  const n = Math.max(0, Number(tokens) || 0);
  if (!n) return;
  const key = accountKey || resolveRaccoonAccountKey(now);
  const a = acct(true, key);
  const list = (Array.isArray(a.tokens) ? a.tokens : []).filter((r) => r && Number(r.t) > now - 24 * 3600_000);
  list.push({ t: now, n });
  a.tokens = list.slice(-2000);
  save();
}

/** 手动解除（充值了 / 换号了 / 确认上游已解封时用）：清掉封禁与慢启动，窗口计数保留。 */export function raccoonRiskClear(now = Date.now(), accountKey) {
  const key = accountKey || resolveRaccoonAccountKey(now);
  const a = acct(true, key);
  const had = {
    accountKey: key,
    restrictedUntil: Number(a.restrictedUntil) > now ? new Date(a.restrictedUntil).toISOString() : null,
    restrictedCode: a.restrictedCode || null,
  };
  a.restrictedUntil = 0;
  a.restrictedCode = null;
  a.slowUntil = 0;
  save();
  return had;
}

/** 给运维看的状态快照（给 key 就看一个号，不给就看全部有记录的号）。 */
export function raccoonRiskStatus(now = Date.now(), accountKey) {
  if (!accountKey) acct(false); // 顺手把一版的单号桶并到当前号上
  const keys = accountKey ? [accountKey] : Object.keys(load().accounts);
  const current = resolveRaccoonAccountKey(now);
  const pick = keys.length ? keys : [current];
  return pick.map((key) => {
    const a = acct(false, key);
    const lim = raccoonRiskLimits(now, key);
    const hits = (Array.isArray(a.hits) ? a.hits : []).filter((t) => Number(t) > now - 30 * 60_000);
    return {
      accountKey: key,
      current: key === current,
      restrictedUntil: Number(a.restrictedUntil) > now ? new Date(a.restrictedUntil).toISOString() : null,
      restrictedCode: a.restrictedCode || null,
      slowStartUntil: Number(a.slowUntil) > now ? new Date(a.slowUntil).toISOString() : null,
      bans: Number(a.bans || 0),
      used5min: hits.filter((t) => Number(t) > now - 5 * 60_000).length,
      used30min: hits.length,
      limits: lim,
    };
  });
}
