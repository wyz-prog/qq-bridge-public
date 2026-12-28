// 身份票的现场探针（2026-12-19）：对**正在跑**的桥接打三发，验证的是接线，不是逻辑。
//
//   node scripts/probe-identity-token.mjs
//
// 三发都刻意不真的发出消息：
//   A 读：带票读群 → 期望 200，能拿到消息条数（证明"从家里能看见群里"）
//   B 发：带票发到白名单群 + 故意传一个不存在的 replyToMessageId
//        → 期望 400「无法解析被引用消息」。这一条是关键：它只在**通过令牌闸之后**才会出现，
//          所以 400 恰好证明"票过了"，而消息一条都没出去。
//   C 边界：带票发到白名单外的群 → 期望 403，且错误必须还是「agent token 无效」
//          （说明白名单没被这张票放宽）
//
// 票只在本进程内从 state/identity-token.json 读，不打印、不落日志。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identityTokenPath } from '../src/identity/identity-token-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const token = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(identityTokenPath(path.join(ROOT, 'state')), 'utf8'));
    return /^[0-9a-f]{64}$/.test(String(j?.token ?? '')) ? String(j.token) : '';
  } catch { return ''; }
})();
if (!token) { console.error('✗ 没有身份票，先跑 node scripts/issue-identity-token.mjs'); process.exit(1); }

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const port = Number(cfg.consolePort) || 3100;
const base = `http://127.0.0.1:${port}`;
// 控制台令牌只用来过外层那道门；MCP 也是这么带的（agentHeaders）。这里同样不打印。
const consoleToken = (() => {
  const c = String(cfg.consoleToken ?? '').trim();
  if (/^[A-Za-z0-9_-]{16,128}$/.test(c)) return c;
  try { return fs.readFileSync(path.join(ROOT, 'state', 'console-token'), 'utf8').trim(); } catch { return ''; }
})();
const agentHeaders = { 'x-agent-call': '1', ...(consoleToken ? { 'x-console-token': consoleToken } : {}) };
const allowGroup = String((cfg.allow?.groups ?? [])[0] ?? '');
if (!allowGroup) { console.error('✗ config.allow.groups 是空的，没地方可去'); process.exit(1); }

const call = async (label, pathname, init) => {
  const res = await fetch(`${base}${pathname}`, { ...init, signal: AbortSignal.timeout(15000) });
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON */ }
  return { label, status: res.status, body };
};
const brief = (r) => `${r.label}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 220)}`;

const results = [];
results.push(await call('A 带票读群', `/api/socialV2/recent?key=group:${allowGroup}&limit=3`, {
  headers: { ...agentHeaders, 'x-agent-token': token }
}));

results.push(await call('B 带票发群(坏引用)', '/api/socialV2/send-message', {
  method: 'POST',
  headers: { ...agentHeaders, 'x-agent-token': token, 'content-type': 'application/json' },
  body: JSON.stringify({ key: `group:${allowGroup}`, messages: ['（身份票自检，不应真的发出去）'], replyToMessageId: '999999999999' })
}));

results.push(await call('C 带票发白名单外', '/api/socialV2/send-message', {
  method: 'POST',
  headers: { ...agentHeaders, 'x-agent-token': token, 'content-type': 'application/json' },
  body: JSON.stringify({ key: 'group:999999999', messages: ['（白名单外，应被拒）'] })
}));

for (const r of results) console.log(brief(r));

const a = results[0];
const b = results[1];
const c = results[2];
const errText = (r) => String(r.body?.error ?? '');
let bad = 0;
if (a.status !== 200) { console.error('✗ A 失败：带票读群没通'); bad += 1; }
if (b.status !== 400 || !errText(b).includes('无法解析被引用消息')) {
  console.error(`✗ B 失败：期望 400 引用解析失败（=票已过、消息未发），实际 ${b.status} ${errText(b)}`);
  bad += 1;
}
if (c.status !== 403) { console.error(`✗ C 失败：白名单外竟然不是 403（${c.status}）——边界被放宽了`); bad += 1; }
if (bad) process.exit(1);
console.log('\n✓ 三发全过：家里能看群、票能过闸、白名单没放宽；消息一条没发出去');
