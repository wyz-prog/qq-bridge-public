#!/usr/bin/env node
// xiaoji-recall.mjs — 翻旧账：在「归档原文」和「日记」里按关键词找原话。
//
// 为什么需要（2026-11-20）：
//   压缩只砍「当前会话窗口」，原文一直在 worlds/default/conversations/<日期>.jsonl 里，
//   但她没有任何一条指引、也没有一个趁手的工具去翻。memory-cli 只有 query/write/stats，
//   查的是精选要点（35 条），覆盖不了 25 天几百轮。结果就是：细节没丢，只是永远想不起来。
//   压缩阈值往下调之前，必须先把「能翻回原文」这条路铺好，否则调完就真的丢了。
//
// 用法:
//   node scripts/xiaoji-recall.mjs "白饭"                  # 所有日子，含"白饭"
//   node scripts/xiaoji-recall.mjs "白饭" "请客"           # 默认 AND：两个词都要有
//   node scripts/xiaoji-recall.mjs "议事大厅" --any        # OR
//   node scripts/xiaoji-recall.mjs "考试" --days=7 --limit=30
//   node scripts/xiaoji-recall.mjs "日记" --role=user --full
//   node scripts/xiaoji-recall.mjs --stats                 # 看归档覆盖到哪天
//
// 退出码：0 有命中｜1 没命中｜2 用法错误
import fs from 'node:fs';
import path from 'node:path';

const DSH_HOME = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '/home/user', '.dsh');
const WORLD = process.env.DSH_WORLD || 'default';
const CONV_DIR = path.join(DSH_HOME, 'worlds', WORLD, 'conversations');
const DIARY_DIR = path.join(DSH_HOME, 'worlds', WORLD, 'diary');

const argv = process.argv.slice(2);
const flags = {};
const words = [];
for (const a of argv) {
  const m = a.match(/^--([a-z-]+)(?:=(.*))?$/i);
  if (m) flags[m[1].toLowerCase()] = m[2] === undefined ? true : m[2];
  else words.push(a);
}

const LIMIT = Number(flags.limit) > 0 ? Number(flags.limit) : 20;
const DAYS = Number(flags.days) > 0 ? Number(flags.days) : 0;
const ANY = Boolean(flags.any);
const FULL = Boolean(flags.full);
const ROLE = flags.role ? String(flags.role) : '';
const JSON_OUT = Boolean(flags.json);
const SNIPPET = 46; // 命中词前后各留多少字

function roleLabel(role) {
  if (role === 'user') return '老大';
  if (role === 'assistant') return '小鱼';
  return role || '?';
}

function dayFiles() {
  if (!fs.existsSync(CONV_DIR)) return [];
  const files = fs.readdirSync(CONV_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
    .sort();
  if (!DAYS) return files.map((f) => path.join(CONV_DIR, f));
  const cutoff = Date.now() - DAYS * 86400_000;
  return files
    .filter((f) => {
      const t = Date.parse(f.slice(0, 10) + 'T23:59:59');
      return Number.isFinite(t) && t >= cutoff;
    })
    .map((f) => path.join(CONV_DIR, f));
}

function diaryFiles() {
  if (!fs.existsSync(DIARY_DIR)) return [];
  return fs.readdirSync(DIARY_DIR)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => path.join(DIARY_DIR, f));
}

function matches(text) {
  const low = text.toLowerCase();
  if (!words.length) return false;
  const hits = words.map((w) => low.includes(w.toLowerCase()));
  return ANY ? hits.some(Boolean) : hits.every(Boolean);
}

function snippet(text, joined) {
  if (FULL) return text;
  const low = text.toLowerCase();
  let at = -1;
  for (const w of words) {
    const i = low.indexOf(w.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return text.slice(0, SNIPPET * 2);
  const start = Math.max(0, at - SNIPPET);
  const end = Math.min(text.length, at + joined.length + SNIPPET);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`;
}

function fmtTime(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function collectConversations() {
  const hits = [];
  let scannedMsgs = 0;
  for (const file of dayFiles()) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      scannedMsgs++;
      if (ROLE && rec.role !== ROLE) continue;
      const content = typeof rec.content === 'string' ? rec.content : JSON.stringify(rec.content ?? '');
      if (!content || !matches(content)) continue;
      hits.push({
        kind: '对话',
        day: path.basename(file, '.jsonl'),
        at: Date.parse(rec.occurredAt) || 0,
        role: rec.role,
        text: snippet(content, words.join('')),
        chars: content.length,
      });
    }
  }
  return { hits, scannedMsgs };
}

function collectDiary() {
  const hits = [];
  for (const file of diaryFiles()) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const paras = raw.split(/\n{2,}/);
    for (const p of paras) {
      const text = p.replace(/^#+\s*/, '').trim();
      if (!text || !matches(text)) continue;
      hits.push({
        kind: '日记',
        day: path.basename(file, '.md'),
        at: Date.parse(file.slice(-13, -3)) || 0,
        role: 'diary',
        text: snippet(text, words.join('')),
        chars: text.length,
      });
    }
  }
  return hits;
}

function printStats() {
  const days = dayFiles().map((f) => path.basename(f, '.jsonl'));
  const diaries = diaryFiles().map((f) => path.basename(f, '.md'));
  console.log(`归档目录：${CONV_DIR}`);
  console.log(`对话：${days.length} 天（${days[0] || '-'} ~ ${days[days.length - 1] || '-'}）`);
  console.log(`日记：${diaries.length} 篇（${diaries[0] || '-'} ~ ${diaries[diaries.length - 1] || '-'}）`);
  const big = days.slice(-1)[0];
  if (big) {
    const size = fs.statSync(path.join(CONV_DIR, big + '.jsonl')).size;
    console.log(`最新一天文件：${big}.jsonl（${(size / 1024).toFixed(0)} KB）`);
  }
}

if (flags.stats) { printStats(); process.exit(0); }
if (!words.length) {
  console.error('用法: node scripts/xiaoji-recall.mjs "<关键词>" ["<关键词2>" ...] [--days=N] [--limit=N] [--any] [--full] [--role=user|assistant] [--stats]');
  process.exit(2);
}

const { hits: convHits, scannedMsgs } = collectConversations();
const all = [...convHits, ...collectDiary()].sort((a, b) => b.at - a.at);
const shown = all.slice(0, LIMIT);

if (JSON_OUT) {
  console.log(JSON.stringify({ words, scannedMsgs, total: all.length, hits: shown }, null, 2));
} else {
  if (!shown.length) {
    console.log(`没翻到「${words.join(ANY ? ' 或 ' : ' 且 ')}」——换了说法再试，或先 --stats 看归档覆盖到哪天。`);
    process.exit(1);
  }
  console.log(`翻到 ${all.length} 条（显示最近 ${shown.length} 条；扫了 ${scannedMsgs} 条归档消息）`);
  for (const h of shown) {
    const who = h.kind === '日记' ? '日记' : roleLabel(h.role);
    console.log(`${fmtTime(h.at)} [${h.kind}/${who}] ${h.text}`);
    if (h.chars > 120 && !FULL) console.log(`            （这条原文 ${h.chars} 字，要看全用 --full）`);
  }
  if (all.length > shown.length) console.log(`…还有 ${all.length - shown.length} 条，加 --limit=${all.length} 看全。`);
}
process.exit(0);
