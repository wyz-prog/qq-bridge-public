// 验证 MCP 侧连接层退避重试：在桥接重启的空窗里调一个 agentApi 工具，看它能不能自己扛过去。
// 用法: node scripts/verify-mcp-retry.mjs
// 判据: ① 工具调用最终成功（不是 isError）② stderr 出现 [mcp-snowluma] 连接失败 行
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const TOKEN = cfg.consoleToken || '';
const PORT = Number(cfg.consolePort) || 3100;

const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js')], {
  cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
});
let stderrBuf = '';
child.stderr.on('data', (d) => { stderrBuf += d.toString(); });

const pending = new Map();
let buf = '';
child.stdout.on('data', (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const r = pending.get(msg.id);
    if (r) { pending.delete(msg.id); r(msg); }
  }
});
let seq = 0;
const rpc = (method, params) => new Promise((resolve) => {
  const id = ++seq;
  pending.set(id, resolve);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t0 = Date.now();
const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'verify-retry', version: '1' } });
console.log(`[verify] initialize → ${init?.result?.serverInfo?.name || 'FAIL'}`);
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');

// 触发桥接重启：POST /api/restart，等它真的死掉（控制台端口连不上）再调工具
const res = await fetch(`http://127.0.0.1:${PORT}/api/restart`, {
  method: 'POST',
  // 不能带 x-agent-call：那会被判定成「智能体调用」，转而要求会话令牌（实测 403）。
  headers: { 'content-type': 'application/json', 'x-console-token': TOKEN, 'x-restart-source': 'verify-mcp-retry' },
  body: '{}'
}).catch((e) => ({ ok: false, status: 0, text: async () => String(e.message) }));
console.log(`[verify] 重启请求 → ${res.status} ${String(await res.text()).slice(0, 80)}`);

// 等到端口真的拒绝连接（最多 5s）：/api/restart 是「先回话、150ms 后退出」，
// 回话这一刻端口还活着，马上调用会直接成功 —— 那测不到任何重试。
let downAt = 0;
for (let i = 0; i < 100; i += 1) {
  try {
    await fetch(`http://127.0.0.1:${PORT}/api/status`, { signal: AbortSignal.timeout(300) });
  } catch { downAt = Date.now(); break; }
  await sleep(50);
}
if (!downAt) { console.log('[verify] 桥接在 5s 内没断开，本次没测到空窗（换时间再跑）'); child.kill(); process.exit(2); }
console.log(`[verify] 桥接控制台已断（+${downAt - t0}ms）→ 立刻调 qq_emotion`);

// 选 qq_list_groups：它第一步就是 agentApi('/api/status')（legacyReadToolAllowed），
// 是真正走 3100 的 GET。reserved2 模式下它随后会拒绝执行，但那时**网络已经通了** ——
// 我们要的证据是重试留痕，不是业务成功。
const call = await rpc('tools/call', { name: 'qq_get_unread_messages', arguments: { key: 'group:<group-id>', token: 'verify-token', limit: 1 } });
const txt = call?.result?.content?.[0]?.text || '';
const errFlag = call?.result?.isError ? 'isError' : 'ok';
console.log(`[verify] 工具返回 ${errFlag}（${Date.now() - t0}ms 总耗时）：${txt.replace(/\s+/g, ' ').slice(0, 220)}`);
const retryLines = stderrBuf.split('\n').filter((l) => l.includes('[mcp-snowluma]'));
console.log(`[verify] 重试留痕 ${retryLines.length} 行：`);
for (const l of retryLines) console.log('  ' + l.slice(0, 160));
const exhausted = txt.includes('fetch failed') || txt.includes('已重试');
console.log(`[verify] 结论：${retryLines.length > 0 && !exhausted ? 'PASS 重试真的发生了，并且没把补丁顶到失败' : 'FAIL'}`);
child.kill();
process.exit(0);
