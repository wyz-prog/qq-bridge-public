#!/usr/bin/env node
// 子进程收口闸：拦运行期（src/）链路上的危险子进程用法。
//
// 为什么需要它：桥接常驻守护，裸 spawn 缺 windowsHide 会在开机/轮询时闪黑窗；
// shell:true 会起一层 cmd，既可能弹窗又扩大命令注入面。社区做法：子进程统一封装、
// 显式隐藏、能不用 shell 就不用。
//
// 范围与判据：
//   - 只判 src/（运行期链路）；scripts/ 是测试/工具/巡检脚本，起步只统计不判红。
//   - shell:true → 红（src 运行期不该起 shell，不进基线豁免）。
//   - 缺 windowsHide → 缺隐藏；存量进基线兜底，基线外新增即红。
//   - 选项块跨多行读取（参数数组 [ ... ] 之后的第一个 { ... }），避免把"下一行有 hide"误判。
//
// 用法：
//   node scripts/check-spawn-usage.mjs
//   node scripts/check-spawn-usage.mjs --json
//   node scripts/check-spawn-usage.mjs --update
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { repoRootOr } from './lib/git-bin.mjs';
// 输出文案走文案表：默认中文一个字不改（各闸按中文断言），--lang=en 才切英文。
import { pickLang, MSG } from './lib/spawn-lang.mjs';

const argv = process.argv.slice(2);
const LANG = pickLang(argv);
const M = MSG[LANG];
// 2026-12-25：认不出来的参数一律报错退出。这里的位置参数是「项目根」，所以只要以 - 开头、
// 又不在已知开关里，就是敲错了（--jsonn / --udpate 这类）——静默忽略会让它扫错目录还报「干净」。
{
  const KNOWN = ['--help', '-h', '--json', '--update'];
  const bad = argv.filter((a) => a.startsWith('-') && !a.startsWith('--lang=') && !KNOWN.includes(a));
  if (bad.length) {
    console.error(M.argBad(bad));
    console.error(M.usage);
    process.exit(2);
  }
}
const argRoot = argv.find((a) => !a.startsWith('--'));
// 默认根：主仓内保持脚本相对位置（行为不变），装成 npm 包后跟着当前仓走（2026-12-27，
// 与 privacy-scan / mutation-smoke 同一个坑：装完默认根会落在 node_modules/spawn-safety）。
const ROOT = argRoot && fs.existsSync(path.join(path.resolve(argRoot), 'src'))
  ? path.resolve(argRoot)
  : repoRootOr(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const BASELINE = path.join(ROOT, 'scripts', 'spawn-usage-baseline.json');
const EXTS = ['.js', '.mjs', '.cjs'];
const asJson = argv.includes('--json');
const doUpdate = argv.includes('--update');
// 对外发布成独立包后，第一条命令大概率是 --help；它不碰任何文件，打完就退。
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(M.help.join(String.fromCharCode(10)));
  process.exit(0);
}

const CALL = /\b(spawnSync|execFileSync|execSync|execFile|spawn|exec)\s*\(/g;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXTS.includes(path.extname(e.name))) out.push(p);
  }
  return out;
}

// 从 openIdx 的 '{' 配对到匹配 '}'，跳过字符串/模板/注释；失败返回 -1。
function matchBlock(src, openIdx) {
  let i = openIdx, depth = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], two = src.slice(i, i + 2);
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (two === '//') { while (i < n && src[i] !== '\n') i++; continue; }
    if (two === '/*') { const j = src.indexOf('*/', i + 2); i = j === -1 ? n : j + 2; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

function optionsBlock(src, callIdx) {
  // 调用括号内找第一个 '{'（选项对象）；跳过 '[' 数组与字符串。
  const parenStart = src.indexOf('(', callIdx);
  if (parenStart === -1) return null;
  let i = parenStart + 1;
  const n = src.length;
  while (i < n) {
    const c = src[i], two = src.slice(i, i + 2);
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (two === '//') { while (i < n && src[i] !== '\n') i++; continue; }
    if (two === '/*') { const j = src.indexOf('*/', i + 2); i = j === -1 ? n : j + 2; continue; }
    if (c === '[') { let d = 1; i++; while (i < n && d) { if (src[i] === '[') d++; if (src[i] === ']') d--; i++; } continue; }
    if (c === '{') {
      const close = matchBlock(src, i);
      return close === -1 ? null : src.slice(i, close + 1);
    }
    if (c === ')') return null;
    i++;
  }
  return null;
}

function inspectFile(file) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const src = fs.readFileSync(file, 'utf8');
  const hits = [];
  let m;
  CALL.lastIndex = 0;
  while ((m = CALL.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length;
    // 注释行上的调用不算。
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const lineText = src.slice(lineStart, src.indexOf('\n', m.index) === -1 ? src.length : src.indexOf('\n', m.index));
    if (/^\s*(\/\/|\*)/.test(lineText)) continue;
    const opts = optionsBlock(src, m.index);
    if (!opts) continue; // 无选项对象（位置参数调用），不判
    const shell = /shell\s*:\s*true/.test(opts);
    const hidden = /windowsHide\s*:\s*true/.test(opts);
    if (shell) hits.push({ file: rel, line, call: m[1], kind: 'shell-true' });
    else if (!hidden) hits.push({ file: rel, line, call: m[1], kind: 'no-hide' });
  }
  return hits;
}

// 判源码里是否出现 git push 的参数项。2026-12-26 补盲区：原正则只认 push 后跟逗号，
// 数组末项 `['-C', repo, 'push']` 或行尾写法不命中会漏掉；点调用 `arr.push(` 前面是点，
// 引号紧贴 push 天然不命中，无需额外排除。
function isPushCommand(src) {
  return /['"]push['"]\s*(?:,|\]|$)/m.test(src) && /\bgit\b/.test(src);
}

function outboundHits(dir = path.join(ROOT, 'scripts')) {
  const hits = [];
  for (const f of walk(dir)) {
    if (!f.endsWith('.mjs')) continue;
    const src = fs.readFileSync(f, 'utf8');
    if (!isPushCommand(src)) continue;
    const dry = /--dry-run|--no-push|NO_PUSH/.test(src);
    const help = /--help/.test(src);
    if (!dry || !help) hits.push({ file: path.relative(ROOT, f).replace(/\\/g, '/'), dry, help });
  }
  return hits;
}

function main() {
const files = walk(path.join(ROOT, 'src'));
let all = [];
for (const f of files) {
  if (f.endsWith('check-spawn-usage.mjs')) continue;
  try { all = all.concat(inspectFile(f)); } catch { /* 单文件失败不拖垮全闸 */ }
}

let baseline = { note: '', updatedAt: null, entries: [] };
// 一次 try/catch 读基线：原来先 existsSync 再 readFileSync 是两次系统调用，两步之间文件被删/被换会抛错；
// 且「文件在但 JSON 坏了」时 existsSync 判 true、parse 判空，两种判据互相打架。
let HAS_BASELINE = false;
try {
  baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  HAS_BASELINE = true;
} catch (err) {
  // ENOENT = 首次跑（独立用户装下来就是这样），不吵；其它错误也说一声再当无基线，别静默吞掉
  if (err && err.code !== 'ENOENT') console.error(M.baselineUnreadable(err.code || err.message));
}
const known = new Set((baseline.entries || []).map((e) => `${e.file}:${e.line}:${e.call}`));

if (doUpdate) {
  const next = {
    note: 'spawn-usage 基线：历史缺 windowsHide 的调用点兜底；shell:true 不豁免。新增缺隐藏须补 windowsHide。',
    updatedAt: new Date().toISOString(),
    entries: all.filter((h) => h.kind !== 'shell-true').sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(M.baselineUpdated(next.entries.length));
  process.exit(0);
}

const shellTrue = all.filter((h) => h.kind === 'shell-true');
// 2026-12-24：没有基线文件时不算「基线外新增」。这条是给独立包用的——别人 clone/装下来跑第一次
// 时手里没有本仓的 spawn-usage-baseline.json，若照旧把每一处缺 windowsHide 都判成新增，第一次运行
// 必红一片，等于不可用（ESLint 这类工具首次无配置也只提示不报错）。仓库内一直有基线，行为不变。
const freshNoHide = !HAS_BASELINE
  ? []
  : all.filter((h) => h.kind !== 'shell-true' && !known.has(`${h.file}:${h.line}:${h.call}`));
const summary = { total: all.length, shellTrue: shellTrue.length, baseline: known.size, freshNoHide: freshNoHide.length };

// ── 会外发的脚本必须有「不出门」的出口 ──────────────────────────────────────────
// 2026-12-24 事故：想看用法敲了 `node scripts/public-push.mjs --help`，那脚本静默忽略未知参数、
// 默认分支就是强推公开仓，于是「看一眼用法」变成一次对外发布（整个导出 + force push）。
// 判据只认「git 子进程参数里带 push」的文件——数组的 `arr.push(x)` 前面是点，不会命中。
// 这类文件必须同时具备：①dry-run 类出口（--dry-run / --no-push / NO_PUSH）
// ②--help 只打用法并 exit 0。存量两个（public-push / mirror-push）都已修齐，所以这是零基线闸。
const outbound = outboundHits();

if (asJson) {
  console.log(JSON.stringify({ ...summary, shellTrue, freshNoHide, outbound }, null, 2));
  process.exit((shellTrue.length || freshNoHide.length || outbound.length) ? 1 : 0);
}
console.log(M.summary(all.length, shellTrue.length, known.size));
let bad = 0;
if (shellTrue.length) {
  bad += shellTrue.length;
  console.log(M.shellHeader(shellTrue.length));
  for (const h of shellTrue.slice(0, 20)) console.log(`    ${h.file}:${h.line}  ${h.call}`);
}
if (freshNoHide.length) {
  bad += freshNoHide.length;
  console.log(M.freshHeader(freshNoHide.length));
  for (const h of freshNoHide.slice(0, 20)) console.log(`    ${h.file}:${h.line}  ${h.call}`);
}
if (!bad) console.log(M.okNoBad);
if (!HAS_BASELINE && all.length) {
  console.log(M.noBaseline(path.relative(ROOT, BASELINE).replace(/\\/g, '/'), all.length)
    + M.noBaselineTail);
}
if (outbound.length) {
  bad += outbound.length;
  console.log(M.outboundHeader(outbound.length));
  for (const h of outbound) console.log(`    ${h.file}  dry-run=${h.dry}  help=${h.help}`);
} else {
  console.log(M.outboundOk);
}
process.exit(bad ? 1 : 0);
}

// 直接命令行跑才执行扫描；被测试 import 时只取导出的纯判定函数，不触发扫描与退出。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { isPushCommand, outboundHits };
