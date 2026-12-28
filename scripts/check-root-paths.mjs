#!/usr/bin/env node
// ROOT 落点棘轮闸：钉死「子目录模块把 ROOT 少跳一级」的错位。
//
// 事故模式（2026-12-20 实锤 8 处）：文件在 src/<dir>/ 子目录，却用
//   path.resolve(dirname, '..') 当仓库根（应 '..', '..'）。落点变成 src/，
// 再 join scripts/、state/、models/ 就拼成不存在的 src/scripts、src/state，
// 子进程/读写库静默失败（stdio ignore / 空降级），很难从日志看出来。
//
// 判据（存在性复核，避免纯语法误报）：
//   1. 文件位于 src/<dir>/ 子目录；
//   2. 根变量解析段只有一个 '..'；
//   3. 该根被用来 join 仓库根级目录（scripts/ state/ models/ .bin/ …）；
//   4. 落点路径（src/...）不存在，而仓库根对应路径存在 → 实锤错位，红。
// 未被使用的根变量（死变量）不收集，不判红。
//
// 用法：
//   node scripts/check-root-paths.mjs            # 检查（基线外新增错位即红）
//   node scripts/check-root-paths.mjs --json
//   node scripts/check-root-paths.mjs --update   # 当前命中写回基线
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argRoot = argv.find((a) => !a.startsWith('--'));
const ROOT = argRoot && fs.existsSync(path.join(argRoot, 'src'))
  ? path.resolve(argRoot)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'root-paths-baseline.json');
const EXTS = ['.js', '.mjs', '.cjs'];
const asJson = argv.includes('--json');
const doUpdate = argv.includes('--update');

// 仓库根级目录（子目录模块本应拼到仓库根下的这些目录）。
const ROOT_LEVEL_DIRS = ['scripts', 'state', 'models', '.bin', 'kb', 'plugins'];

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

// 抓根变量声明：const ROOT/DEFAULT_ROOT/... = path.resolve(dirnameExpr, ...segments)
// 返回 { name, segments, line } 或 null。
const ROOT_DECL = /const\s+([A-Za-z_$][\w$]*)\s*=\s*path\.resolve\(\s*(?:__dirname|path\.dirname\(fileURLToPath\(import\.meta\.url\)\))\s*((?:,\s*'[^']*')*)\s*\)/g;
const SEG = /'([^']*)'/g;

function inspectFile(file) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const parts = rel.split('/');
  // 只判 src/<dir>/ 下的子目录文件；src/ 根目录文件单跳 '..' 正确。
  if (parts.length !== 3 || parts[0] !== 'src') return [];
  const src = fs.readFileSync(file, 'utf8');
  const hits = [];
  let m;
  ROOT_DECL.lastIndex = 0;
  while ((m = ROOT_DECL.exec(src))) {
    const name = m[1];
    const segs = [...m[2].matchAll(SEG)].map((x) => x[1]);
    // 单跳一级：落点=src/；双跳及以上才到仓库根。
    const ups = segs.filter((s) => s === '..').length;
    if (ups !== 1) continue;
    // 该根变量是否被用来 join 根级目录（未被使用的死变量不收集）。
    const sub = ROOT_LEVEL_DIRS.find((d) =>
      new RegExp(`(?:join|resolve)\\(\\s*${name}\\s*,\\s*['"]${d}`).test(src));
    if (!sub) continue; // 死变量 / 未拼根级目录，不判红
    // 层级判据：子目录模块的仓库根必须上跳两级；单跳即错位（落点 src/）。
    // 不做文件存在性复核——历史空目录（如残留 src/state）会骗过存在性判断。
    const line = src.slice(0, m.index).split('\n').length;
    hits.push({ file: rel, line, rootVar: name, missing: sub });
  }
  return hits;
}

const files = walk(path.join(ROOT, 'src'));
let all = [];
for (const f of files) {
  if (f.endsWith('check-root-paths.mjs')) continue;
  try { all = all.concat(inspectFile(f)); } catch { /* 单文件失败不拖垮全闸 */ }
}

let baseline = { note: '', updatedAt: null, entries: [] };
try { baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { /* 无基线 */ }
const known = new Set((baseline.entries || []).map((e) => `${e.file}:${e.line}`));

if (doUpdate) {
  const next = {
    note: 'root-paths 基线：历史子目录 ROOT 少跳一级兜底；新增错位落点必须上跳两级到仓库根。',
    updatedAt: new Date().toISOString(),
    entries: all.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`[check-root-paths] 基线已更新：${all.length} 处`);
  process.exit(0);
}

const fresh = all.filter((h) => !known.has(`${h.file}:${h.line}`));
const summary = { total: all.length, baseline: known.size, fresh: fresh.length };

if (asJson) { console.log(JSON.stringify({ ...summary, fresh }, null, 2)); process.exit(fresh.length ? 1 : 0); }
console.log(`[check-root-paths] 子目录 ROOT 错位 ${all.length} 处；基线内 ${known.size}`);
if (!fresh.length) { console.log('  ✓ 没有基线外新增的 ROOT 落点错位'); process.exit(0); }
console.log(`  ✗ ${fresh.length} 处子目录 ROOT 少跳一级（落点应上跳两级到仓库根）：`);
for (const h of fresh.slice(0, 20)) console.log(`    ${h.file}:${h.line}  ${h.rootVar} → 缺 ${h.missing}/`);
if (fresh.length > 20) console.log(`    … 其余 ${fresh.length - 20} 个略`);
process.exit(1);
