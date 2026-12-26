#!/usr/bin/env node
// 把「你的钥匙」那段重新发一遍到两份指令文件（家的房间 + QQ 聊天工作区）。
// 为什么要单独一个脚本：bridge 只在签名变化时才重写，而这次改的是**文案**不是令牌，
// 签名一模一样，等桥接自己刷就永远刷不到。指令文件是每次请求重读的，写完下一轮就生效。
// 用法：node scripts/republish-room-block.mjs [--dryrun]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRoomTokenBlock } from '../src/bridge-room-token-block.js';
import { ROOM_TOKEN_BEGIN } from '../src/bridge-islands-core.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');
const ROOM_TOKEN_END = '<!-- qq-token:end -->';
const targets = [
  path.join(os.homedir(), '.dsh', 'worlds', 'default', 'room', 'AGENTS.md'),
  process.env.QQ_AGENTS_WORKSPACE_FILE || path.join(ROOT, 'state', 'agents', 'AGENTS.md')
];
const dry = process.argv.includes('--dryrun');
const block = createRoomTokenBlock({ ROOM_TOKEN_BEGIN, ROOM_TOKEN_END })([]);

for (const target of targets) {
  let existing = '';
  try { existing = fs.readFileSync(target, 'utf8'); } catch { console.log(`跳过（读不到）：${target}`); continue; }
  const b = existing.indexOf(ROOM_TOKEN_BEGIN);
  const e = existing.indexOf(ROOM_TOKEN_END);
  if (b === -1 || e <= b) { console.log(`跳过（没有标记段）：${target}`); continue; }
  const next = existing.slice(0, b) + block + existing.slice(e + ROOM_TOKEN_END.length);
  if (next === existing) { console.log(`无变化：${target}`); continue; }
  if (!dry) fs.writeFileSync(target, next, 'utf8');
  console.log(`${dry ? '[dryrun] 将改写' : '已改写'}：${target}（${existing.length} → ${next.length} 字节）`);
}
if (dry) console.log('\n--- 新段落 ---\n' + block);
