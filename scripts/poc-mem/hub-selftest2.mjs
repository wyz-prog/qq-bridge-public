// lazy-hub v2 自测：4 元工具 / 目录搜索 / schema 查询 / 抖音套娃 / 闲置回收
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const t0 = Date.now();
const transport = new StdioClientTransport({
  command: '/srv/\tools\\node\\node.exe',
  args: ['/srv/\qq-bridge\\scripts\\lazy-mcp-hub.mjs'],
  cwd: '/srv/\qq-bridge',
  env: process.env,
  stderr: 'inherit',
});
const c = new Client({ name: 'hub-selftest2', version: '1.0.0' }, { capabilities: {} });
await c.connect(transport);
const txt = (r) => (r.content || []).map((x) => x.text || '').join('\n');

try {
  const ins = typeof c.getInstructions === 'function' ? c.getInstructions() : '(此 SDK 无 getInstructions)';
  console.log(`[0] initialize.instructions: ${String(ins).replace(/\s+/g, ' ').slice(0, 220)}`);
} catch (e) {
  console.log(`[0] instructions 读不到：${e.message}`);
}

const tl = await c.listTools();
console.log(`[1] tools/list = ${tl.tools.map((t) => t.name).join(', ')} (${tl.tools.length} 个)  ${Date.now() - t0}ms`);

console.log(`[2] hub_status: ${txt(await c.callTool({ name: 'hub_status', arguments: {} })).replace(/\s+/g, ' ').slice(0, 200)}`);

const q = txt(await c.callTool({ name: 'hub_tools', arguments: { query: '截图' } }));
console.log(`[3] hub_tools query=截图: ${q.replace(/\s+/g, ' ').slice(0, 200)}`);

const d1 = txt(await c.callTool({ name: 'hub_describe', arguments: { name: 'mpool_search' } }));
console.log(`[4] hub_describe mpool_search: ${d1.replace(/\s+/g, ' ').slice(0, 260)}`);

const d2 = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'screenshot', arguments: {} } }));
console.log(`[5] hub_call screenshot: ${d2.replace(/\s+/g, ' ').slice(0, 100)}`);

const s1 = Date.now();
const dy = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'douyin_tools', arguments: {} } }));
console.log(`[6] hub_call douyin_tools (${Date.now() - s1}ms): ${dy.replace(/\s+/g, ' ').slice(0, 260)}`);

const qd = txt(await c.callTool({ name: 'hub_call', arguments: { name: 'qq_diary_stats', arguments: {} } }));
console.log(`[7] hub_call qq_diary_stats: ${qd.replace(/\s+/g, ' ').slice(0, 120)}`);

const bad = txt(await c.callTool({ name: 'hub_describe', arguments: { name: 'nope' } }));
console.log(`[8] hub_describe 不存在: ${bad.replace(/\s+/g, ' ').slice(0, 120)}`);

console.log(`[9] 收尾 status: ${txt(await c.callTool({ name: 'hub_status', arguments: {} })).replace(/\s+/g, ' ').slice(0, 320)}`);

await c.close();
console.log(`DONE ${Date.now() - t0}ms`);
process.exit(0);
