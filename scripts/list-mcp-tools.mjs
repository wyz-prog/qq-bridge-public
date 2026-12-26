// 只列 MCP 当前实际挂载的工具名，便于挑一个走 3100 的做重试验证。不重启任何东西。
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = 'D:/qq-bridge';
const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js')], {
  cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
});
let buf = '';
const pending = new Map();
child.stdout.on('data', (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    const r = pending.get(m.id); if (r) { pending.delete(m.id); r(m); }
  }
});
let seq = 0;
const rpc = (method, params) => new Promise((res) => { const id = ++seq; pending.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'list', version: '1' } });
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
const list = await rpc('tools/list', {});
const names = (list?.result?.tools || []).map((t) => t.name);
console.log('count=', names.length);
console.log(names.join(' '));
child.kill();
process.exit(0);
