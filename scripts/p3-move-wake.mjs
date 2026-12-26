#!/usr/bin/env node
// P1 一次性迁移：src/wake-*.js（6 个纯函数）迁入 src/wake/。
// 默认 dry-run 只报告；--apply 落盘。manifest 记旧→新。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIR = 'wake';
const FAMILY_RE = /^wake-[\w-]+\.js$/;
const APPLY = process.argv.includes('--apply');

const all = fs.readdirSync(SRC);
const family = all.filter((n) => FAMILY_RE.test(n));
const targetDir = path.join(SRC, DIR);

const report = { moves: [], srcExternal: [], scripts: [], splitArg: [], url: [], internalUp: [], srcConstants: [], bareArray: [] };

const srcFiles = all.filter((n) => /\.(js|mjs|cjs)$/.test(n));
const scriptFiles = [];
const SELF = path.basename(fileURLToPath(import.meta.url));
for (const ext of ['.mjs', '.cjs', '.js']) {
  for (const n of fs.readdirSync(path.join(ROOT, 'scripts'))) {
    if (n.endsWith(ext) && n !== SELF) scriptFiles.push(path.join(ROOT, 'scripts', n));
  }
}

// A. src 非族文件：./wake-x.js → ./wake/wake-x.js
const reSrcImport = /(['"])\.\/(wake-[\w-]+\.js)\1/g;
for (const f of srcFiles) {
  if (family.includes(f)) continue;
  const text = fs.readFileSync(path.join(SRC, f), 'utf8');
  const hits = text.match(reSrcImport);
  if (hits) report.srcExternal.push({ file: f, hits });
}

// B/C. scripts 连续串：../src/wake-x.js 或 'src/wake-x.js'
const reScript = /(\.\.\/src\/|['"]src\/)(wake-[\w-]+\.js)/g;
// D-split. scripts split-arg：'src', 'wake-x.js' 或 SRC, 'wake-x.js'
const reSplitRoot = /'src', '(wake-[\w-]+\.js)'/g;
const reSplitSrc = /SRC, '(wake-[\w-]+\.js)'/g;
// URL 形态：new URL('../src/wake-x.js', import.meta.url)
const reUrl = /new URL\(['""]\.\.\/src\/(wake-[\w-]+\.js)['"]/g;
// 裸数组元素：path.join(ROOT, 'src', f) 的数组项 'wake-x.js'
const reBareArray = /(['"])(wake-[\w-]+\.js)\1/g;
for (const p of scriptFiles) {
  const text = fs.readFileSync(p, 'utf8');
  const hits = text.match(reScript);
  if (hits) report.scripts.push({ file: path.basename(p), hits });
  const sp = [...(text.match(reSplitRoot) || []), ...(text.match(reSplitSrc) || [])];
  if (sp.length) report.splitArg.push({ file: path.basename(p), hits: sp });
  const ur = text.match(reUrl);
  if (ur) report.url.push({ file: path.basename(p), hits: ur });
  // 裸项只在含 path.join(...'src'...) 的数组上下文里改，避免误改注释/日志串
  if (/path\.join\([^)]*'src'/.test(text)) {
    const bare = [...text.matchAll(reBareArray)].map((m) => m[2]);
    if (bare.length) report.bareArray.push({ file: path.basename(p), bare: [...new Set(bare)] });
  }
}

// E. src 源码路径常量表（非 import 行里的 src/wake-x.js）
for (const f of srcFiles) {
  if (family.includes(f)) continue;
  const text = fs.readFileSync(path.join(SRC, f), 'utf8');
  for (const line of text.split('\n')) {
    if (/^\s*\/\//.test(line)) continue;
    const m = line.match(/src\/(wake-[\w-]+\.js)/);
    if (m) report.srcConstants.push({ file: f, line: line.trim().slice(0, 100) });
  }
}

// D. 族内对外依赖上跳
const reUp = /(['"])\.\/([\w-]+)\.(js|mjs|cjs)\1/g;
for (const f of family) {
  const text = fs.readFileSync(path.join(SRC, f), 'utf8');
  let m;
  const ups = [];
  while ((m = reUp.exec(text))) {
    if (!/^wake-/.test(m[2])) ups.push(`./${m[2]}.${m[3]}`);
  }
  if (ups.length) report.internalUp.push({ file: f, ups: [...new Set(ups)] });
}

console.log(`[p3] 族文件 ${family.length} 个: ${family.join(', ')}`);
console.log(`[p3] src 外部消费者: ${report.srcExternal.length} 文件`);
console.log(`[p3] scripts 连续串: ${report.scripts.length} 文件`);
console.log(`[p3] scripts 裸数组: ${report.bareArray.length} 文件`);
console.log(`[p3] split-arg: ${report.splitArg.length} 文件`);
console.log(`[p3] URL 形态: ${report.url.length} 文件`);
console.log(`[p3] src 路径常量: ${report.srcConstants.length} 处`);
console.log(`[p3] 族内上跳: ${report.internalUp.length} 文件`);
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
      /^wake-/.test(mod) ? q : `${q1}../${mod}.${ext}${q1}`);
    fs.writeFileSync(p, text);
  }
  const reSrcConst = /src\/(wake-[\w-]+\.js)/g;
  for (const f of srcFiles) {
    if (family.includes(f)) continue;
    const p = path.join(SRC, f);
    let text = fs.readFileSync(p, 'utf8');
    const next = text
      .replace(reSrcImport, `$1./${DIR}/$2$1`)
      .replace(reSrcConst, `src/${DIR}/$1`);
    if (next !== text) fs.writeFileSync(p, next);
  }
  for (const p of scriptFiles) {
    let text = fs.readFileSync(p, 'utf8');
    const hasJoinContext = /path\.join\([^)]*'src'/.test(text);
    let next = text
      .replace(reScript, `$1${DIR}/$2`)
      .replace(reSplitRoot, `'src', '${DIR}/$1'`)
      .replace(reSplitSrc, `SRC, '${DIR}/$1'`)
      .replace(reUrl, `new URL('../src/${DIR}/$1'`);
    if (hasJoinContext) next = next.replace(reBareArray, `$1${DIR}/$2$1`);
    if (next !== text) fs.writeFileSync(p, next);
  }
  fs.writeFileSync(path.join(ROOT, 'archive', 'backup-20261219', 'p3-wake-manifest.json'),
    JSON.stringify(report, null, 2));
  console.log('[p3] 已落盘，manifest: archive/backup-20261219/p3-wake-manifest.json');
} else {
  console.log('[p3] dry-run，加 --apply 落盘');
  console.log('  外部样例:', report.srcExternal.slice(0, 3));
  console.log('  裸数组样例:', report.bareArray.slice(0, 5));
  console.log('  splitArg 样例:', report.splitArg.slice(0, 5));
  console.log('  常量样例:', report.srcConstants.slice(0, 5));
  console.log('  上跳样例:', report.internalUp.slice(0, 5));
}
