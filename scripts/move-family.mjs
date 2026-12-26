#!/usr/bin/env node
/**
 * 通用「平铺模块按族迁子目录」一次性迁移工具。
 * 取代 p1-p5 逐族复制的 codemod；所有路径形态来自前几族实测踩出的漏网类型。
 *
 * 用法：
 *   node scripts/move-family.mjs --prefix=plan --dir=plan            # dry-run
 *   node scripts/move-family.mjs --prefix=plan --dir=plan --apply  # 落盘
 *   node scripts/move-family.mjs --files=a.js,b.js --dir=xxx --apply
 *
 * 覆盖形态：
 *   src 根目录消费者：  './x.js'          -> './dir/x.js'
 *   src 子目录消费者：  '../x.js'         -> '../dir/x.js'
 *   scripts 连续串：    '../src/x.js' / 'src/x.js'
 *   split-arg：         'src','x.js' / SRC,'x.js'
 *   new URL：           new URL('../src/x.js', import.meta.url)
 *   裸数组：            path.join(src, 'x.js') 上下文里的 'x.js'
 *   源码常量表：        字符串 src/x.js（注释除外由调用方人工核）
 *   族内对外依赖上跳：  './other.js' -> '../other.js'
 *
 * dry-run 只报告；--apply 落盘并写 manifest 到 archive/backup-<date>/。
 * 已知需人工复核：测试里对接入点源码的正则断言串（codemod 只改真实 import，不改正则）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSrcFiles } from './lib/src-files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const ARCHIVE = path.join(ROOT, 'archive', 'backup-20261219');

const argv = process.argv.slice(2);
const opt = {};
for (const a of argv) {
  const m = a.match(/^--([\w-]+)=(.*)$/);
  if (m) opt[m[1]] = m[2];
}
const APPLY = argv.includes('--apply');
const PREFIX = opt.prefix || '';
const DIR = opt.dir;
if (!DIR) { console.error('缺 --dir=目标子目录名'); process.exit(2); }

// 1. 族文件清单：--files 优先，否则按前缀 <prefix>-*.js
const allRoot = fs.readdirSync(SRC).filter((n) => /\.(js|mjs|cjs)$/.test(n));
const family = opt.files
  ? opt.files.split(',').map((s) => s.trim()).filter(Boolean)
  : allRoot.filter((n) => n.startsWith(`${PREFIX}-`));
const targetDir = path.join(SRC, DIR);

const report = {
  prefix: PREFIX, dir: DIR, apply: APPLY,
  familyFiles: family,
  srcConsumers: [], scriptConsumers: [], splitArg: [], url: [],
  bareArray: [], srcConstants: [], internalUp: [],
  manualReview: [], // 测试正则/其他形态需人工核
};

const srcFiles = listSrcFiles(SRC);
const SELF = path.basename(fileURLToPath(import.meta.url));
const scriptDir = path.join(ROOT, 'scripts');
const scriptFiles = fs.readdirSync(scriptDir)
  .filter((n) => /\.(mjs|cjs|js)$/.test(n) && n !== SELF)
  .map((n) => path.join(scriptDir, n));

const famSet = new Set(family);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const famAlt = family.map(esc).join('|');

// 2. src 消费者：根目录 ./x.js；子目录 ../x.js
const reSrcRoot = new RegExp(`(['"])\\./(${famAlt})\\1`, 'g');
const reSrcSub = new RegExp(`(['"])\\.\\./(${famAlt})\\1`, 'g');
for (const p of srcFiles) {
  const rel = path.relative(SRC, p).replace(/\\/g, '/');
  if (famSet.has(path.basename(p))) continue;
  const text = fs.readFileSync(p, 'utf8');
  const hits = [...(text.match(reSrcRoot) || []), ...(text.match(reSrcSub) || [])];
  if (hits.length) report.srcConsumers.push({ file: rel, hits: [...new Set(hits)] });
}

// 3. scripts 各形态
const reScript = new RegExp(`(\\.\\./src/|['"]src/)(${famAlt})`, 'g');
const reSplitRoot = new RegExp(`'src', '(${famAlt})'`, 'g');
const reSplitSrc = new RegExp(`SRC, '(${famAlt})'`, 'g');
const reUrl = new RegExp(`new URL\\(['"]\\.\\./src/(${famAlt})['"]`, 'g');
const reBare = new RegExp(`(['"])(${famAlt})\\1`, 'g');
const reConst = new RegExp(`src/(${famAlt})`);
for (const p of scriptFiles) {
  const text = fs.readFileSync(p, 'utf8');
  const hits = text.match(reScript);
  if (hits) report.scriptConsumers.push({ file: path.basename(p), hits });
  const sp = [...(text.match(reSplitRoot) || []), ...(text.match(reSplitSrc) || [])];
  if (sp.length) report.splitArg.push({ file: path.basename(p), hits: sp });
  const ur = text.match(reUrl);
  if (ur) report.url.push({ file: path.basename(p), hits: ur });
  if (/path\.join\([^)]*'src'|join\([^)]*src\b/.test(text)) {
    const bare = [...text.matchAll(reBare)].map((m) => m[2]);
    if (bare.length) report.bareArray.push({ file: path.basename(p), bare: [...new Set(bare)] });
  }
  // 测试源码里残留旧路径串（正则断言等），列出来人工核。
  // 注意 .json/.jsonl 状态文件名会以 .js 为前缀误命中，必须用带引号边界的正则排除。
  const rel = path.relative(ROOT, p).replace(/\\/g, '/');
  if (/test-|audit-|harness/.test(path.basename(p))) {
    for (const f of family) {
      const reLit = new RegExp(`${esc(f)}(?=['"\`])`);
      reScript.lastIndex = 0;
      const hit = reLit.test(text) && !reScript.test(text) && !text.includes(`../src/${f}`);
      if (hit) report.manualReview.push({ file: rel, oldName: f });
    }
  }
}

// 4. src 源码常量表（排除族内文件自身）
for (const p of srcFiles) {
  if (famSet.has(path.basename(p))) continue;
  const text = fs.readFileSync(p, 'utf8');
  for (const line of text.split('\n')) {
    if (/^\s*\/\//.test(line)) continue;
    const m = line.match(reConst);
    if (m) report.srcConstants.push({ file: path.relative(SRC, p).replace(/\\/g, '/'), line: line.trim().slice(0, 100) });
  }
}

// 5. 族内对外依赖上跳：扁平 './other.js' 与嵌套 './subdir/other.js' 两类
const reUp = /(['"])\.\/([\w-]+)\.(js|mjs|cjs)\1/g;
const reUpNested = /(['"])\.\/([\w-]+\/[\w-]+\.(js|mjs|cjs))\1/g;
for (const f of family) {
  const p = path.join(SRC, f);
  if (!fs.existsSync(p)) continue;
  const text = fs.readFileSync(p, 'utf8');
  let m; const ups = [];
  while ((m = reUp.exec(text))) {
    if (!family.includes(`${m[2]}.${m[3]}`)) ups.push(`./${m[2]}.${m[3]}`);
  }
  for (const mm of text.matchAll(reUpNested)) ups.push(`./${mm[2]}`);
  if (ups.length) report.internalUp.push({ file: f, ups: [...new Set(ups)] });
}

console.log(`[move-family] 族文件 ${family.length}: ${family.join(', ')}`);
console.log(`[move-family] src 外部消费者 ${report.srcConsumers.length}，scripts 消费者 ${report.scriptConsumers.length}`);
console.log(`[move-family] split-arg ${report.splitArg.length}，URL ${report.url.length}，裸数组 ${report.bareArray.length}`);
console.log(`[move-family] src 常量 ${report.srcConstants.length}，上跳 ${report.internalUp.length}，人工复核 ${report.manualReview.length}`);

if (!APPLY) {
  console.log('[dry-run] 加 --apply 落盘');
  console.log('  src:', report.srcConsumers.slice(0, 5));
  console.log('  script:', report.scriptConsumers.slice(0, 5));
  console.log('  bareArray:', report.bareArray.slice(0, 5));
  console.log('  splitArg:', report.splitArg.slice(0, 5));
  console.log('  constants:', report.srcConstants.slice(0, 5));
  console.log('  internalUp:', report.internalUp.slice(0, 5));
  console.log('  manualReview:', report.manualReview.slice(0, 10));
  process.exit(0);
}

// ---- apply ----
fs.mkdirSync(targetDir, { recursive: true });
for (const f of family) {
  fs.renameSync(path.join(SRC, f), path.join(targetDir, f));
}
// 族内上跳（扁平 + 嵌套子目录）
for (const f of family) {
  const p = path.join(targetDir, f);
  let text = fs.readFileSync(p, 'utf8');
  text = text.replace(reUp, (q, q1, mod, ext) =>
    family.includes(`${mod}.${ext}`) ? q : `${q1}../${mod}.${ext}${q1}`);
  text = text.replace(reUpNested, `$1../$2$1`);
  fs.writeFileSync(p, text);
}
// src 消费者改写
const reSrcConst = new RegExp(`src/(${famAlt})`, 'g');
for (const p of srcFiles) {
  if (famSet.has(path.basename(p))) continue;
  let text = fs.readFileSync(p, 'utf8');
  const next = text
    .replace(reSrcRoot, `$1./${DIR}/$2$1`)
    .replace(reSrcSub, `$1../${DIR}/$2$1`)
    .replace(reSrcConst, `src/${DIR}/$1`);
  if (next !== text) fs.writeFileSync(p, next);
}
// scripts 改写
for (const p of scriptFiles) {
  let text = fs.readFileSync(p, 'utf8');
  const hasJoinContext = /path\.join\([^)]*'src'|join\([^)]*src\b/.test(text);
  let next = text
    .replace(reScript, `$1${DIR}/$2`)
    .replace(reSplitRoot, `'src', '${DIR}/$1'`)
    .replace(reSplitSrc, `SRC, '${DIR}/$1'`)
    .replace(reUrl, `new URL('../src/${DIR}/$1'`);
  if (hasJoinContext) next = next.replace(reBare, `$1${DIR}/$2$1`);
  if (next !== text) fs.writeFileSync(p, next);
}

fs.mkdirSync(ARCHIVE, { recursive: true });
const stamp = path.join(ARCHIVE, `${DIR}-family-manifest.json`);
fs.writeFileSync(stamp, JSON.stringify(report, null, 2));
console.log(`[apply] 完成，manifest: ${path.relative(ROOT, stamp)}`);
