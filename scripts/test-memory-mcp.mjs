#!/usr/bin/env node
// test-memory-mcp.mjs — 记忆库 MCP 硬钳 e2e（2026-11-18，对抗自查缺漏②）
// 真起 mcp-memory.js 服务器，真客户端握手，验证：
//   ① 谎报 scope 也只拿到 public 层（family 行不可见）
//   ② memory_write 传 privacy=family 被钳成 public
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-mcp-'));
process.env.XIAOJI_MEMORY_DIR = path.join(tmp, 'mem');
delete process.env.EMOTION_DB_PATH; // 无情绪库场景：fail-open 跳过
const { openStore, appendEvent } = await import('../src/lib-memory-store.mjs');
const db = openStore();
appendEvent(db, { who: '小吉', window: 'room', kind: 'account', privacy: 'family', content: '家人级秘密账：不敢用心了这笔。' });
appendEvent(db, { who: '小吉', window: 'qq-group', kind: 'event', privacy: 'public', content: '公开事件：群里今晚在赌关机。' });

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}`); } };

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL('../src/mcp/mcp-memory.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
  env: { ...process.env },
});
const client = new Client({ name: 'acl-test', version: '0.1.0' });
await client.connect(transport);
const tools = await client.listTools();
t('tools/list 含 memory_query', tools.tools.some((x) => x.name === 'memory_query'));
t('tools/list 含 memory_write', tools.tools.some((x) => x.name === 'memory_write'));

const qr = await client.callTool({ name: 'memory_query', arguments: { q: '不敢用心', limit: 10 } });
const qText = (qr.content || []).map((c) => c.text || '').join('\n');
t('谎报 scope 也拿不到 family 行内容（无泄漏）', !qText.includes('家人级秘密账'));
t('返回 public 层说明（硬钳提示）', qText.includes('家人级的账不在这里') || qText.includes('没有命中'));

const qr2 = await client.callTool({ name: 'memory_query', arguments: { q: '赌关机', limit: 10 } });
const q2Text = (qr2.content || []).map((c) => c.text || '').join('\n');
t('public 层正常可查', q2Text.includes('赌关机'));

const wr = await client.callTool({ name: 'memory_write', arguments: { kind: 'fact', content: '试图把这条写成 family 级', privacy: 'family' } });
const wText = (wr.content || []).map((c) => c.text || '').join('\n');
t('memory_write 传 family 被钳成 public', wText.includes('privacy=public'));
const row = db.prepare("SELECT privacy FROM events WHERE content LIKE '%试图把这条写成%'").get();
t('库里落盘确实是 public', row && row.privacy === 'public');

try { await client.close(); } catch {}
try { db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 }); }
catch (e) { console.warn('  warning: temp cleanup failed:', e.message); }
console.log(`\n结果：pass ${pass} / fail ${fail}`);
process.exit(fail ? 1 : 0);
