#!/usr/bin/env node
// ADR 索引：把 docs/adr/ 下的决策生成一张表，`verify` 的 docs 步会比对它是否最新。
//
// 为什么需要：`ls docs/adr` 能看到编号，但看不出"哪些决策还有效、哪些被取代了"。
// 决策库真正会烂的地方不是写得少，是**没人回头看一眼**——半年前的决策被悄悄推翻，
// 新来的人照着旧 ADR 写，谁都不知道。索引把"状态"摆到台面上，过期就有了痕迹。
//
// 用法：
//   node scripts/adr-index.mjs          # 打印会写入的内容（dry）
//   node scripts/adr-index.mjs --write   # 写 docs/adr/README.md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADR_DIR = path.join(ROOT, 'docs', 'adr');
const OUT = path.join(ADR_DIR, 'README.md');

export function listAdrs(dir = ADR_DIR) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}-.*\.md$/.test(f))
    .sort()
    .map((f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      const title = (text.match(/^#\s*(.+)$/m) || [, f])[1].trim();
      const status = (text.match(/^-\s*状态：(.+)$/m) || [, '未标状态'])[1].trim();
      const related = (text.match(/^-\s*关联：(.+)$/m) || [, ''])[1].trim();
      return { file: f, num: f.slice(0, 4), title: title.replace(/^#\s*/, ''), status, related };
    });
}

export function renderIndex(adrs = listAdrs()) {
  const lines = [
    '# 决策索引（ADR）',
    '',
    '> 本文件由 `node scripts/adr-index.mjs --write` 生成，不要手改——`npm run verify` 会比对它和磁盘是否一致。',
    '> 加新决策：复制 `TEMPLATE.md` 为 `NNNN-短标题.md`，跑一次 `--write`。',
    '',
    '| 编号 | 决策 | 状态 | 落在哪 |',
    '| --- | --- | --- | --- |',
  ];
  for (const a of adrs) {
    const rel = a.related.replace(/\|/g, '\\|');
    lines.push(`| [${a.num}](${a.file}) | ${a.title.replace(/\|/g, '\\|')} | ${a.status.replace(/\|/g, '\\|')} | ${rel} |`);
  }
  lines.push('');
  return lines.join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const next = renderIndex();
  if (process.argv.includes('--write')) {
    fs.writeFileSync(OUT, next);
    console.log(`[adr-index] 已写入 docs/adr/README.md（${listAdrs().length} 篇）`);
  } else {
    console.log(next);
  }
}