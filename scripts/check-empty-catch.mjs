#!/usr/bin/env node
// 空 catch 棘轮闸：拦「无注释、无日志、什么都不做」的裸空 catch。
//
// 为什么需要它：补丁式开发最容易留下 `catch {}` —— 出错被当场吞掉，既不记日志也不上抛，
// 下游只能看到"没反应"，故障静默潜伏。社区成熟做法（eslint no-empty / error-visibility）：
// 故意忽略必须写注释说明，至少留一条上下文记录；TODO/FIXME 不算解释。
//
// 规则（只拦新增，存量用基线兜底）：
//   - catch 块体剥离注释与字符串后为空 → 红；
//   - 块内有可执行语句（日志/上抛/赋值等）→ 不算空；
//   - 基线列已知存量；基线外新增即 exit 1。
//
// 口径：本闸做轻量花括号配对（跳过字符串/模板/注释）；配对不确定的跨行块体不判红，
// 留人工复核，避免把非空 catch 误报成空。
//
// 用法：
//   node scripts/check-empty-catch.mjs            # 检查（基线外新增空 catch 即红）
//   node scripts/check-empty-catch.mjs --json
//   node scripts/check-empty-catch.mjs --update   # 当前命中写回基线
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotaOf, quotaTotal, splitByQuota } from './lib/baseline-quota.mjs';

const argv = process.argv.slice(2);
const argRoot = argv.find((a) => !a.startsWith('--'));
const ROOT = argRoot && fs.existsSync(path.join(argRoot, 'src'))
  ? path.resolve(argRoot)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'empty-catch-baseline.json');
const EXTS = ['.js', '.mjs', '.cjs'];
const asJson = argv.includes('--json');
const doUpdate = argv.includes('--update');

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

// 跳过字符串 / 模板 / 注释，返回块体结束花括号的下标；配对失败返回 -1。
function matchBlock(src, openIdx) {
  let i = openIdx;
  let depth = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const two = src.slice(i, i + 2);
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

// 返回 { empty: 是否无可执行语句, hasComment: 块内是否留有注释说明 }。
// 规则：故意忽略须写注释；块内有注释视为"有说明"，不判红。
function analyzeBody(body) {
  let out = '';
  let hasComment = /\/\/|\/\*/.test(body);
  let i = 0;
  const n = body.length;
  while (i < n) {
    const c = body[i];
    const two = body.slice(i, i + 2);
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n) {
        if (body[i] === '\\') { i += 2; continue; }
        if (body[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (two === '//') { while (i < n && body[i] !== '\n') i++; continue; }
    if (two === '/*') { const j = body.indexOf('*/', i + 2); i = j === -1 ? n : j + 2; continue; }
    out += c; i++;
  }
  return { empty: out.trim().length === 0, hasComment };
}

function lineOf(src, idx) { return src.slice(0, idx).split('\n').length; }

// 这个位置是否落在字符串/模板/注释里？
// 为什么需要：mcp-computer-readonly.js 里有一段 PowerShell 脚本文本
//   `try { $prev = Get-Clipboard -Raw } catch {}`
// 那是 PowerShell 的合法写法（故意忽略取剪贴板失败），不是 JS 的空 catch。
// 没有这层判断会把它当新增空 catch 报红（2026-12-20 实测误报一处）。
// 模板里的 ${} 表达式这里按字符串保守处理：宁可漏判极少数，也不误报。
function isInsideLiteral(src, idx) {
  let i = 0;
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  while (i < idx) {
    const c = src[i];
    const two = src.slice(i, i + 2);
    if (quote) {
      if (c === '\\') { i += 2; continue; }
      if (c === quote) quote = '';
      i++;
      continue;
    }
    if (lineComment) { if (c === '\n') lineComment = false; i++; continue; }
    if (blockComment) { if (two === '*/') { blockComment = false; i += 2; continue; } i++; continue; }
    if (two === '//') { lineComment = true; i += 2; continue; }
    if (two === '/*') { blockComment = true; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; i++; continue; }
    i++;
  }
  return Boolean(quote || lineComment || blockComment);
}

function inspectFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  const hits = [];
  const re = /\bcatch\b\s*(?:\(\s*[A-Za-z_$][\w$]*\s*\))?\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    // 注释行上的 catch 不算真调用（示例/说明文字）。
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const lineText = src.slice(lineStart, src.indexOf('\n', m.index) === -1 ? src.length : src.indexOf('\n', m.index));
    if (/^\s*(\/\/|\*)/.test(lineText)) continue;
    // 落在字符串/模板/注释里的 catch 不是 JS 代码（如 PowerShell 脚本文本），不判红。
    if (isInsideLiteral(src, m.index)) continue;
    const openIdx = src.indexOf('{', m.index + m[0].length - 1);
    if (openIdx === -1) continue;
    const close = matchBlock(src, openIdx);
    if (close === -1) continue; // 配对不确定，不判红
    const body = src.slice(openIdx + 1, close);
    const { empty, hasComment } = analyzeBody(body);
    if (empty && !hasComment) {
      hits.push({ file: path.relative(ROOT, file).replace(/\\/g, '/'), line: lineOf(src, m.index) });
    }
  }
  return hits;
}

const files = walk(path.join(ROOT, 'src')).concat(walk(path.join(ROOT, 'scripts')));
let all = [];
for (const f of files) {
  if (f.endsWith('check-empty-catch.mjs')) continue;
  try { all = all.concat(inspectFile(f)); } catch { /* 单文件解析失败不拖垮全闸 */ }
}

let baseline = { note: '', updatedAt: null, entries: [] };
try { baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { /* 无基线 */ }
// 2026-12-20：改「按文件配额」认基线（详见 scripts/lib/baseline-quota.mjs）。
// 原先按 `文件:行号`，CI 上 470 处 / 基线 471 却报「13 处新增」——纯行号挪位造成的假红。
const quota = quotaOf(baseline);

if (doUpdate) {
  const next = {
    note: 'empty-catch 基线：历史裸空 catch 兜底；新增无注释/无日志的空 catch 必须补记录或上抛。按文件配额认，不按行号。',
    updatedAt: new Date().toISOString(),
    entries: all.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`[check-empty-catch] 基线已更新：${all.length} 处`);
  process.exit(0);
}

const split = splitByQuota(all, quota);
const fresh = split.fresh;
const summary = { total: all.length, baseline: quotaTotal(quota), fresh: fresh.length };

if (asJson) { console.log(JSON.stringify({ ...summary, fresh }, null, 2)); process.exit(fresh.length ? 1 : 0); }
console.log(`[check-empty-catch] 裸空 catch ${all.length} 处；基线内 ${quotaTotal(quota)}`);
if (!fresh.length) { console.log('  ✓ 没有基线外新增的裸空 catch'); process.exit(0); }
console.log(`  ✗ ${fresh.length} 处基线外新增空 catch（须补日志/上抛/注释说明）：`);
for (const h of fresh.slice(0, 20)) console.log(`    ${h.file}:${h.line}`);
if (fresh.length > 20) console.log(`    … 其余 ${fresh.length - 20} 个略`);
process.exit(1);
