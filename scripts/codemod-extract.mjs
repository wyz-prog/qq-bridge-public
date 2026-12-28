#!/usr/bin/env node
/**
 * codemod-extract.mjs — 把 bridge.js 里的一块代码搬到独立模块（通用版）。
 *
 * 为什么要有通用版：`codemod-20261211-textsplit.mjs` 是给那一次量身写死的。ADR-0007 定下的
 * 路线是"一簇一簇往外搬"，每次复制粘贴改常量既慢又容易漏改（漏一个 START 就搬错块）。
 * 这个版本只吃参数，规则和那次一样硬：
 *
 *   1. 起点/终点必须在全文里各只出现一次，出现多次就中止——绝不猜。
 *   2. 新模块由本脚本**自动生成**（去公共缩进 + 给声明加 `export `），不靠手抄，
 *      所以不存在"抄漏一行"这种失败模式；生成后再反向校验一遍逐行保真。
 *   3. bridge.js 侧只做两件事：删掉这块 + 插一行 import。第三种改动一律拒绝。
 *   4. 默认干跑，`--apply` 才写盘。
 *
 * 用法：
 *   node scripts/codemod-extract.mjs \
 *     --start="  function harvestThoughtsFromMemoryV2(" \
 *     --end="  /** 把捡到的心念写进会话状态" \
 *     --module=src/thought-harvest.js \
 *     --import="import { harvestThoughtsFromMemoryV2 } from './thought-harvest.js';" \
 *     --title="心念收割：从最近消息里捡出可以主动开口的由头" \
 *     --apply
 *
 * 2026-12-11 14:xx 扩展（拆 life-line-lib 时用到）：
 *   · `--file=src/xxx.js` 指定源文件，默认 src/bridge.js；
 *   · `--top-level` 允许搬**顶层**块（最小缩进 0），此时块里**每个**顶层声明都加 `export `，
 *     而不是只给第一条加（bridge.js 里搬的都是 main() 内部的嵌套块，只导出一个函数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');

const argv = process.argv.slice(2);
const arg = (name) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const APPLY = !!arg('apply');
const START = arg('start');
const END = arg('end');
const MODULE_REL = arg('module');
const IMPORT = arg('import');
const TITLE = arg('title') || '';
const SOURCE_REL = arg('file') || 'src/bridge.js';
const TOP_LEVEL = !!arg('top-level');
const BRIDGE = path.join(ROOT, SOURCE_REL);
const SRC_LABEL = SOURCE_REL.replace(/\\/g, '/');

if (!START || !END || !MODULE_REL || !IMPORT) {
  console.error('缺参数：--start --end --module --import 都必填（--title 可选，--apply 才写盘）');
  process.exit(2);
}
const MODULE = path.join(ROOT, MODULE_REL);

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);
const src = fs.readFileSync(BRIDGE, 'utf8');
const beforeSha = sha(src);
const srcLines = src.split('\n');
console.log(`${SRC_LABEL} sha=${beforeSha} ${srcLines.length} 行`);

const a = src.indexOf(START);
if (a < 0) throw new Error(`找不到块起点：${JSON.stringify(START)}（可能已被搬过）`);
if (src.indexOf(START, a + 1) > 0) throw new Error('块起点在全文出现多次，拒绝猜');
const b = src.indexOf(END, a);
if (b < 0) throw new Error(`找不到块终点：${JSON.stringify(END)}`);

const block = src.slice(a, b);
const blockLines = block.replace(/\n+$/, '').split('\n');
console.log(`块：字符 ${a}..${b}，${blockLines.length} 行`);

// —— 生成模块：去公共缩进 + 给第一条声明加 export ——
const indentOf = (l) => (/^\s*$/.test(l) ? null : l.match(/^\s*/)[0].length);
const indents = blockLines.map(indentOf).filter((n) => n !== null);
const base = Math.min(...indents);
if (base <= 0 && !TOP_LEVEL) {
  throw new Error(`块的最小缩进是 ${base}，看起来是顶层代码；确认要搬就加 --top-level（会把块里每个顶层声明都导出）`);
}
const indentOfTop = /^(function|const|let|var|class|async\s+function)\b/;   // 顶层：行首不许有空白
const legal = /^\s*(function|const|let|var|class|async\s+function)\b/;    // 嵌套块：允许前导空白
const topDecl = TOP_LEVEL ? indentOfTop : legal;
const declIdx = blockLines.findIndex((l) => topDecl.test(l));
if (declIdx < 0) throw new Error('块里找不到顶层声明，拒绝处理');

const dedented = blockLines.map((l) => (indentOf(l) === null ? '' : l.slice(base)));
const modLines = TOP_LEVEL
  // 顶层块：每个顶层声明都要导出，否则搬出去以后外面看不到（bridge.js 的嵌套块只导出一个入口）。
  // 注意必须用"行首无空白"的严格正则：`^\s*const` 会命中函数体里缩进的行，
  // 于是搬出来的模块里出现 `  export const s = ...` 这种语法错误（12-11 干跑时踩过）。
  ? dedented.map((l) => (indentOfTop.test(l) && !/^export\s/.test(l) ? `export ${l}` : l))
  : dedented.map((l, k) => (k === declIdx && !/^export\s/.test(l) ? `export ${l}` : l));
if (!modLines.some((l) => /^\s*export\s/.test(l))) throw new Error('没能给声明加上 export，拒绝写出半成品');

const header = [
  '/**',
  ` * ${path.basename(MODULE_REL)}${TITLE ? ` — ${TITLE}` : ''}`,
  ' *',
  ' * 由 scripts/codemod-extract.mjs 于 ' + new Date().toISOString().slice(0, 10) + ` 从 ${SRC_LABEL} 机械搬出：`,
  ' * 内容逐行保真，只去掉了公共缩进并给声明加了 `export `。要改逻辑请在这里改，别再搬回去。',
  ' */',
  '',
].join('\n');
const modContent = `${header}${modLines.join('\n')}\n`;

// —— 保真校验：块的每一行（去缩进、去空行、去 export）必须在新模块里按序命中 ——
const norm = (t) => t.split('\n').map((l) => l.trim().replace(/^export\s+/, '')).filter(Boolean);
const bl = norm(block);
const ml = norm(modContent);
let i = 0, j = 0;
while (i < bl.length && j < ml.length) {
  if (bl[i] === ml[j]) { i++; j++; } else j++;
}
if (i !== bl.length) throw new Error(`保真失败：第 ${i + 1} 行在生成的模块里找不到（${JSON.stringify(bl[i])}）`);
console.log(`保真 OK：${bl.length} 行全部命中 → ${MODULE_REL}（${modLines.length} 行）`);

// —— 改写 bridge.js：删块 + 插 import ——
const startLine = src.slice(0, a).split('\n').length;
const endLine = src.slice(0, b).split('\n').length;
const kept = srcLines.slice(0, startLine - 1).concat(srcLines.slice(endLine - 1));
let out = kept.join('\n');

const modName = './' + path.basename(MODULE_REL);
if (out.includes(modName)) throw new Error(`${SRC_LABEL} 里已经出现过 ${modName}，中止（可能搬过一次了）`);
const importIdx = out.split('\n').map((l, k) => (/^import\s/.test(l) ? k : -1)).filter((k) => k >= 0);
if (!importIdx.length) throw new Error(`${SRC_LABEL} 里找不到任何 import 行，不敢决定插哪`);
const withImport = out.split('\n');
withImport.splice(importIdx[importIdx.length - 1] + 1, 0, IMPORT);
out = withImport.join('\n');

const removed = srcLines.length - out.split('\n').length;
console.log(`删除 ${removed} 行，插入 1 行 import → ${SRC_LABEL} ${out.split('\n').length} 行（净 -${removed - 1}）`);

if (!APPLY) {
  console.log('干跑结束（没写盘）。确认无误后加 --apply。');
  process.exit(0);
}

// 写前再确认一次：这期间源文件被别的会话改过就中止（一个文件两个 agent 的教训）。
const nowSrc = fs.readFileSync(BRIDGE, 'utf8');
if (sha(nowSrc) !== beforeSha) {
  throw new Error(`${SRC_LABEL} 在本次运行期间被改动过（sha ${beforeSha} → ${sha(nowSrc)}），已中止，请重跑`);
}

fs.mkdirSync(path.dirname(MODULE), { recursive: true });
fs.writeFileSync(MODULE, modContent, 'utf8');
fs.writeFileSync(BRIDGE, out, 'utf8');
console.log(`已写入 ${MODULE_REL} 并改写 ${SRC_LABEL}`);
console.log(`复核：node --check ${SRC_LABEL} && node scripts/verify.mjs`);