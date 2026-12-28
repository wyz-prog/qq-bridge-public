#!/usr/bin/env node
// P1 一次性迁移：src/tier-*.js（4 个）迁入 src/tier/。
// 默认 dry-run 只报告；--apply 落盘。manifest 记旧→新。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIR = 'tier';
const FAMILY_RE = /^tier-[\w-]+\.js$/;
const APPLY = process.argv.includes('--apply');

const all = fs.readdirSync(SRC);
const family = all.filter((n) => FAMILY_RE.test(n));
const targetDir = path.join(SRC, DIR);

const report = { moves: [], srcExternal: [], scripts: [], splitArg: [], url: [], internalUp: [], srcConstants: [], bareArray: [] };

const srcFiles = [];
const walk = (dir) => {
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, n.name);
    if (n.isDirectory()) { if (n.name !== DIR) walk(p); }
    else if (/\.(js|mjs|cjs)$/.test(n.name)) srcFiles.push(p);
  }
};
walk(SRC);

const SELF = path.basename(fileURLToPath(import.meta.url));
const scriptFiles = [];
for (const ext of ['.mjs', '.cjs', '.js']) {
  for (const n of fs.readdirSync(path.join(ROOT, 'scripts'))) {
    if (n.endsWith(ext) && n !== SELF) scriptFiles.push(path.join(ROOT, 'scripts', n));
  }
}

// A. src 消费者：根目录 ./tier-x.js；子目录 ../tier-x.js
const reSrcRoot = /(['"])\.\/(tier-[\w-]+\.js)\1/g;
const reSrcSub = /(['"])\.\.\/(tier-[\w-]+\.js)\1/g;
for (const p of srcFiles) {
  const rel = path.relative(SRC, p).replace(/\\/g, '/');
  if (family.includes(path.basename(p))) continue;
  const text = fs.readFileSync(p, 'utf8');
  const hits = [...(text.match(reSrcRoot) || []), ...(text.match(reSrcSub) || [])];
  if (hits.length) report.srcExternal.push({ file: rel, hits });
}

// B/C. scripts 连续串
const reScript = /(\.\.\/src\/|['"]src\/)(tier-[\w-]+\.js)/g;
const reSplitRoot = /'src', '(tier-[\w-]+\.js)'/g;
const reSplitSrc = /SRC, '(tier-[\w-]+\.js)'/g;
const reUrl = /new URL\(['""]\.\.\/src\/(tier-[\w-]+\.js)['"]/g;
const reBareArray = /(['"])(tier-[\w-]+\.js)\1/g;
for (const p of scriptFiles) {
  const text = fs.readFileSync(p, 'utf8');
  const hits = text.match(reScript);
  if (hits) report.scripts.push({ file: path.basename(p), hits });
  const sp = [...(text.match(reSplitRoot) || []), ...(text.match(reSplitSrc) || [])];
  if (sp.length) report.splitArg.push({ file: path.basename(p), hits: sp });
  const ur = text.match(reUrl);
  if (ur) report.url.push({ file: path.basename(p), hits: ur });
  if (/path\.join\([^)]*'src'|join\([^)]*src\b/.test(text)) {
    const bare = [...text.matchAll(reBareArray)].map((m) => m[2]);
    if (bare.length) report.bareArray.push({ file: path.basename(p), bare: [...new Set(bare)] });
  }
}

// E. src 源码路径常量表
for (const p of srcFiles) {
  if (family.includes(path.basename(p))) continue;
  const text = fs.readFileSync(p, 'utf8');
  for (const line of text.split('\n')) {
    if (/^\s*\/\//.test(line)) continue;
    const m = line.match(/src\/(tier-[\w-]+\.js)/);
    if (m) report.srcConstants.push({ file: path.relative(SRC, p), line: line.trim().slice(0, 100) });
  }
}

// D. 族内对外依赖上跳
const reUp = /(['"])\.\/([\w-]+)\.(js|mjs|cjs)\1/g;
for (const f of family) {
  const text = fs.readFileSync(path.join(SRC, f), 'utf8');
  let m;
  const ups = [];
  while ((m = reUp.exec(text))) {
    if (!/^tier-/.test(m[2])) ups.push(`./${m[2]}.${m[3]}`);
  }
  if (ups.length) report.internalUp.push({ file: f, ups: [...new Set(ups)] });
}

console.log(`[p5] 族文件 ${family.length} 个: ${family.join(', ')}`);
console.log(`[p5] src 外部消费者: ${report.srcExternal.length} 文件`);
console.log(`[p5] scripts 连续串: ${report.scripts.length} 文件`);
console.log(`[p5] scripts 裸数组: ${report.bareArray.length} 文件`);
console.log(`[p5] split-arg: ${report.splitArg.length} 文件`);
console.log(`[p5] URL 形态: ${report.url.length} 文件`);
console.log(`[p5] src 路径常量: ${report.srcConstants.length} 处`);
console.log(`[p5] 族内上跳: ${report.internalUp.length} 文件`);
if (APPLY) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const f of family) {
    fs.renameSync(path.join(SRC, f), path.join(targetDir, f));
    report.moves.push(f);
  }
  for (const f of family) {
    const p = path.join(targetDir, f);
    let text = fs.readFileSync(p, 'utf8');
    text = text.replace(reUp, (q, q1, mod, ext) =>
      /^tier-/.test(mod) ? q : `${q1}../${mod}.${ext}${q1}`);
    fs.writeFileSync(p, text);
  }
  const reSrcConst = /src\/(tier-[\w-]+\.js)/g;
  for (const p of srcFiles) {
    if (family.includes(path.basename(p))) continue;
    let text = fs.readFileSync(p, 'utf8');
    const next = text
      .replace(reSrcRoot, `$1./${DIR}/$2$1`)
      .replace(reSrcSub, `$1../${DIR}/$2$1`)
      .replace(reSrcConst, `src/${DIR}/$1`);
    if (next !== text) fs.writeFileSync(p, next);
  }
  for (const p of scriptFiles) {
    let text = fs.readFileSync(p, 'utf8');
    const hasJoinContext = /path\.join\([^)]*'src'|join\([^)]*src\b/.test(text);
    let next = text
      .replace(reScript, `$1${DIR}/$2`)
      .replace(reSplitRoot, `'src', '${DIR}/$1'`)
      .replace(reSplitSrc, `SRC, '${DIR}/$1'`)
      .replace(reUrl, `new URL('../src/${DIR}/$1'`);
    if (hasJoinContext) next = next.replace(reBareArray, `$1${DIR}/$2$1`);
    if (next !== text) fs.writeFileSync(p, next);
  }
  fs.writeFileSync(path.join(ROOT, 'archive', 'backup-20261219', 'p5-tier-manifest.json'),
    JSON.stringify(report, null, 2));
  console.log('[p5] 已落盘，manifest: archive/backup-20261219/p5-tier-manifest.json');
} else {
  console.log('[p5] dry-run，加 --apply 落盘');
  console.log('  外部样例:', report.srcExternal.slice(0, 3));
  console.log('  裸数组样例:', report.bareArray.slice(0, 5));
  console.log('  splitArg 样例:', report.splitArg.slice(0, 5));
  console.log('  常量样例:', report.srcConstants.slice(0, 5));
  console.log('  上跳样例:', report.internalUp.slice(0, 5));
}
