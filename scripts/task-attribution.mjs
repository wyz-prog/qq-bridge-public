#!/usr/bin/env node
/**
 * task-attribution.mjs — 维护「会话 → 任务」映射（2026-12-12，N22）
 *
 * 映射文件默认 state/session-task.json（可用 SESSION_TASK_FILE 覆盖）：
 *   { sessions: { <DSH sessionId>: <taskId> }, keys: { <QQ 会话 key>: <taskId> } }
 *
 * 用法：
 *   node scripts/task-attribution.mjs bind --session s1 --task t-20261212-abcd
 *   node scripts/task-attribution.mjs bind --key channel:qq#group:1001 --task t-xxx
 *   node scripts/task-attribution.mjs unbind --session s1
 *   node scripts/task-attribution.mjs list [--json]
 *
 * 为什么要有这个工具：归因的前提是"有人明确说过哪个会话属于哪一单"。
 * 没有这一步，报表只能把所有花费都塞进 unattributed——那等于没有归因。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTaskMap, saveTaskMap, UNATTRIBUTED } from '../src/task/task-attribution.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILE = process.env.SESSION_TASK_FILE || path.join(ROOT, 'state', 'session-task.json');
const argv = process.argv.slice(2);
const cmd = argv[0] || 'list';
const argOf = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const map = loadTaskMap(FILE);

if (cmd === 'bind') {
  const session = argOf('--session', '');
  const key = argOf('--key', '');
  const task = argOf('--task', '');
  if ((!session && !key) || !task) {
    console.error('用法：node scripts/task-attribution.mjs bind (--session <sid> | --key <k>) --task <taskId>');
    process.exit(2);
  }
  if (session) map.sessions[session] = task;
  if (key) map.keys[key] = task;
  saveTaskMap(FILE, map);
  console.log(`✓ 已绑定 ${session ? `session=${session}` : ''}${session && key ? ' ' : ''}${key ? `key=${key}` : ''} → ${task}`);
  process.exit(0);
}

if (cmd === 'unbind') {
  const session = argOf('--session', '');
  const key = argOf('--key', '');
  if (!session && !key) {
    console.error('用法：node scripts/task-attribution.mjs unbind (--session <sid> | --key <k>)');
    process.exit(2);
  }
  let removed = 0;
  if (session && map.sessions[session]) { delete map.sessions[session]; removed += 1; }
  if (key && map.keys[key]) { delete map.keys[key]; removed += 1; }
  saveTaskMap(FILE, map);
  console.log(`${removed ? '✓' : '·'} 解绑 ${removed} 条${removed ? '' : '（本来就没有）'}`);
  process.exit(0);
}

if (cmd === 'list') {
  const out = {
    file: FILE,
    sessions: map.sessions,
    keys: map.keys,
    unattributed: UNATTRIBUTED,
  };
  if (argv.includes('--json')) {
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  }
  const s = Object.entries(map.sessions);
  const k = Object.entries(map.keys);
  console.log(`任务归因映射 — ${FILE}`);
  if (!s.length && !k.length) console.log('  （空：所有花费都会归入 unattributed）');
  for (const [sid, task] of s) console.log(`  session ${sid} → ${task}`);
  for (const [key, task] of k) console.log(`  key     ${key} → ${task}`);
  process.exit(0);
}

console.error(`未知子命令：${cmd}（可用 bind / unbind / list）`);
process.exit(2);
