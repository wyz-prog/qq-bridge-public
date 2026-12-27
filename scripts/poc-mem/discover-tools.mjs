// 发现后端 MCP 服务器的真实工具名（一次性用，写完 manifest 就不需要了）
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const targets = [
  { name: 'computer', command: '/srv/\tools\\node\\node.exe', args: ['/srv/\qq-bridge\\src\\mcp-computer-readonly.js'] },
  { name: 'model-pool', command: '/srv/\tools\\node\\node.exe', args: ['/srv/\agent-data\\.dsh\\plugins\\model-pool-mcp.mjs'] },
  { name: 'seq-thinking', command: '/srv/\tools\\node\\node.exe', args: ['/srv/\agent-data\\.dsh\\plugins\\seq-thinking-mcp.mjs'] },
];

for (const t of targets) {
  try {
    const transport = new StdioClientTransport({ command: t.command, args: t.args, cwd: '/srv/\qq-bridge', stderr: 'ignore' });
    const client = new Client({ name: 'discover', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);
    const tl = await client.listTools();
    console.log(`\n=== ${t.name} (${(tl.tools || []).length} 个工具) ===`);
    for (const tool of tl.tools || []) {
      console.log(`- ${tool.name}: ${(tool.description || '').replace(/\s+/g, ' ').slice(0, 120)}`);
    }
    await client.close();
  } catch (e) {
    console.log(`\n=== ${t.name} 失败 === ${e.message}`);
  }
}
process.exit(0);
