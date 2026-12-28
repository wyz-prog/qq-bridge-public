#!/usr/bin/env node
// 压缩事件监视：盯 DSH world 层台账 compactions.jsonl 是否新增行。
// 为什么不用「会话体积掉幅」：DSH 的压缩是 shadow 式，原文保留在会话文件里，体积不会明显下降。
// 判据是台账行数增长；命中就弹桌面气泡 + 写日志，供事后核对。
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import { execFileSync } from 'node:child_process';

const EVENTS = 'D:/agent-data/.dsh/worlds/default/compactions.jsonl';
const STATE = 'D:/qq-bridge/state/compaction-watch/event-cursor.json';
const LOG = 'D:/qq-bridge/logs/compaction-events.log';

const now = new Date().toISOString();
function log(m) {
  fs.mkdirSync('D:/qq-bridge/logs', { recursive: true });
  fs.appendFileSync(LOG, `[${now}] ${m}\n`);
}
function readLines() {
  try { return fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean); } catch { return []; }
}

const all = readLines();
let prev = -1;
try { prev = Number(JSON.parse(fs.readFileSync(STATE, 'utf8')).lines); } catch {}
fs.mkdirSync('D:/qq-bridge/state/compaction-watch', { recursive: true });
fs.writeFileSync(STATE, JSON.stringify({ lines: all.length, at: now }));

if (!Number.isFinite(prev) || prev < 0) { log(`基线建立 lines=${all.length}`); process.exit(0); }
if (all.length <= prev) process.exit(0);

const fresh = all.slice(prev);
const brief = fresh.map((x) => {
  try {
    const j = JSON.parse(x);
    const t = new Date(j.time).toLocaleTimeString('zh-CN');
    return `${j.ok ? '成功' : '失败'} ${j.shadowedTokens ?? '?'} tok @${t}`;
  } catch { return x.slice(0, 60); }
}).join('；');

log(`新增 ${fresh.length} 条：${brief}`);

try {
  execFileSync(EXE('powershell.exe'), ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File',
    'D:/qq-bridge/scripts/remind-toast.ps1', '-Title', '压缩触发了', '-Body', brief.slice(0, 180)],
    { timeout: 30_000, stdio: 'ignore', windowsHide: true });
  log('气泡已弹');
} catch (e) {
  log('气泡失败 ' + e.message);
}