#!/usr/bin/env node
// P1 一次性迁移：src/autonomous-*.js 整体迁入 src/autonomous/。
// 默认 dry-run 只报告；--apply 才落盘。可回滚：manifest 记旧→新。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const FAMILY_RE = /^autonomous-[\w-]+\.js$/;
const APPLY = process.argv.includes('--apply');

const family = fs.readdirSync(SRC).filter((n) => FAMILY_RE.test(n));
const targetDir = path.join(SRC, 'autonomous');

const report = { moves: [], srcExternal: [], scripts: [], internalUp: [], unmapped: [] };

// 1. 收集外部引用
const srcFiles = fs.readdirSync(SRC).filter((n) => n.endsWith('.js'));
const scriptFiles = [];
for (const ext of ['.mjs', '.cjs', '.js']) {
  for (const n of fs.readdirSync(path.join(ROOT, 'scripts'))) {
    if (n.endsWith(ext)) scriptFiles.push(path.join(ROOT, 'scripts', n));
  }
}

// A. src 非族文件：./autonomous-X.js → ./autonomous/autonomous-X.js
const reSrcImport = /(['"])\.\/(autonomous-[\w-]+\.js)\1/g;
for (const f of srcFiles) {
  if (FAMILY_RE.test(f)) continue;
  const p = path.join(SRC, f);
  const text = fs.readFileSync(p, 'utf8');
  const hits = text.match(reSrcImport);
  if (hits) report.srcExternal.push({ file: f, hits });
}

// B/C. scripts：../src/autonomous/autonomous-X.js 或 src/autonomous-X.js
const reScript = /(\.\.\/src\/|['"]src\/)(autonomous-[\w-]+\.js)/g;
for (const p of scriptFiles) {
  const text = fs.readFileSync(p, 'utf8');
  const hits = text.match(reScript);
  if (hits) report.scripts.push({ file: path.basename(p), hits });
}

// D. 族内对外依赖：./Y.ext（Y 非 autonomous-）→ ../Y.ext（仅迁移后才需要改）
const reUp = /(['"])\.\/([\w-]+)\.(js|mjs|cjs)\1/g;
for (const f of family) {
  const p = path.join(SRC, f);
  const text = fs.readFileSync(p, 'utf8');
  let m;
  const ups = [];
  while ((m = reUp.exec(text))) {
    if (!m[2].startsWith('autonomous-')) ups.push(`./${m[2]}.${m[3]}`);
  }
  if (ups.length) report.internalUp.push({ file: f, ups: [...new Set(ups)] });
}

console.log(`[p1] 族文件 ${family.length} 个`);
console.log(`[p1] src 外部消费者改写: ${report.srcExternal.length} 文件`);
console.log(`[p1] scripts 引用改写: ${report.scripts.length} 文件`);
console.log(`[p1] 族内对外依赖上跳: ${report.internalUp.length} 文件`);
if (APPLY) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const f of family) {
    fs.renameSync(path.join(SRC, f), path.join(targetDir, f));
    report.moves.push(f);
  }
  // D. 族内上跳
  for (const f of family) {
    const p = path.join(targetDir, f);
    let text = fs.readFileSync(p, 'utf8');
    text = text.replace(reUp, (q, q1, mod, ext) =>
      mod.startsWith('autonomous-') ? q : `${q1}../${mod}.${ext}${q1}`);
    fs.writeFileSync(p, text);
  }
  // A. src 外部
  for (const f of srcFiles) {
    if (FAMILY_RE.test(f)) continue;
    const p = path.join(SRC, f);
    let text = fs.readFileSync(p, 'utf8');
    const next = text.replace(reSrcImport, `$1./autonomous/$2$1`);
    if (next !== text) fs.writeFileSync(p, next);
  }
  // B/C. scripts
  for (const p of scriptFiles) {
    let text = fs.readFileSync(p, 'utf8');
    const next = text.replace(reScript, `$1autonomous/$2`);
    if (next !== text) fs.writeFileSync(p, next);
  }
  fs.writeFileSync(path.join(ROOT, 'archive', 'backup-20261219', 'p1-autonomous-manifest.json'),
    JSON.stringify(report, null, 2));
  console.log('[p1] 已落盘，manifest: archive/backup-20261219/p1-autonomous-manifest.json');
} else {
  console.log('[p1] dry-run，加 --apply 落盘');
  console.log('  src 外部样例:', report.srcExternal.slice(0, 3));
  console.log('  scripts 样例:', report.scripts.slice(0, 3));
  console.log('  族内上跳样例:', report.internalUp.slice(0, 3));
}
