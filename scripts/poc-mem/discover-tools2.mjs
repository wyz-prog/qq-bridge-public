// 发现 qq-diary / douyin-duty 的真实工具名
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const targets = [
  { name: 'qq-diary', command: '/srv/\360Downloads\\node.exe', args: ['/srv/\qq-bridge\\src\\mcp-qq-diary.js'] },
  {
    name: 'douyin-duty',
    command: '/srv/\tools\\node\\node.exe',
    args: ['/srv/\agent-data\\.dsh\\plugins\\douyin-lazy-mcp.mjs'],
    env: { DOUYIN_HOME: '/srv/\agent-data\\.dsh\\douyin-duty', DOUYIN_PORT: '9333' },
  },
];

for (const t of targets) {
  try {
    const transport = new StdioClientTransport({
      command: t.command,
      args: t.args,
      cwd: '/srv/\qq-bridge',
      stderr: 'ignore',
      env: { ...process.env, ...(t.env || {}) },
    });
    const client = new Client({ name: 'discover', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);
    const tl = await client.listTools();
    console.log(`\n=== ${t.name} (${(tl.tools || []).length} 个工具) ===`);
    for (const tool of tl.tools || []) {
      console.log(`- ${tool.name}: ${(tool.description || '').replace(/\s+/g, ' ').slice(0, 110)}`);
    }
    await client.close();
  } catch (e) {
    console.log(`\n=== ${t.name} 失败 === ${e.message}`);
  }
}
process.exit(0);
