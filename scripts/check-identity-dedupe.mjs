#!/usr/bin/env node
// 主体人格重复段体检 —— identity.md 每轮整份注入（persona-prefix），同一句话被拼进多个场所段落就是纯浪费。
//
// 症状（2026-12-28 实测）：subject/identity.md 8,814 字里 5 组段落在多处逐字重复
//   「这是我自己的屋子…」x6、「文件链接一律用正斜杠…」x6、「写日记是记"今天怎么过的"…」x4 等，
//   合计 1,760 字 ≈ 959 token/轮，家会话、QQ 会话每轮都要为这些重复付一遍。
// 判据：>60 字的段落若与前面某段完全相同，就算重复；出现即 exit 1，列出是哪几句、多花多少字。
//
// 用法：
//   node scripts/check-identity-dedupe.mjs          # 体检（默认；干净 exit 0，有重复 exit 1）
//   node scripts/check-identity-dedupe.mjs --fix    # 去掉重复（保留第一次出现），写前整份备份
// 环境变量 IDENTITY_FILE 可改目标文件（回归测试用）；文件不存在时跳过（exit 0）。

import fs from 'node:fs';
// 原子写：人格文件是每轮注入的活文件，半截写入会让下一轮读到残缺人格。
import { writeFileAtomic } from '../src/atomic-write.js';

const FILE = process.env.IDENTITY_FILE || 'D:/agent-data/.dsh/subject/identity.md';
const MIN = 60;
const fix = process.argv.includes('--fix');

if (!fs.existsSync(FILE)) {
  console.log(`跳过：主体人格文件不在本机（${FILE}）`);
  process.exit(0);
}

const raw = fs.readFileSync(FILE, 'utf8');
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
const text = raw.replace(/\r\n/g, '\n');
const paras = text.split(/\n{2,}/);
const seen = new Map();
const kept = [];
const dups = [];
// 内核标记（identity/capability/fact-core）所在段落永不参与去重：删掉它等于把内核从人格里抹掉，
// 面板 --check 会立刻报三处副本不一致。宁可少省一句，也不动标记段。
const CORE_MARK = /<!--\s*(?:identity|capability|fact)-core:/;
for (const p of paras) {
  const key = p.trim();
  if (key.length >= MIN && CORE_MARK.test(key)) { kept.push(p); continue; }
  if (key.length >= MIN && seen.has(key)) {
    dups.push(key);
    if (fix) continue;
  } else if (key.length >= MIN) {
    seen.set(key, true);
  }
  kept.push(p);
}

if (!dups.length) {
  console.log(`✓ 主体人格无重复段（${text.length} 字，${paras.length} 段）`);
  process.exit(0);
}

const waste = dups.reduce((n, d) => n + d.length, 0);
const groups = new Map();
for (const d of dups) groups.set(d, (groups.get(d) || 0) + 1);
console.log(`主体人格里有重复段：${groups.size} 句被重复 ${dups.length} 次，多花 ${waste} 字 ≈ ${Math.round(waste / 1.8)} token/轮`);
for (const [d, n] of [...groups.entries()].sort((a, b) => b[0].length * b[1] - a[0].length * a[1])) {
  console.log(`  x${n + 1} ${d.length}字 ｜ ${d.slice(0, 46).replace(/\n/g, ' ')}…`);
}

if (!fix) {
  console.log('要去掉重复：node scripts/check-identity-dedupe.mjs --fix（写前备份到 identity.md.bak-*）');
  process.exit(1);
}

const next = kept.join('\n\n');
const marks = ['<!-- identity-core:self:begin -->', '<!-- capability-core:self:begin -->', '<!-- fact-core:self:begin -->'];
// 只校验「原来有的标记，改完还得在」——不等于三块都必须有（回归夹具可能只有一块）。
const missing = marks.filter((m) => text.includes(m) && !next.includes(m));
if (missing.length) {
  console.log(`拒绝写入：内核标记会丢 ${missing.join(',')}`);
  process.exit(1);
}
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const bak = `${FILE}.bak-dedupe-${stamp}`;
if (!fs.existsSync(bak)) fs.copyFileSync(FILE, bak);
await writeFileAtomic(FILE, next.replace(/\n/g, eol), { mode: 0o644 });
console.log(`已去重：${text.length} → ${next.length} 字（省 ${text.length - next.length} 字 ≈ ${Math.round((text.length - next.length) / 1.8)} token/轮），备份 ${bak}`);
