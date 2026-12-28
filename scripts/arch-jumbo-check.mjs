// 巨石哨兵（2026-12-14）：防止第二个"单文件几万行"的巨石项目悄悄长出来。
// 判据：单文件 > 2000 行 或 > 300KB 即报红；白名单只放已知巨石（bridge.js），
// 白名单里的文件照常报出来，但不算失败——它是在治理中的那一个。
// 用法：node scripts/arch-jumbo-check.mjs [--json]
import fs from 'node:fs';
import path from 'node:path';

const MAX_LINES = 2000;
const MAX_KB = 300;
// 白名单：已登记、正在治理中的大文件。加白名单必须在 ADR 写一行理由，不许为了过闸乱加。
const WHITELIST = [
  /[\\/]src[\\/]bridge\.js$/,
  /[\\/]src[\\/]mcp-snowluma-safe\.js$/  // 2026-12-14 登记：MCP 安全包装 4092 行，属准巨石，待拆；不是新增
];
const ROOTS = [
  'D:/qq-bridge/src',
  'D:/qq-bridge/scripts',
  'D:/qq-bridge-wt/agenta/src',
  'D:/memory-kernel/src'
];
const EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.py']);
const SKIP = /node_modules|\\\.git\\|\\state\\backups\\|\.bak/i;

function walk(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (SKIP.test(p)) continue;
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

const rows = [];
for (const root of ROOTS) {
  if (!fs.existsSync(root)) continue;
  for (const f of walk(root)) {
    const size = fs.statSync(f).size;
    if (size < 40 * 1024) continue; // 40KB 以下不可能是巨石，免去读文件
    const text = fs.readFileSync(f, 'utf8');
    const lines = text.split('\n').length;
    const kb = Math.round(size / 1024);
    if (lines <= MAX_LINES && kb <= MAX_KB) continue;
    rows.push({ file: f, lines, kb, known: WHITELIST.some((re) => re.test(f)) });
  }
}

rows.sort((a, b) => b.lines - a.lines);
const bad = rows.filter((r) => !r.known);
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ maxLines: MAX_LINES, maxKB: MAX_KB, found: rows, bad: bad.length }, null, 2));
} else {
  console.log(`巨石哨兵 · 阈值 >${MAX_LINES} 行 或 >${MAX_KB}KB · 扫描 ${ROOTS.length} 个根`);
  if (!rows.length) console.log('  ✓ 没有超标文件');
  for (const r of rows) console.log(`  ${r.known ? '·' : '✗'} ${String(r.lines).padStart(6)} 行 ${String(r.kb).padStart(6)}KB  ${r.file}${r.known ? '（白名单：治理中）' : ''}`);
  console.log(bad.length ? `\n✗ 出现 ${bad.length} 个未经登记的大文件——要么拆分，要么显式加白名单（加白名单要在 ADR 里写理由）。` : '\n✓ 无新增巨石');
}
process.exit(bad.length ? 1 : 0);
