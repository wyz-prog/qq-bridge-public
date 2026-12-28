// test-lingxi-probe.mjs —— 第 83 刀：createProbeLingxiWithCookie 直测
// 一步步 stub 掉 fetch：建会话 → 领 run → 对话 → 读余额，每条失败分支都要有对应 kind。
import { createProbeLingxiWithCookie } from '../src/bridge-lingxi-probe.js';

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

// 按 URL 关键字路由的 fetch 桩
function makeFetch(map) {
  return async (url) => {
    for (const [k, v] of Object.entries(map)) if (url.includes(k)) return typeof v === 'function' ? v(url) : v;
    throw new Error('未预期的请求 ' + url);
  };
}

const mk = (over = {}) => createProbeLingxiWithCookie({
  lingxiBasicHeaders: () => ({ Cookie: 'c=1' }),
  isTierQuotaExhausted: (t) => String(t).includes('quota'),
  isTierThrottled: (t) => String(t).includes('throttle'),
  LINGXI_BASE: 'http://lingxi.test',
  lingxiDeviceId: () => 'dev-1',
  lingxiRegion: () => '',
  ...over,
});

const realFetch = globalThis.fetch;
const withFetch = async (map, fn) => {
  globalThis.fetch = makeFetch(map);
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
};

const OK_SESS = res(200, JSON.stringify({ data: { session_id: 's-1' } }));
const OK_RUN = res(200, JSON.stringify({ data: { run_id: 'r-1' } }));
const OK_CHAT = res(200, JSON.stringify({ data: {} }));
const OK_BAL = res(200, JSON.stringify({ data: { total_balance: 900, bonus_credits: [] } }));

// 1. 建会话 401 → hard（登录态失效）
{
  const p = mk();
  const r = await withFetch({ sessions: res(401, 'no') }, () => p('c=bad', 'm'));
  okA(r.kind === 'hard' && r.detail.includes('401'), '建会话 401：hard');
}

// 2. 建会话 500 → fail
{
  const p = mk();
  const r = await withFetch({ sessions: res(500, 'boom') }, () => p('c=1', 'm'));
  okA(r.kind === 'fail' && r.detail.includes('建会话'), '建会话 500：fail');
}

// 3. 没给 session_id → fail
{
  const p = mk();
  const r = await withFetch({ sessions: res(200, '{}') }, () => p('c=1', 'm'));
  okA(r.kind === 'fail' && r.detail.includes('session_id'), '无 session_id：fail');
}

// 4. 领 run 报配额 → quota
{
  const p = mk();
  const r = await withFetch({ sessions: OK_SESS, runs: res(402, '{"quota":1}') }, () => p('c=1', 'm'));
  okA(r.kind === 'quota', '领 run 配额耗尽：quota');
}

// 5. 领 run 缺 run_id → fail
{
  const p = mk();
  const r = await withFetch({ sessions: OK_SESS, runs: res(200, '{}') }, () => p('c=1', 'm'));
  okA(r.kind === 'fail' && r.detail.includes('run_id'), '无 run_id：fail');
}

// 6. 全通 + 读到余额 → ok，带 balance
{
  const p = mk();
  const r = await withFetch({ sessions: OK_SESS, runs: OK_RUN, 'chat/completions': OK_CHAT, balance: OK_BAL }, () => p('c=1', 'm'));
  okA(r.kind === 'ok', '全通：ok');
  okA(r.balance === 900 && r.balanceUnit === '积分', '全通：带余额 900 积分');
  okA(r.detail.includes('900'), '全通：detail 里显示余额');
}

// 7. 全通但余额接口挂了 → 仍是 ok，退回「可用」话术
{
  const p = mk();
  const r = await withFetch({
    sessions: OK_SESS, runs: OK_RUN, 'chat/completions': OK_CHAT, balance: () => { throw new Error('bal down'); },
  }, () => p('c=1', 'm'));
  okA(r.kind === 'ok' && r.balance === undefined, '余额失败：仍 ok 且不带 balance');
  okA(r.detail.includes('可用'), '余额失败：退回可用话术');
}

// 8. 对话 403 → hard
{
  const p = mk();
  const r = await withFetch({ sessions: OK_SESS, runs: OK_RUN, 'chat/completions': res(403, 'no') }, () => p('c=1', 'm'));
  okA(r.kind === 'hard', '对话 403：hard');
}

// 9. 对话配额 / 限流
{
  const p = mk();
  const q = await withFetch({ sessions: OK_SESS, runs: OK_RUN, 'chat/completions': res(402, 'quota exhausted') }, () => p('c=1', 'm'));
  okA(q.kind === 'quota', '对话配额：quota');
  const t = await withFetch({ sessions: OK_SESS, runs: OK_RUN, 'chat/completions': res(429, 'throttle now') }, () => p('c=1', 'm'));
  okA(t.kind === 'throttle', '对话限流：throttle');
}

// 10. 网络异常 → fail 且带原因
{
  const p = mk();
  globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
  try {
    const r = await p('c=1', 'm');
    okA(r.kind === 'fail' && r.detail.includes('ECONNREFUSED'), '网络异常：fail 带原因');
  } finally { globalThis.fetch = realFetch; }
}

console.log(`✓ ${n} 条断言全部通过`);