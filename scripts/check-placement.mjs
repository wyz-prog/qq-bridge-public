#!/usr/bin/env node
// 目录约定棘轮：新代码必须归入领域子目录，不许再往 src/ 根目录平铺。
//
// 为什么需要它：2026-12-19 P1 把 9 个族迁进了 src/<domain>/，但 src/ 根还压着 808 个
// 平铺文件（bridge-* 532、experience-21、mcp-17 …）。如果没有闸，新功能照旧随手写一个
// 根目录文件，搬家成果会被新平铺慢慢填回去，补丁债继续堆。
//
// 规则（只拦新增，存量用基线兜底）：
//   - src/ 根目录下的 .js/.mjs/.cjs 必须要么在 placement-baseline.json 里（历史平铺），
//     要么在白名单 bridge.js（主入口）。
//   - 已经在子目录里的文件不评判（已归域）。
//   - 基线只许变小：某根文件被迁走后，脚本提示跑 --update 退出基线。
//
// 用法：
//   node scripts/check-placement.mjs          # 检查（基线外新平铺就 exit 1）
//   node scripts/check-placement.mjs --json
//   node scripts/check-placement.mjs --update # 把当前根目录文件写回基线
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isForwardShim } from './lib/forward-shim.mjs';

const argv = process.argv.slice(2);
const argRoot = argv.find((a) => !a.startsWith('--'));
const ROOT = argRoot && fs.existsSync(path.join(argRoot, 'src'))
  ? path.resolve(argRoot)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const BASELINE = path.join(ROOT, 'scripts', 'placement-baseline.json');
const EXTS = ['.js', '.mjs', '.cjs'];

// 根目录唯一允许的主入口；其余根文件都属历史平铺，走基线。
const ROOT_WHITELIST = new Set(['bridge.js']);
const asJson = argv.includes('--json');
const doUpdate = argv.includes('--update');

function listRootFiles() {
  if (!fs.existsSync(SRC)) return [];
  return fs.readdirSync(SRC, { withFileTypes: true })
    .filter((e) => e.isFile() && EXTS.includes(path.extname(e.name)))
    .map((e) => `src/${e.name}`);
}

let baseline = { note: '', updatedAt: null, files: [] };
try {
  baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
} catch {
  /* 无基线＝全部根文件算新增，下面提示 --update */
}
const known = new Set(baseline.files || []);

const root = listRootFiles();
const fresh = [];
const shims = [];
for (const rel of root) {
  const base = path.basename(rel);
  if (ROOT_WHITELIST.has(base)) continue;
  if (known.has(rel)) continue;
  // 2026-12-20：旧路径留的转发垫片不是「新模块」，是搬迁的兼容层（外部插件写死旧路径 import）。
  // 判据与 arch-gate 的「同名重复」共用 scripts/lib/forward-shim.mjs，口径只此一处。
  if (isForwardShim(path.join(ROOT, rel))) { shims.push(rel); continue; }
  fresh.push(rel);
}
const healed = [...known].filter((f) => !root.includes(f));

if (doUpdate) {
  const next = {
    note: 'placement 基线：历史平铺文件兜底；新根文件必须归入领域子目录。迁走后 --update 退出基线。',
    updatedAt: new Date().toISOString(),
    files: root.sort(),
  };
  fs.writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`[check-placement] 基线已更新：${root.length} 个根目录文件`);
  if (healed.length) console.log(`  已迁走、退出基线 ${healed.length} 个：${healed.slice(0, 5).join(' ')}`);
  process.exit(0);
}

const summary = { rootFiles: root.length, baseline: known.size, fresh: fresh.length, healed: healed.length };
if (asJson) {
  console.log(JSON.stringify({ ...summary, fresh, healed }, null, 2));
  process.exit(fresh.length ? 1 : 0);
}

console.log(`[check-placement] src/ 根目录 ${root.length} 个代码文件；基线内 ${known.size}`);
if (healed.length) {
  console.log(`  ✓ 有 ${healed.length} 个已迁走，跑 --update 退出基线：${healed.slice(0, 6).join(' ')}`);
}
if (shims.length) console.log(`  · 转发垫片（旧路径兼容层，不计新平铺）：${shims.join(' ')}`);
if (!fresh.length) {
  console.log('  ✓ 没有基线外的新平铺文件');
  process.exit(0);
}
console.log(`  ✗ ${fresh.length} 个新文件平铺在 src/ 根目录，请归入领域子目录：`);
for (const f of fresh.slice(0, 20)) console.log(`    ${f}`);
if (fresh.length > 20) console.log(`    … 其余 ${fresh.length - 20} 个略`);
process.exit(1);
