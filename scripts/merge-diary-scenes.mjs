#!/usr/bin/env node
// merge-diary-scenes.mjs — 把旧的三本日记（家 / QQ 私聊 / QQ 群聊）融成一本（2026-12-01）
//
// 背景：2026-11-27 拆成三个本子，私聊/群聊分别落在 diary/private、diary/group。
// 老大 12-01 定调「日记只写一份，这一份要总的她来写」，所以：
//   · 主本 diary/YYYY-MM-DD.md 是唯一一本；
//   · 旧分本按 `## HH:MM` 段落拆开，和主本同一天的段落按时间排序合并；
//   · 原件搬到 backups/diary-merge-<ts>/ 留底（不删），并整目录备份一次。
//
// 用法：
//   node scripts/merge-diary-scenes.mjs            # 干跑，只打印将要发生什么
//   node scripts/merge-diary-scenes.mjs --apply    # 真融合
//
// 幂等：旧分本搬走后没有源可捡，再跑就是「没有要融合的」。
import fs from 'node:fs';
import path from 'node:path';
import { diaryRoot } from '../src/scene-diary.js';

const APPLY = process.argv.includes('--apply');
const ROOT = diaryRoot();
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const BACKUP = path.join('D:/qq-bridge/backups', `diary-merge-${STAMP}`);
const LEGACY_SUBS = ['private', 'group'];

/** 拆成「段落」：`## HH:MM` 一段；一级标题（# 日期）不算内容。 */
function splitBlocks(raw) {
  const out = [];
  let cur = { at: '', lines: [] };
  const flush = () => {
    const body = cur.lines.join('\n').trim();
    if (body) out.push({ at: cur.at, body });
    cur = { at: '', lines: [] };
  };
  for (const line of String(raw ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { flush(); cur.at = h[1]; continue; }
    if (/^#\s+/.test(line)) continue;
    cur.lines.push(line);
  }
  flush();
  return out;
}

function render(day, blocks) {
  const head = `# ${day}`;
  if (!blocks.length) return `${head}\n`;
  const parts = blocks.map((b) => (b.at ? `## ${b.at}\n\n${b.body}` : b.body));
  return `${head}\n\n${parts.join('\n\n')}\n`;
}

/** 排序键：标题以 HH:MM 开头（允许「23:59（补）」「23:50 补」这类后缀）就按时间；否则按原序排最前。 */
function orderKey(block, idx) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(block.at || '').trim());
  if (!m) return [0, idx];
  return [1, Number(m[1]) * 60 + Number(m[2])];
}

function readIfAny(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; }
}

const jobs = [];
for (const sub of LEGACY_SUBS) {
  const dir = path.join(ROOT, sub);
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)); } catch { continue; }
  for (const name of names) {
    const day = name.slice(0, 10);
    const legacyRaw = readIfAny(path.join(dir, name));
    const legacyBlocks = splitBlocks(legacyRaw);
    if (!legacyBlocks.length) { jobs.push({ day, sub, file: path.join(dir, name), blocks: 0, empty: true }); continue; }
    jobs.push({ day, sub, file: path.join(dir, name), legacyBlocks });
  }
}

if (!jobs.length) {
  console.log(`没有要融合的旧分本（${ROOT} 下没有 private/ group/ 的 .md）。日记已经是单独一本。`);
  process.exit(0);
}

// 按日期归组，一天只算一次
const byDay = new Map();
for (const job of jobs) {
  if (job.empty) continue;
  const hit = byDay.get(job.day) || { day: job.day, blocks: [], files: [] };
  hit.blocks.push(...job.legacyBlocks);
  hit.files.push(job.file);
  byDay.set(job.day, hit);
}

console.log(`日记目录：${ROOT}`);
console.log(`发现 ${jobs.length} 个旧分本文件，涉及 ${byDay.size} 天。\n`);

const writes = [];
for (const day of [...byDay.keys()].sort()) {
  const hit = byDay.get(day);
  const mainFile = path.join(ROOT, `${day}.md`);
  const mainRaw = readIfAny(mainFile);
  const mainBlocks = splitBlocks(mainRaw);
  const merged = [...mainBlocks.map((b, i) => ({ ...b, idx: i })), ...hit.blocks.map((b, i) => ({ ...b, idx: 1000 + i }))]
    .map((b, i) => ({ ...b, sort: orderKey(b, i) }))
    .sort((a, b) => (a.sort[0] - b.sort[0]) || (a.sort[1] - b.sort[1]))
    .map(({ at, body }) => ({ at, body }));
  writes.push({ day, mainFile, mainRaw, merged, files: hit.files });
  console.log(`· ${day}：主本 ${mainBlocks.length} 段 + 旧分本 ${hit.blocks.length} 段 → ${merged.length} 段${mainRaw.trim() ? '' : '（主本原为空，新建）'}`);
}

if (!APPLY) {
  console.log('\n干跑结束。确认无误后加 --apply 执行（会先整目录备份到 backups/）。');
  process.exit(0);
}

fs.mkdirSync(path.join(BACKUP, 'src'), { recursive: true });
// 整目录留底（排除本次备份自身；diary 下没有别的子目录时会很轻）
try {
  fs.cpSync(ROOT, path.join(BACKUP, 'diary-before'), { recursive: true, force: true });
} catch (error) {
  console.error(`整目录备份失败，中止（不动原件）：${error?.message ?? error}`);
  process.exit(1);
}

for (const job of writes) {
  fs.writeFileSync(job.mainFile, render(job.day, job.merged), 'utf8');
  console.log(`· 已合并 ${job.day} → ${job.mainFile}`);
}
for (const job of jobs) {
  if (!job.file) continue;
  const sub = path.basename(path.dirname(job.file));
  const dest = path.join(BACKUP, 'src', sub);
  fs.mkdirSync(dest, { recursive: true });
  fs.renameSync(job.file, path.join(dest, path.basename(job.file)));
}
// 旧目录空了就顺手删掉（空目录无法回滚任何内容；目录本身在备份里也有）
for (const sub of LEGACY_SUBS) {
  const dir = path.join(ROOT, sub);
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch { /* 还有文件或不存在，留着 */ }
}

console.log(`\n融合完成。原件留底：${BACKUP}`);
console.log('回滚：把 backups 里的 src/private、src/group 拷回 diary/，再用 diary-before 覆盖主本。');
