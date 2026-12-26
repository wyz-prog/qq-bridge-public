// lazy-hub 自测：真的起门面 → 列工具 → 懒拉起后端 → 调用 → 看回收
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const idleCfg = process.env.TEST_CFG; // 可选：短回收阈值配置
const t0 = Date.now();
const transport = new StdioClientTransport({
  command: '/srv/\tools\\node\\node.exe',
  args: ['/srv/\qq-bridge\\scripts\\lazy-mcp-hub.mjs'],
  cwd: '/srv/\qq-bridge',
  env: idleCfg ? { ...process.env, LAZY_HUB_CONFIG: idleCfg } : process.env,
  stderr: 'inherit',
});
const c = new Client({ name: 'hub-selftest', version: '1.0.0' }, { capabilities: {} });
await c.connect(transport);
const txt = (r) => (r.content || []).map((x) => x.text || '').join('\n');

const tl = await c.listTools();
console.log(`[1] tools/list = ${tl.tools.map((t) => t.name).join(', ')} (${tl.tools.length} 个)  ${Date.now() - t0}ms`);

const st0 = txt(await c.callTool({ name: 'hub_status', arguments: {} }));
console.log(`[2] 初始 status: ${st0.replace(/\s+/g, ' ').slice(0, 160)}`);

const ht = txt(await c.callTool({ name: 'hub_tools', arguments: {} }));
console.log(`[3] hub_tools: ${ht.replace(/\s+/g, ' ').slice(0, 200)}`);

const t1 = Date.now();
const r1 = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'mpool_stats', arguments: {} } }));
console.log(`[4] hub_call mpool_stats (${Date.now() - t1}ms): ${r1.replace(/\s+/g, ' ').slice(0, 200)}`);

const r2 = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'list_windows', arguments: {} } }));
console.log(`[5] hub_call list_windows: ${r2.replace(/\s+/g, ' ').slice(0, 200)}`);

const r3 = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'sequentialthinking', arguments: { thought: '自测一步', thoughtNumber: 1, totalThoughts: 1, nextThoughtNeeded: false } } }));
console.log(`[6] hub_call sequentialthinking: ${r3.replace(/\s+/g, ' ').slice(0, 160)}`);

const r3b = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'qq_diary_stats', arguments: {} } }));
console.log(`[6b] hub_call qq_diary_stats: ${r3b.replace(/\s+/g, ' ').slice(0, 200)}`);

const bad = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'no_such_tool' } }));
console.log(`[7] 不存在的工具: ${bad.replace(/\s+/g, ' ').slice(0, 160)}`);

const st1 = txt(await c.callTool({ name: 'hub_status', arguments: {} }));
console.log(`[8] 调用后 status: ${st1.replace(/\s+/g, ' ').slice(0, 240)}`);

if (process.env.WAIT_RECYCLE === '1') {
  console.log('[9] 等 65 秒看闲置回收…');
  await new Promise((r) => setTimeout(r, 65000));
  const st2 = txt(await c.callTool({ name: 'hub_status', arguments: {} }));
  console.log(`[9] 回收后 status: ${st2.replace(/\s+/g, ' ').slice(0, 240)}`);
}

await c.close();
console.log(`DONE ${Date.now() - t0}ms`);
process.exit(0);
