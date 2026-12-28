#!/usr/bin/env node
// MCP 租约服务器的协议契约测试（2026-12-12，N16）
// 为什么要有：MCP 是"客户端说什么、服务器必须回什么"的协议，靠手敲 JSON 试不出口径；
// 一旦 stdout 混进日志或 id 对不上，豆包侧会静默失败——那种错最难查。
// 判据：①五个方法都按 JSON-RPC 回；②acquire 成功/冲突两种结果都对；③stdout 只有 JSON 行。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER = path.join(ROOT, 'scripts', 'mcp-lease-server.mjs');
const LEASE = path.join(ROOT, 'scripts', 'task-lease.mjs');
const probe = path.join(os.tmpdir(), `mcp-probe-${Date.now()}.js`);
fs.writeFileSync(probe, '// probe\n');
const WS = 'mcp-test';
// 测试永远不许用豆包的 ws（2026-12-12 教训）：早期版本默认 ws 就是 doubao-mcp，
// 于是"测试"在事件流里给豆包伪造了 3 条接入证据，差点被当成真调用记进覆盖率。
if (/^doubao/i.test(WS)) { console.log(`  ✗ 测试 ws 不能用豆包的名字：${WS}`); process.exit(1); }

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); } };

function ask(lines, ws = WS) {
  const r = spawnSync(process.execPath, [SERVER], { input: lines.join('\n') + '\n', encoding: 'utf8', env: { ...process.env, COORD_WS: ws } });
  const out = (r.stdout || '').trim().split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return { bad: l }; }
  });
  return out;
}
const call = (id, name, args) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

console.log('\n【MCP 租约协议】');

// ① 握手 + 工具清单
const r1 = ask([
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
]);
ok('stdout 全是合法 JSON 行（没有日志混进协议流）', r1.every((x) => !x.bad), JSON.stringify(r1.filter((x) => x.bad)));
ok('initialize 回协议版本', r1[0]?.result?.protocolVersion === '2024-11-05');
ok('notifications 不回应（只回 2 行）', r1.length === 2, `实际 ${r1.length} 行`);
ok('tools/list 三个工具', r1[1]?.result?.tools?.length === 3, JSON.stringify(r1[1]?.result?.tools?.map((t) => t.name)));

// ② acquire 成功 + status 能看到
const r2 = ask([
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'selftest', version: '1' } } }),
  call(3, 'lease_acquire', { files: [probe], desc: 'MCP 自测', ttlMin: 5 }),
  call(4, 'lease_status', {}),
]);
ok('acquire 成功（无 isError）', r2[1]?.result && !r2[1].result.isError && /已占用/.test(r2[1].result.content[0].text), JSON.stringify(r2[1]));
ok('status 能看到自己占的文件', /MCP 自测|mcp-test/.test(r2[2]?.result?.content?.[0]?.text || ''), JSON.stringify(r2[2]?.result?.content));

// ②b 客户端指纹必须落到事件流（2026-12-12 补）：ws 名谁都能自称，clientInfo 才是"谁在调"的证据。
// 没有这条，自测在 doubao-mcp 这个 ws 下留的事件会被误当成豆包真调用（实际发生过）。
const eventsFile = path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
const tail = (() => { try { return fs.readFileSync(eventsFile, 'utf8').trim().split('\n').slice(-40).join('\n'); } catch { return ''; } })();
ok('事件流带 client=selftest/1（握手指纹透传到 task-lease）', /client=selftest\/1/.test(tail), '最近事件里没有 client= 字段');

// ③ 冲突：别人先占，MCP 再抢必须 isError 且指出占用方
// 先把自己（mcp-test）的租约放掉，否则同 ws 再占是幂等成功，测不到冲突分支。
spawnSync(process.execPath, [LEASE, 'release', probe], { encoding: 'utf8', env: { ...process.env, COORD_WS: WS } });
spawnSync(process.execPath, [LEASE, 'guard', probe, '-d', '别人先占', '--ttl', '5'], { encoding: 'utf8', env: { ...process.env, COORD_WS: 'mcp-test-other' } });
const r3 = ask([
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  call(5, 'lease_acquire', { files: [probe], desc: '抢已被占' }),
], 'mcp-test-second');
const txt = r3[1]?.result?.content?.[0]?.text || '';
ok('冲突返回 isError=true', r3[1]?.result?.isError === true, txt);
ok('冲突文本指出占用方', /mcp-test-other|冲突/.test(txt), txt.slice(0, 120));

// ④ release 收尾
const r4 = ask([
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  call(6, 'lease_release', { files: [probe] }),
]);
ok('release 成功', r4[1]?.result && !r4[1].result.isError, JSON.stringify(r4[1]));

spawnSync(process.execPath, [LEASE, 'release', probe], { encoding: 'utf8', env: { ...process.env, COORD_WS: 'mcp-test-other' } });
try { fs.unlinkSync(probe); } catch { /* 已经删了 */ }

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
