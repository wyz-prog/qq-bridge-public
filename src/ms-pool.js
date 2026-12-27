#!/usr/bin/env node
// 魔搭 ModelScope 账号池：把 N 个号的免费推理额度当成一个池用。
//
// 为什么需要它：
//   每个魔搭号每天只有一份免费额度（200+50 魔粒，以及按号的 API 日限），谁先用完谁就报
//   402 insufficient balance / 429。以前一个号一份 token 写在 .credentials.yaml 里，
//   用完只能人工换 —— 桥接和 DSH 各自持 token，换一次要动两处。
//
// 这里做的事：
//   ① 每个号一个「访问令牌」明文只读一次（/api/v1/users/tokens/list 用登录态 Cookie 取），
//      落进 state/ms-pool.json，永久有效（实测 expiresAt=2125）；
//   ② 运行时按 `pickKeys()` 给出一串可用 token（上次成功的排前面 → 先把一个号吃满再换）；
//   ③ 调用方把结果回写 `report(key, 'ok'|'quota'|'throttle'|'invalid'|'transient')`：
//        quota     → 停到次日 00:05（免费额度日切）
//        throttle  → 停 3 分钟（RPM 类限流，换号意义不大但也不亏）
//        invalid   → 停 30 分钟并记原因（token 被删/封，需要人看）
//        transient → 停 2 分钟（5xx/超时/未知，上游抖一下不该把号停半天）
//      到期自动恢复，不需要人工清。每次失败另记一行到 state/ms-pool-fails.log，
//      因为 lastError 会被下一次成功清空，事后只能靠这条流水追原因。
//
// 用法：
//   node scripts/ms-pool.mjs status        # 看池子：谁可用、谁停到几点、token 尾号
//   node scripts/ms-pool.mjs sync          # 用各号登录态重取访问令牌（新号登录后跑这个）
//   node scripts/ms-pool.mjs reset [ms1]   # 手工清零冷却（排查用）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state');
const POOL_FILE = path.join(STATE_DIR, 'ms-pool.json');
const CRED_FILE = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', '.credentials.yaml');

// 账号清单：新增号只改这里 + ms-cdp.mjs 的 BROWSERS
export const ACCOUNTS = [
  { key: 'ms1', label: '号1', env: 'MODELSCOPE_ACCESS_TOKEN', session: 'modelscope-session.json' },
  { key: 'ms2', label: '号2', env: 'MODELSCOPE_ACCESS_TOKEN_2', session: 'modelscope-session-2.json' },
  { key: 'ms3', label: '号3', env: 'MODELSCOPE_ACCESS_TOKEN_3', session: 'modelscope-session-3.json' },
];

const DAY = 24 * 3600_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 直连魔搭，别走系统代理（与 ms-cdp.mjs 同口径）
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];

function readJson(p, def = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; }
}

function envToken(name) {
  const fromEnv = String(process.env[name] || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const txt = fs.readFileSync(CRED_FILE, 'utf8');
    const m = txt.match(new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm'));
    return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
  } catch { return ''; }
}

function blankState() {
  return {
    updatedAt: new Date().toISOString(),
    accounts: Object.fromEntries(ACCOUNTS.map((a) => [a.key, {
      key: a.key, label: a.label, token: '', tokenAt: '', tokenFrom: '',
      uid: '', state: 'ok', until: 0, lastError: '', lastOkAt: '', lastFailAt: '', okCount: 0, failCount: 0,
    }])),
  };
}

export function readPool() {
  const s = readJson(POOL_FILE);
  const base = blankState();
  if (!s || !s.accounts) return base;
  for (const a of ACCOUNTS) {
    const cur = s.accounts[a.key] || {};
    base.accounts[a.key] = { ...base.accounts[a.key], ...cur, key: a.key, label: a.label };
  }
  base.updatedAt = s.updatedAt || base.updatedAt;
  return base;
}

function writePool(p) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  p.updatedAt = new Date().toISOString();
  fs.writeFileSync(POOL_FILE, JSON.stringify(p, null, 2));
  try { fs.chmodSync(POOL_FILE, 0o600); } catch { /* Windows 上不一定支持，忽略 */ }
}

// 失败流水：只追加、不参与判定。超过 ~256KB 就滚成 .1 丢旧的（够追一周）。
// 存在理由：report('ok') 会把 lastError 清空，事后想知道「那天为什么换号」只有这一处可查。
const FAIL_LOG = path.join(STATE_DIR, 'ms-pool-fails.log');
function appendFailLog(key, kind, detail) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    try {
      if (fs.statSync(FAIL_LOG).size > 256 * 1024) fs.renameSync(FAIL_LOG, `${FAIL_LOG}.1`);
    } catch { /* 文件还不存在 */ }
    const line = `${new Date().toISOString()} ${key} ${kind} ${String(detail).replace(/\s+/g, ' ').slice(0, 200)}\n`;
    fs.appendFileSync(FAIL_LOG, line);
  } catch { /* 记不上流水不影响主流程 */ }
}

function acctMeta(key) { return ACCOUNTS.find((a) => a.key === key) || null; }

function cookieHeaderOf(session) {
  const list = Array.isArray(session?.cookies) ? session.cookies : [];
  return list.filter((c) => /modelscope/.test(c.domain)).map((c) => `${c.name}=${c.value}`).join('; ');
}

// 用登录态取该号的访问令牌（明文）。返回 { ok, token, uid, name, reason }
export async function fetchTokenOf(key, timeout = 15000) {
  const a = acctMeta(key);
  if (!a) return { ok: false, reason: `未知账号 ${key}` };
  const session = readJson(path.join(STATE_DIR, a.session));
  const cookie = cookieHeaderOf(session);
  if (!cookie) return { ok: false, reason: '没有登录态文件' };
  try {
    const r = await fetch('https://modelscope.cn/api/v1/users/tokens/list', {
      headers: {
        Cookie: cookie,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
        Referer: 'https://modelscope.cn/my/settings/token',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeout),
    });
    const j = await r.json().catch(() => null);
    const list = Array.isArray(j?.Data?.SdkTokens) ? j.Data.SdkTokens : [];
    const usable = list.filter((t) => t && t.SdkToken && String(t.Valid) !== '0');
    const pick = usable.find((t) => /admin/i.test(String(t.Scope || ''))) || usable[0];
    if (!pick) return { ok: false, reason: r.status === 200 ? '该号还没有访问令牌（需在个人中心新建一个）' : `HTTP ${r.status}` };
    return { ok: true, token: String(pick.SdkToken), uid: String(pick.Username || ''), name: String(pick.SdkTokenName || ''), count: usable.length };
  } catch (e) {
    return { ok: false, reason: String(e?.message || e).slice(0, 60) };
  }
}

// 从各号登录态重取 token 并落池。
// seedFromEnv=true 时，取不到的号沿用 .credentials.yaml 里的现有 token（不覆盖）。
export async function syncTokens({ only = null, log = () => {} } = {}) {
  const p = readPool();
  const out = [];
  for (const a of ACCOUNTS) {
    if (only && a.key !== only) continue;
    const rec = p.accounts[a.key];
    const got = await fetchTokenOf(a.key);
    if (got.ok) {
      rec.token = got.token;
      rec.tokenAt = new Date().toISOString();
      rec.tokenFrom = 'api:users/tokens/list';
      rec.uid = got.uid || rec.uid;
      rec.state = 'ok';
      rec.until = 0;
      rec.lastError = '';
      out.push({ key: a.key, ok: true, reason: `取到令牌（${got.name || 'unnamed'}，共 ${got.count} 个）` });
    } else {
      const env = envToken(a.env);
      if (!rec.token && env) {
        rec.token = env;
        rec.tokenAt = new Date().toISOString();
        rec.tokenFrom = `env:${a.env}`;
      }
      out.push({ key: a.key, ok: !!rec.token, reason: got.reason + (rec.token ? '（沿用已有 token）' : '') });
    }
    log(`${a.label}: ${out[out.length - 1].reason}`);
  }
  writePool(p);
  return out;
}

const nowMs = () => Date.now();
const nextDailyReset = () => {
  const d = new Date();
  d.setHours(24, 5, 0, 0); // 次日 00:05，避开服务端日切抖动
  return d.getTime();
};

function usable(rec) {
  if (!rec.token) return false;
  if (rec.state === 'ok') return true;
  return nowMs() >= Number(rec.until || 0);
}

// 给调用方的一串 token：可用的在前（上次成功的排最前），冷却中的垫底（全冷却时不至于没 key 可用）
export function pickKeys() {
  const p = readPool();
  const rows = ACCOUNTS.map((a) => p.accounts[a.key]).filter((r) => r && r.token);
  const okRows = rows.filter(usable);
  const coolRows = rows.filter((r) => !usable(r)).sort((x, y) => Number(x.until || 0) - Number(y.until || 0));
  // 2026-12-02 老大纠偏：原来按 lastOkAt 降序（上次成功排最前）= sticky 在单号，
  // 实测 ms1 今天还在用、ms2 停在 11-30、ms3 停在 11-28，另两个号的免费额度白白闲置。
  // 改成「最久没被用」优先 → 三号轮转，魔粒余额均衡消耗；失败切换（quota/throttle）仍照旧。
  okRows.sort((x, y) => String(x.lastOkAt || '').localeCompare(String(y.lastOkAt || '')));
  return [...okRows, ...coolRows].map((r) => ({ key: r.key, token: r.token, cooling: !usable(r) }));
}

// 回写一次调用的结果。kind: ok | quota | throttle | invalid
export function report(key, kind, detail = '') {
  const p = readPool();
  const rec = p.accounts[key];
  if (!rec) return;
  const at = new Date().toISOString();
  rec.lastFailAt = kind === 'ok' ? rec.lastFailAt : at;
  if (kind === 'ok') {
    rec.state = 'ok';
    rec.until = 0;
    rec.lastError = '';
    rec.lastOkAt = at;
    rec.okCount = (rec.okCount || 0) + 1;
  } else {
    rec.failCount = (rec.failCount || 0) + 1;
    rec.lastError = `${kind}: ${String(detail).slice(0, 160)}`;
    if (kind === 'quota') { rec.state = 'quota'; rec.until = nextDailyReset(); }
    else if (kind === 'throttle') { rec.state = 'throttle'; rec.until = nowMs() + 3 * 60_000; }
    else if (kind === 'invalid') { rec.state = 'invalid'; rec.until = nowMs() + 30 * 60_000; }
    else { rec.state = 'transient'; rec.until = nowMs() + 2 * 60_000; }
    appendFailLog(rec.key, kind, detail);
  }
  writePool(p);
}

// 判定上游错误属于哪一类（给桥接/代理复用，规则与 bridge 的 isTierQuotaExhausted 对齐）
export function classifyFailure(status, body) {
  const t = String(body || '');
  // 只认「明确指额度」的说法。2026-11-28 修正：原来直接吃 /exceed|limit/，
  // 而 429 的限流文案常写 "Rate limit exceeded"，会被误判成额度耗尽 → 这个号被停到
  // 次日 00:05，等于白扔一天的号。魔搭真正额度耗尽长这样：429 + insufficient_quota。
  const quotaish = /insufficient[_\s-]?quota|insufficient[_\s-]?balance|(exceeded|exhausted|used\s+up)\s+(your\s+)?(current\s+)?quota|quota\s*(limit\s*)?(reached|exceeded|exhausted|used\s*up)|余额不足|额度(已)?(用尽|耗尽|不足|用完)|配额(不足|用尽|耗尽)/i.test(t);
  if (status === 402) return 'quota';
  if (quotaish) return 'quota';
  if (status === 429) return 'throttle';
  if (status === 401 || status === 403) return 'invalid';
  return 'transient';
}

// 给状态表用的可读行
export function statusRows() {
  const p = readPool();
  return ACCOUNTS.map((a) => {
    const r = p.accounts[a.key] || {};
    const cool = !usable(r);
    return {
      key: a.key, label: a.label,
      tokenTail: r.token ? `${String(r.token).slice(0, 4)}…${String(r.token).slice(-4)}` : '(无)',
      tokenFrom: r.tokenFrom || '',
      state: r.state || 'ok',
      until: r.until ? new Date(Number(r.until)).toLocaleString('sv-SE') : '',
      usable: !cool,
      uid: r.uid || '',
      lastError: r.lastError || '',
      okCount: r.okCount || 0,
      failCount: r.failCount || 0,
      lastOkAt: r.lastOkAt || '',
    };
  });
}

// ── CLI ───────────────────────────────────────────────────────────────
const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();

if (isMain) {
  const cmd = process.argv[2] || 'status';
  if (cmd === 'status') {
    for (const r of statusRows()) {
      const t = r.usable ? '✓' : '⏸';
      console.log(`${t} ${r.label} ${r.key} token=${r.tokenTail} ${r.tokenFrom} state=${r.state}${r.until ? ' until ' + r.until : ''} ok/fail=${r.okCount}/${r.failCount}${r.lastError ? ' · ' + r.lastError.slice(0, 80) : ''}`);
    }
  } else if (cmd === 'sync') {
    const only = process.argv[3] || null;
    const out = await syncTokens({ only, log: (m) => console.log(' ', m) });
    console.log(`同步完成：${out.filter((x) => x.ok).length}/${out.length} 个号有可用令牌`);
  } else if (cmd === 'reset') {
    const p = readPool();
    const only = process.argv[3];
    for (const a of ACCOUNTS) {
      if (only && a.key !== only) continue;
      Object.assign(p.accounts[a.key], { state: 'ok', until: 0, lastError: '' });
    }
    writePool(p);
    console.log('已清零冷却' + (only ? `（${only}）` : ''));
  } else {
    console.log('用法：node scripts/ms-pool.mjs status|sync [ms1]|reset [ms1]');
  }
}
