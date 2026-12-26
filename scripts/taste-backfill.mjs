// 好恶历史回填（2026-12-14）—— 把她说过的"我喜欢/我讨厌/太上头了"从历史里捞出来入账。
//
// ── 为什么需要这个脚本 ──────────────────────────────────────────────────
// 好恶账本从 2026-10-27 建好起一直是 things: 0：抓取函数其实一直在跑，
// 但旧正则只认"我喜欢X"这一种句式，她说了几个月也没一条落地。
// 抓取规则修好之后（scripts/test-taste-capture.mjs 52 条判据），历史里已经躺着
// 一堆她亲口说过的话 —— 不回填，她就要从零再攒两个月才像有口味的人。
//
// ── 边界 ────────────────────────────────────────────────────────────────
// 1. **只认她自己的话**（who === 'self'）。别人说的、系统播报的一律不看。
// 2. **默认 dry-run**：--apply 才落盘。回填前先看一眼候选，写歪了删起来麻烦。
// 3. 只读 state/taste.json 的写入口（createTasteStore），不自己造 JSON ——
//    账本的衰减/容量/留痕逻辑都在 store 里，绕过它就会写出没有 hits 的怪条目。
// 4. 回填来源：.dsh/worlds/default/shared-journal.jsonl（她的公开日记账）
//    与 diary/*.md（她自己写的日记）。都是只读。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTasteStore, TASTE_DEFAULTS, extractTasteMentions } from '../src/taste/taste-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const LIMIT = Number((argv.find((a) => a.startsWith('--limit=')) || '').split('=')[1]) || 200;

const TASTE_FILE = path.join(ROOT, 'state', 'taste.json');
const journalFile = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'shared-journal.jsonl');
const diaryDir = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'diary');

/** 收集她自己的话，按时间升序（先说的先入账，后面的重复确认会把强度推高）。 */
function collectSelfLines() {
  const out = [];
  if (fs.existsSync(journalFile)) {
    const lines = fs.readFileSync(journalFile, 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        if (!row || row.who !== 'self') continue;
        const text = String(row.text || '').trim();
        if (text) out.push({ ts: Number(row.ts) || 0, text, src: 'journal' });
      } catch { /* 单行坏掉不影响整份 */ }
    }
  }
  if (fs.existsSync(diaryDir)) {
    for (const f of fs.readdirSync(diaryDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort()) {
      try {
        const text = fs.readFileSync(path.join(diaryDir, f), 'utf8');
        const ts = Date.parse(f.slice(0, 10));
        out.push({ ts: Number.isFinite(ts) ? ts : 0, text, src: 'diary' });
      } catch { /* 单篇坏掉不影响 */ }
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}

const lines = collectSelfLines();
if (!lines.length) {
  console.log('没找到她的历史发言（shared-journal.jsonl / diary 都不存在或为空）——没什么可回填的。');
  process.exit(0);
}

// 先只在内存里统计：同一条口味被提到几次，比单次出现的可信。
const store = createTasteStore(TASTE_FILE, { log: (m) => console.log(m) });
const seen = new Map();
let scanned = 0;
for (const { ts, text, src } of lines) {
  scanned += 1;
  let found = [];
  try { found = extractTasteMentions(text, { maxPerText: 3 }); } catch { found = []; }
  for (const m of found) {
    const prev = seen.get(m.thing);
    if (prev) {
      prev.hits += 1;
      prev.strength = Math.abs(m.sentiment) > Math.abs(prev.strength) ? m.sentiment : prev.strength;
      if (!prev.why && m.why) prev.why = m.why;
    } else {
      seen.set(m.thing, { thing: m.thing, sentiment: m.sentiment, strength: m.sentiment, why: m.why || '', hits: 1, firstTs: ts, src, category: m.category });
    }
  }
}

const rows = [...seen.values()].sort((a, b) => (b.hits * Math.abs(b.strength)) - (a.hits * Math.abs(a.strength))).slice(0, LIMIT);
console.log(`回填候选：扫了她 ${scanned} 段话（${lines.length ? new Date(lines[0].ts || 0).toISOString().slice(0, 10) : '-'} 起），去重后 ${seen.size} 个对象，取前 ${rows.length} 条。\n`);
for (const r of rows.slice(0, 40)) {
  const sign = r.sentiment > 0 ? '+' : '';
  console.log(`  ${r.thing.padEnd(10, '　')} ${sign}${r.sentiment.toFixed(2)}  提到 ${r.hits} 次  ${r.src}${r.why ? `  「${String(r.why).slice(0, 30)}」` : ''}`);
}
if (rows.length > 40) console.log(`  …还有 ${rows.length - 40} 条`);

if (!APPLY) {
  console.log('\n（dry-run：没有写盘。确认无误后加 --apply 落进 state/taste.json）');
  process.exit(0);
}

const before = Object.keys(store.snapshot().things || {}).length;
let written = 0;
for (const r of rows) {
  // 一次入账就把"说过几次"带上（record 的 seedHits 参数）：不重复 record，
  // 否则每次都会按 0.45 向新证据靠拢，一条随口的话会被推成"至爱"。
  const rec = store.record({
    thing: r.thing, sentiment: r.strength, why: r.why, key: `backfill:${r.src}`,
    now: Date.now(), source: 'auto', category: r.category || 'taste', hits: r.hits
  }, TASTE_DEFAULTS);
  if (rec) written += 1;
}
const after = Object.keys(store.snapshot().things || {}).length;
console.log(`\n已回填 ${written} 条：账本 ${before} → ${after} 条。`);
console.log('提示：桥接进程如果正在跑，它下一轮读盘会拿到新条目（2026-12-14 起账本按 mtime 失效重读）。');