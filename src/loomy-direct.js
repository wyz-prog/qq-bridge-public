// loomy-direct.js —— Loomy（讯飞星火）直连三号池（2026-12-18 老大令「进群聊，做好并发与频率防范」）。
//
// 为什么不再走 DSH：0.3 之后 `resolveDshApiPort()` 返回的 API 端口对 POST /v1/chat/completions
// 直接回 405（GET /v1/models 也是 404），launch token 又抓不到 → 桥接侧必然 405，改端口无解。
// 实测直连官方端点三号全可用：串行间隔 12s → key-1 1653ms / key-2 4677ms / key-3 824ms 全 200，
// 一口气三连发 → 前两号 429。所以这里的纪律是「串行 + 每号最小间隔 + 429 退避 + 轮换」。
//
// 凭据：C:\… 里 supplier='loomy'
// 的 key-1/2/3（apiKey 即 session）。通过 python 读，本进程只缓存，不落盘、不打印。
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const CREDS_DB = '/home/user/.dsh/profiles/desktop/data/auths/credentials.sqlite';
const CHAT_URL = 'https://loomyad.xunfei.cn/api/v1/chat/completions';
const MIN_GAP_MS = 10_000;      // 同号两次调用最小间隔（实测 3 连发会 429）
const MIN_GAP_JITTER_MS = 3_000; // 2026-12-18：等距 10s 比人更像机器，加 0~3s 抖动打散节拍
const GLOBAL_GAP_MS = 2_500;    // 池级两发之间最小间隔
const GLOBAL_GAP_JITTER_MS = 1_500;
const COOLDOWN_BASE_MS = 60_000; // 429 后该号冷静
const COOLDOWN_MAX_MS = 10 * 60_000;
const CREDS_TTL_MS = 10 * 60_000;
const WAIT_MAX_MS = 4_000;       // 都不可用时最多等这么久，超时就 429 给调用方

let accounts = null;
let accountsAt = 0;
let lastCallAt = 0;              // 池级「上一发」时间戳
const state = new Map(); // uid → { lastAt, cooldownUntil, strikes, ok, fail }
let queue = Promise.resolve(); // 串行闸：一次只打一发

function loadAccounts() {
  const now = Date.now();
  if (accounts && now - accountsAt < CREDS_TTL_MS) return accounts;
  const py = [
    'import sqlite3,json',
    `c=sqlite3.connect(r'${CREDS_DB}')`,
    'out=[]',
    "for u,d in c.execute(\"select uid,data from credentials where supplier='loomy'\"):",
    '  try:',
    '    k=json.loads(d).get("apiKey")',
    '    if k and str(u).startswith("key-"): out.append({"uid":u,"key":k})',
    '  except Exception: pass',
    'print(json.dumps(out))',
  ].join('\n');
  let raw = '';
  for (const exe of ['python3', 'py', 'python']) {
    try { raw = execFileSync(exe, ['-c', py], { encoding: 'utf8', timeout: 15_000 }); break; } catch { /* 换下一个解释器 */ }
  }
  try {
    const list = JSON.parse(raw || '[]');
    if (list.length) { accounts = list; accountsAt = now; }
  } catch { /* 读不到就沿用旧缓存 */ }
  return accounts || [];
}

function pick(now) {
  const list = loadAccounts();
  // 池级最小间隔：换号也拉开，避免「换号=并发」（实测秒换号照样 429）
  const globalReadyAt = lastCallAt + GLOBAL_GAP_MS + Math.floor(Math.random() * GLOBAL_GAP_JITTER_MS);
  if (now < globalReadyAt) return { account: null, waitMs: globalReadyAt - now };
  let best = null;
  let soonest = 0;
  for (const a of list) {
    const s = state.get(a.uid) || {};
    // 连败计数随时间衰减：静置 15 分钟消一次，避免被临时限的号永久打入冷宫
    if (s.strikes && Date.now() - Number(s.failAt || 0) > 15 * 60_000) {
      s.strikes = Math.max(0, s.strikes - 1);
      s.coolingUntil = 0;
      s.failAt = Date.now();
      state.set(a.uid, s);
    }
    const readyAt = Math.max(
      Number(s.cooldownUntil || 0),
      Number(s.lastAt || 0) + MIN_GAP_MS + Math.floor(Math.random() * MIN_GAP_JITTER_MS),
    );
    if (readyAt <= now) {
      // 优先「没连败」的号，其次「最久没用过」的号 → 天然轮换，坏号自动靠后
      const score = (Number(s.strikes || 0) || 0) * 1e15 + Number(s.lastAt || 0);
      if (!best || score < best.__score) best = { ...a, __score: score, __s: s };
    } else {
      const wait = readyAt - now;
      if (!soonest || wait < soonest) soonest = wait;
    }
  }
  return { account: best, waitMs: best ? 0 : soonest };
}

function note(uid, ok, ms, status) {
  const s = state.get(uid) || { strikes: 0, ok: 0, fail: 0 };
  s.lastAt = Date.now();
  if (ok) { s.strikes = 0; s.cooldownUntil = 0; s.ok = (s.ok || 0) + 1; }
  else {
    s.strikes = Math.max(1, (s.strikes || 0) + 1);
    s.fail = (s.fail || 0) + 1;
    s.failAt = Date.now();
    if (status === 429 || status === 503) {
      s.cooldownUntil = Date.now() + Math.min(COOLDOWN_MAX_MS, COOLDOWN_BASE_MS * Math.pow(2, Math.min(3, s.strikes - 1)));
    }
  }
  s.lastMs = ms;
  state.set(uid, s);
}

function parseSse(text) {
  let content = '';
  let reasoning = '';
  let usage = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.+)$/);
    if (!m) continue;
    const payload = m[1].trim();
    if (payload === '[DONE]') continue;
    try {
      const j = JSON.parse(payload);
      const d = j?.choices?.[0]?.delta || {};
      if (typeof d.content === 'string') content += d.content;
      // spark-x2.6 先吐思维链再吐正文；正文为空时兜底用思维链（2026-12-18 实证）
      if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
      if (j?.usage) usage = j.usage;
    } catch { /* 半行/心跳：忽略 */ }
  }
  return { content: content || reasoning, usage };
}

async function callOnce(account, { messages, maxTokens, timeoutMs }) {
  const headers = {
    'Content-Type': 'application/json',
    authorization: `Bearer ${account.key}`,
    'loomy-version': '0.9.36',
    chatid: `chat-${crypto.randomUUID()}`,
    msgid: `msg-${crypto.randomUUID()}`,
    invokeorigin: 'user',
    traceparent: `00-${crypto.randomBytes(16).toString('hex')}-${crypto.randomBytes(8).toString('hex')}-01`,
  };
  const t0 = Date.now();
  lastCallAt = t0;
  const res = await fetch(CHAT_URL, {
    method: 'POST',
    headers,
    // 必须流式：实测非流式对某些号一律 429「模型服务当前繁忙」（2026-12-17 记录）
    body: JSON.stringify({
      model: 'deepseek-v4-flash-0731',
      max_tokens: Math.max(512, Math.min(4096, Number(maxTokens) || 1024)),
      messages,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: AbortSignal.timeout(Math.max(30_000, Math.min(120_000, Number(timeoutMs) || 60_000))),
  });
  const text = await res.text();
  const ms = Date.now() - t0;
  if (!res.ok) return { ok: false, status: res.status, ms, body: text.slice(0, 200) };
  const { content, usage } = parseSse(text);
  if (!content) return { ok: false, status: res.status, ms, body: 'empty-content:' + text.slice(0, 120) };
  return { ok: true, status: res.status, ms, content, usage };
}

/**
 * 打一次 Loomy（内部串行 + 轮换 + 429 退避）。最多试 2 个号。
 * @returns {Promise<{ok:boolean,status:number,ms:number,content?:string,usage?:object,account?:string,why?:string}>}
 */
export function callLoomy(opts) {
  const run = async () => {
    const started = Date.now();
    let picked = pick(Date.now());
    if (!picked.account) {
      const wait = Math.min(WAIT_MAX_MS, Math.max(0, Number(picked.waitMs) || 0));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      picked = pick(Date.now());
      if (!picked.account) return { ok: false, status: 429, ms: Date.now() - started, why: 'pool-limited（全号在冷却或间隔中）' };
    }
    return attempt(picked.account, [], started, opts);
  };
  const p = queue.then(run, run);
  queue = p.then(() => undefined, () => undefined);
  return p;
}

async function attempt(first, tried, started, opts) {
  // 最多试 3 个号：被临时限的号（429）不会拖死整发，换到能通的号为止
  let account = first;
  while (account) {
    try {
      const r = await callOnce(account, opts);
      note(account.uid, r.ok, r.ms, r.status);
      tried.push(`${account.uid}:${r.status}`);
      if (r.ok) return { ok: true, status: r.status, ms: Date.now() - started, content: r.content, usage: r.usage, account: account.uid };
      if ((r.status === 429 || r.status === 503) && tried.length < 3) {
        await new Promise((res2) => setTimeout(res2, GLOBAL_GAP_MS + 200));
        const next = pick(Date.now()).account;
        if (next && next.uid !== account.uid) { account = next; continue; }
      }
      return { ok: false, status: r.status, ms: Date.now() - started, why: `${tried.join('|')} ${String(r.body || '').slice(0, 80)}` };
    } catch (e) {
      note(account.uid, false, 0, 0);
      return { ok: false, status: 0, ms: Date.now() - started, why: `${account.uid} ${e?.name}: ${String(e?.message || '').slice(0, 80)}` };
    }
  }
  return { ok: false, status: 429, ms: Date.now() - started, why: `pool-limited ${tried.join('|')}` };
}

/** 池子快照（给 /v1/status 与自检用），不含 key */
export function loomyPoolSnapshot() {
  const now = Date.now();
  return loadAccounts().map((a) => {
    const s = state.get(a.uid) || {};
    return {
      uid: a.uid,
      ok: s.ok || 0,
      fail: s.fail || 0,
      lastMs: s.lastMs || 0,
      coolingForSec: Math.max(0, Math.round((Number(s.cooldownUntil || 0) - now) / 1000)),
      gapForSec: Math.max(0, Math.round((Number(s.lastAt || 0) + MIN_GAP_MS - now) / 1000)),
    };
  });
}
