#!/usr/bin/env node
/**
 * ownership.mjs — 本轮文件所有权（2026-12-12，N17）
 *
 * 为什么加：租约是"临时抢、抢完放"，属于事后互斥；社区共识（Claude Code Agent Teams
 * 官方文档）是"两个 teammate 改同一文件必然互相覆盖，正解是按文件切分工作，让每个
 * teammate 拥有不同文件集"——那是事前分工。两者不冲突：分工定"谁该动"，租约定"此刻谁在动"。
 *
 * 语义（刻意做小）：
 *   · 一个 task 声明一批文件 → 别的 task 在这批文件上连租约都拿不到（guard 里先查分工）
 *   · 声明有 TTL（默认 120 分钟）。过期视为失效，否则一个烂尾任务能把仓库锁死
 *   · 同一 task 重复 claim 是幂等的（覆盖并续期）
 *   · 只认绝对路径归一化后的字符串，不做 glob——glob 会让"谁拥有"说不清
 *
 * 存储：state/ownership/<taskId>.json，随仓库走，不加密、不含业务内容
 * 用法：
 *   node scripts/ownership.mjs claim  --task <id> [--role sub] [--ttl 120] <file...>
 *   node scripts/ownership.mjs release --task <id>
 *   node scripts/ownership.mjs check  <file...>        # 被谁占 → exit 2
 *   node scripts/ownership.mjs list
 *   node scripts/ownership.mjs audit                    # 交集必然冲突，应恒为空
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'state', 'ownership');
const argv = process.argv.slice(2);
const cmd = argv[0];
const norm = (p) => path.resolve(ROOT, p).replace(/\\/g, '/').toLowerCase();

function flag(name, dflt) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
}
function files() {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { i++; continue; }
    out.push(a);
  }
  return out.filter((f) => !f.startsWith('-'));
}
function readAll() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => {
    try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; }
  }).filter(Boolean);
}
const alive = (o) => Date.now() < (o.expiresAt || 0);

if (cmd === 'claim') {
  const task = flag('--task', process.env.TASK_ID);
  if (!task) { console.error('✗ --task 必填（或用 TASK_ID 环境变量）'); process.exit(2); }
  const fsx = files().map(norm);
  if (!fsx.length) { console.error('✗ 至少给一个文件'); process.exit(2); }
  const ttlMin = Number(flag('--ttl', '120')) || 120;
  const others = readAll().filter((o) => o.task !== task && alive(o));
  const clash = [];
  for (const o of others) for (const f of fsx) if ((o.files || []).includes(f)) clash.push({ file: f, task: o.task });
  if (clash.length) {
    console.error('✗ 这些文件已被别的任务认领，别抢：');
    for (const c of clash) console.error(`    ${c.file}  ←  ${c.task}`);
    console.error('  要么换文件，要么等对方 release（或过期）。');
    process.exit(2);
  }
  fs.mkdirSync(DIR, { recursive: true });
  const rec = { task, role: flag('--role', process.env.ROLE || 'unknown'), files: fsx, ts: new Date().toISOString(), expiresAt: Date.now() + ttlMin * 60000 };
  fs.writeFileSync(path.join(DIR, `${task}.json`), JSON.stringify(rec, null, 2) + '\n');
  console.log(`✓ ${task} 认领 ${fsx.length} 个文件（TTL ${ttlMin} 分钟）`);
  process.exit(0);
}

if (cmd === 'release') {
  const task = flag('--task', process.env.TASK_ID);
  if (!task) { console.error('✗ --task 必填'); process.exit(2); }
  const p = path.join(DIR, `${task}.json`);
  if (fs.existsSync(p)) { fs.unlinkSync(p); console.log(`✓ 已释放 ${task}`); } else console.log(`（${task} 本来就没认领）`);
  process.exit(0);
}

if (cmd === 'check') {
  const fsx = files().map(norm);
  const me = flag('--task', process.env.TASK_ID || '');
  const hold = [];
  for (const o of readAll().filter(alive)) {
    if (me && o.task === me) continue;
    for (const f of fsx) if ((o.files || []).includes(f)) hold.push({ file: f, task: o.task, role: o.role });
  }
  if (!hold.length) { console.log('✓ 无人认领这些文件'); process.exit(0); }
  console.error('✗ 已被认领（事前分工优先于事后抢锁）：');
  for (const h of hold) console.error(`    ${h.file}  ←  ${h.task}（${h.role}）`);
  process.exit(2);
}

if (cmd === 'list') {
  const all = readAll();
  if (!all.length) { console.log('（没有任何任务认领文件）'); process.exit(0); }
  for (const o of all) {
    const st = alive(o) ? '有效' : '已过期';
    console.log(`- ${o.task}（${o.role}，${st}）：${(o.files || []).length} 个文件`);
  }
  process.exit(0);
}

if (cmd === 'audit') {
  // 同一文件被两个有效任务认领 = 分工本身错了，必须报出来
  const all = readAll().filter(alive);
  const map = new Map();
  const dup = [];
  for (const o of all) for (const f of o.files || []) {
    if (map.has(f) && map.get(f) !== o.task) dup.push(`${f}  ← ${map.get(f)} / ${o.task}`);
    else map.set(f, o.task);
  }
  if (dup.length) {
    if (argv.includes('--json')) console.log(JSON.stringify({ tasks: all.length, files: map.size, dups: dup }));
    else { console.error('✗ 有文件被两个任务同时认领：'); dup.forEach((d) => console.error('    ' + d)); }
    process.exit(1);
  }
  if (argv.includes('--json')) console.log(JSON.stringify({ tasks: all.length, files: map.size, dups: [] }));
  else console.log(`✓ 分工无交集（${all.length} 个任务，${map.size} 个文件）`);
  process.exit(0);
}

console.error('用法：claim|release|check|list|audit（见文件头）');
process.exit(2);
