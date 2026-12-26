#!/usr/bin/env node
/**
 * 「自我连续生长」数据质量报告 —— 把判据从"靠人读 self.md"改成可核验的输出。
 *
 * 判据（docs/人味差距-World对照-20261210.md）：
 *   1. self.md 六个活区非空段数 ≥3
 *   2. changelog 里「真自发改写」≥3 条
 *
 * 注意「真自发改写」的口径：排除 drift（说话风格检测，机器算的）、
 * 排除 source=interest（兴趣池自动灌的模板条目）、排除 landing-self-check 自检。
 * 不排的话 drift 噪音会把判据假满足 —— 实测 43 条 drift 全是重复记账。
 *
 * 用法：node scripts/self-growth-report.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const SELF_MD = path.join(STATE, 'self', 'self.md');
const CHANGELOG = path.join(STATE, 'self', 'changelog.jsonl');
const SEEDS = path.join(STATE, 'interest-seeds.json');
const AS_JSON = process.argv.includes('--json');

const SECTIONS = ['一、性子', '二、喜欢和不喜欢', '三、说话方式', '四、生活方式', '五、和老大', '六、我怎么看自己'];
const DAY = 24 * 60 * 60 * 1000;

function readSections() {
  let text = '';
  try { text = fs.readFileSync(SELF_MD, 'utf8'); } catch { return []; }
  const lines = text.split('\n');
  const out = SECTIONS.map((name) => ({ name, items: 0 }));
  let cur = null;
  for (const line of lines) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      const idx = SECTIONS.findIndex((s) => h[1].startsWith(s.replace(/^[一二三四五六]、/, '')) || h[1] === s);
      cur = idx >= 0 ? out[idx] : null;
      continue;
    }
    if (cur && /^[-*]\s+/.test(line.trim()) && line.trim().length > 2) cur.items++;
  }
  return out;
}

function readChangelogRows() {
  try {
    return fs.readFileSync(CHANGELOG, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

function readSeeds() {
  try {
    const j = JSON.parse(fs.readFileSync(SEEDS, 'utf8'));
    return { n: (j.seeds || []).length, derivedAt: Number(j._derivedAt || 0) };
  } catch { return { n: 0, derivedAt: 0 }; }
}

const sections = readSections();
const nonEmpty = sections.filter((s) => s.items > 0);
const rows = readChangelogRows();

const byKind = {};
for (const r of rows) byKind[r.kind || '?'] = (byKind[r.kind || '?'] || 0) + 1;

const machineInterest = rows.filter((r) => r.source === 'interest').length;
const selfCheck = rows.filter((r) => String(r.reason || '').startsWith('landing-self-check')).length;
const realEdits = rows.filter((r) => r.kind === 'edit'
  && r.source !== 'interest'
  && !String(r.reason || '').startsWith('landing-self-check'));
const driftRows = rows.filter((r) => r.kind === 'drift');
// drift 里 deltas 完全重复的最长连击（噪音强度）
let dupRun = 0;
let maxDupRun = 0;
let prevKey = '';
for (const r of driftRows) {
  const key = JSON.stringify(r.deltas || {});
  if (key === prevKey) { dupRun++; } else { dupRun = 1; prevKey = key; }
  if (dupRun > maxDupRun) maxDupRun = dupRun;
}

const seeds = readSeeds();
const seedAgeDays = seeds.derivedAt ? Math.floor((Date.now() - seeds.derivedAt) / DAY) : null;

const pass = nonEmpty.length >= 3 && realEdits.length >= 3;
const result = {
  at: new Date().toISOString(),
  selfMd: { sections: sections.map((s) => ({ name: s.name, items: s.items })), nonEmpty: nonEmpty.length },
  changelog: { rows: rows.length, byKind, driftRows: driftRows.length, maxDupRun: maxDupRun || (driftRows.length ? 1 : 0), machineInterest, selfCheck, realEdits: realEdits.length },
  interestSeeds: { n: seeds.n, ageDays: seedAgeDays },
  verdict: pass ? 'READY' : 'NOT_READY'
};

if (AS_JSON) {
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const bar = '─'.repeat(46);
console.log(`小吉自我生长报告 ${result.at.slice(0, 16).replace('T', ' ')}`);
console.log(bar);
console.log(`活区：${nonEmpty.length}/6 段非空（共 ${sections.reduce((a, s) => a + s.items, 0)} 条）`);
for (const s of sections) console.log(`  ${s.items > 0 ? '●' : '○'} ${s.name}  ${s.items} 条`);
console.log(bar);
console.log(`changelog：${rows.length} 行 → ${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(' | ')}`);
console.log(`  drift 噪音：${driftRows.length} 条，最长重复连击 ${result.changelog.maxDupRun} 条`);
console.log(`  机器灌的兴趣条目：${machineInterest} ｜自检：${selfCheck}`);
console.log(`  真自发改写：${realEdits.length} 条`);
console.log(bar);
console.log(`兴趣池：${seeds.n} 个种子，派生距今 ${seedAgeDays === null ? '未知' : seedAgeDays + ' 天'}${seedAgeDays !== null && seedAgeDays > 7 ? '  ⚠️ 该重算了' : ''}`);
console.log(bar);
console.log(`判据：非空段≥3 → ${nonEmpty.length >= 3 ? '✓' : `✗(${nonEmpty.length})`} ｜真自发改写≥3 → ${realEdits.length >= 3 ? '✓' : `✗(${realEdits.length})`}`);
console.log(`结论：${result.verdict}`);
