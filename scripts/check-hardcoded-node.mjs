#!/usr/bin/env node
// 硬编码 node 兜底闸：防新代码把 node 解释器写死到非标准路径（360Downloads / workbuddy 版本目录等）。
//
// 背景：陈旧 node 导致 ETIMEDOUT，根因之一是外部拉起入口用了旧 node；运行代码应跟随 process.execPath 或用标准兜底。
// 标准兜底路径 /srv/tools\node\node.exe 视为合法；写死到版本目录/下载目录的即拦。注释行不判。
//
// 范围：src/ 无豁免直接拦；scripts/ 历史存量进基线兜底，基线外新增即红。archive/ 不扫。
//
// 用法：
//   node scripts/check-hardcoded-node.mjs [--json] [--update]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quotaOf, quotaTotal, splitByQuota } from './lib/baseline-quota.mjs';

const argv = process.argv.slice(2);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'hardcoded-node-baseline.json');
const EXTS = ['.js', '.mjs', '.cjs'];
const asJson = argv.includes('--json');
const doUpdate = argv.includes('--update');

// 合法兜底：标准 node 目录；表达式跟随进程（不写死）。
// 2026-12-20 修（CI 50632291574 红的根因）：原先是 `path.normalize()` 再比对，
// 而 `path.normalize` 的语义随平台变——Windows 会把源码里的 `/srv/\tools\\node\\node.exe`
// （字面双反斜杠）折叠成 `/srv/tools\node\node.exe`，POSIX 不认反斜杠为分隔符，原样保留双斜杠，
// 于是"标准兜底"在 CI 上被当成"写死路径"，同一份文件本机绿、Linux 红。
// 改成不依赖平台的手工归一：反斜杠统一、折叠重复、小写。
const WIN = (s) => String(s).replace(/\//g, '\\').replace(/\\{2,}/g, '\\').toLowerCase();
const STD_NODE = WIN('/srv/\tools\\node\\node.exe');
const NODE_PATH = /([A-Za-z]:[\\/][^\s"'`]*?node[^\s"'`]*?\.exe)/i;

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

function inspectFile(file) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const src = fs.readFileSync(file, 'utf8');
  const hits = [];
  src.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|#)/.test(line)) return; // 注释行
    const m = NODE_PATH.exec(line);
    if (!m) return;
    const norm = WIN(m[1]);
    if (norm === STD_NODE) return; // 标准兜底
    if (/process\.execPath|process\.env\./.test(line)) return; // 跟随进程/环境变量
    hits.push({ file: rel, line: i + 1, path: m[1] });
  });
  return hits;
}

const targets = [path.join(ROOT, 'src'), path.join(ROOT, 'scripts')];
let all = [];
for (const t of targets) {
  for (const f of walk(t)) {
    if (f.endsWith('check-hardcoded-node.mjs')) continue;
    try { all = all.concat(inspectFile(f)); } catch { /* 单文件失败不拖垮全闸 */ }
  }
}

let baseline = { note: '', updatedAt: null, entries: [] };
try { baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { /* 无基线 */ }
// 2026-12-20：按「文件配额」认基线（见 scripts/lib/baseline-quota.mjs）。
// 行号当身份会在文件被编辑后整片假红（CI 上 `poc-mem/discover-tools2.mjs` 就是这么红的第一层）；
// 真正的 CI 假红根因是另一处平台相关归一，见下面 WIN()。
const quota = quotaOf(baseline);

if (doUpdate) {
  const next = {
    note: 'hardcoded-node 基线：scripts/ 历史存量写死非标准 node 兜底；src/ 不豁免。按文件配额认，不按行号。',
    updatedAt: new Date().toISOString(),
    entries: all.filter((h) => h.file.startsWith('scripts/')).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`[check-hardcoded-node] 基线已更新：${next.entries.length} 处`);
  process.exit(0);
}

const srcHits = all.filter((h) => h.file.startsWith('src/'));
const split = splitByQuota(all.filter((h) => h.file.startsWith('scripts/')), quota);
const freshScripts = split.fresh;
const known = { get size() { return quotaTotal(quota); } };
const bad = [...srcHits, ...freshScripts];

if (asJson) {
  console.log(JSON.stringify({ total: all.length, srcHits, freshScripts, baseline: known.size }, null, 2));
  process.exit(bad.length ? 1 : 0);
}
console.log(`[check-hardcoded-node] 写死 node 路径 ${all.length} 处；基线内 ${known.size}；src 违规 ${srcHits.length}`);
if (bad.length) {
  for (const h of bad.slice(0, 20)) console.log(`  ✗ ${h.file}:${h.line}  ${h.path}`);
  process.exit(1);
}
console.log('  ✓ 无非标准写死 node 路径');
process.exit(0);
