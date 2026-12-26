#!/usr/bin/env node
// adr-relink.mjs — 把 ADR「关联：」行里的旧路径对齐到现行树（2026-12-21）。
//
// 场景：src 按域搬家后，60 多处 ADR 关联指向空气，决策文档判据每天红一遍。
// ADR 是历史记录，不该为了搬家重写正文；但「关联」是活链接，该跟文件走。
// 判据：同名文件在**同一域**里唯一命中＝搬家，直接改；歧义/零命中列出来交人工，不猜。
//
// 用法：
//   node scripts/adr-relink.mjs            只报告（dry run）
//   node scripts/adr-relink.mjs --write    落盘
//   node scripts/adr-relink.mjs --json     机器可读
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteTextSync } from '../src/atomic-write-sync.js';
import { resolveMovedPath, relinkAdrText } from './lib/adr-relink.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const WRITE = ARGV.includes('--write');
const JSON_OUT = ARGV.includes('--json');

const ADR_DIR = path.join(ROOT, 'docs', 'adr');
const SCAN = ['src', 'scripts', 'docs'];

function listFiles() {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    let ents = [];
    try {
      ents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel + '/' + e.name;
      if (e.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  for (const d of SCAN) walk(d);
  return out;
}

const FILES = listFiles();
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const resolve = (p) => resolveMovedPath(p, exists, FILES);

const adrs = fs.existsSync(ADR_DIR) ? fs.readdirSync(ADR_DIR).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort() : [];
const report = { files: [], changed: 0, unresolved: [] };

for (const f of adrs) {
  const file = path.join(ADR_DIR, f);
  const text = fs.readFileSync(file, 'utf8');
  const r = relinkAdrText(text, resolve);
  if (r.changed.length) {
    report.files.push({ file: `docs/adr/${f}`, changed: r.changed });
    report.changed += r.changed.length;
    // 原子写：批量重写 20+ 篇历史 ADR 时被 Ctrl-C / 磁盘满打断，原地覆盖会把正在写的那篇
    // 截成半截（历史决策文档丢内容）。走仓库既有 atomicWriteTextSync（临时文件 + rename）。
    if (WRITE) atomicWriteTextSync(file, r.text);
  }
  for (const u of r.unresolved) report.unresolved.push({ file: `docs/adr/${f}`, ...u });
}

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}
console.log(`[adr-relink] ${WRITE ? '已写入' : '干跑'}：${report.files.length} 篇 / ${report.changed} 处路径按搬家对齐`);
for (const f of report.files) for (const c of f.changed) console.log(`  ${f.file}  ${c.from} → ${c.to}`);
if (report.unresolved.length) {
  console.log(`[adr-relink] 没法自动对齐 ${report.unresolved.length} 处（歧义或没有同名文件，交人工）：`);
  for (const u of report.unresolved) {
    const why = u.reason === 'ambiguous' ? `有多个同名：${u.candidates.join(' | ')}` : '现行树里找不到同名文件（可能确实删了）';
    console.log(`  ${u.file}  ${u.from} —— ${why}`);
  }
  if (!WRITE) console.log('[adr-relink] 上面的先人工定，再跑 --write');
}
if (!WRITE && report.changed) console.log('[adr-relink] 确认无误后跑 --write 落盘');
