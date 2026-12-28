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
import { spawnSync } from 'node:child_process';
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

// 2026-12-28：测试夹具不算「新模块」。
// 现场：scripts/test-live-check.mjs 会往 src 根写一个 src/tmp-probe-range.js 造 mtime，
//   跑完 finally 里删掉；但 check-all 是并发跑各闸的，check-placement 正好扫到它 →
//   HEAD 在干净检出上红 → ci-sync 拒绝推镜像。夹具名是可辨的（tmp-probe-*），
//   按名字豁免即可，不放过任何真正的 src 根模块。
// 2026-12-28 补：同一类夹具还有 test-live-check.mjs 的阳性对照 src/mcp-tmp-probe.js
//   （第 145 行 writeFileSync 造、finally 删）。上面那条只认 tmp-probe-* 前缀，漏了
//   mcp- 那个，于是残留（测试被 kill 时 finally 没跑）把它当成新平铺模块判红。
//   口径与 scripts/check-stale-test-refs.mjs 的 NOISE（tmp-probe|mcp-tmp-probe）对齐。
const TRANSIENT_FIXTURE = /^src\/(?:tmp-probe-|mcp-tmp-probe)[^/]*\.(?:js|mjs|cjs)$/i;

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
  // 测试夹具（并发跑时会短暂出现），见文件头 TRANSIENT_FIXTURE 的说明。
  if (TRANSIENT_FIXTURE.test(rel)) continue;
  fresh.push(rel);
}
if (argv.includes('--staged')) {
  // 2026-12-28（审查 21b7d226 报的中缺口，两条都是「本笔新增却没被抓到」）：
  // ① 只认 --diff-filter=A：`git mv lib/foo.js src/foo.js`（把文件搬**进** src 根）在 git 里记为 R，
  //    被过滤掉 → 闸打 ✓ 放行，平铺照样发生，只能等 check-all 的基线棘轮兜。故补 R。
  // ② core.quotePath 默认 true，非 ASCII 文件名输出成 "src/\346\226\207.js"（带引号+转义），
  //    与 /^src\/[^/]+\.(?:js|mjs|cjs)$/ 根本不匹配。故 -c core.quotePath=false，并用 -z 取原始字节、
  //    按 NUL 切（-z 下路径不加引号，重命名也只给落点一个路径）。
  const r = spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--cached', '-z', '--name-only', '--diff-filter=AR'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(`[check-placement] ✗ git diff 失败：${(r.stderr || '').trim().slice(0, 200)}`);
    process.exit(1);
  }
  const added = (r.stdout || '')
    .split('\0')
    .filter(Boolean)
    .filter((p) => /^src\/[^/]+\.(?:js|mjs|cjs)$/i.test(p));
  const bad = added.filter((p) => {
    if (ROOT_WHITELIST.has(path.basename(p))) return false;
    if (known.has(p)) return false;
    if (TRANSIENT_FIXTURE.test(p)) return false;
    if (isForwardShim(path.join(ROOT, p))) return false;
    return true;
  });
  if (!bad.length) {
    console.log(`[check-placement] ✓ 本笔新增的 ${added.length} 个 src 根文件都在白名单/基线/夹具口径内`);
    process.exit(0);
  }
  console.log(`[check-placement] ✗ 本笔新增 ${bad.length} 个文件平铺在 src/ 根目录，请归入领域子目录：`);
  for (const f of bad.slice(0, 20)) console.log(`    ${f}`);
  process.exit(1);
}

const healed = [...known].filter((f) => !root.includes(f));

// --self-test：钉夹具判据本身，不碰文件系统、跑得快，可挂进任何体检批。
// 为什么要有：2026-12-28 这条正则只认 tmp-probe-*，漏了 test-live-check 造的
// src/mcp-tmp-probe.js，结果 HEAD 在干净检出上红、ci-sync 拒推镜像好几天。
// 判据错了没人看得见（闸"在跑"但判错），所以这里把正反例一起钉住。
if (argv.includes('--self-test')) {
  const cases = [
    ['src/tmp-probe-range.js', true],
    ['src/mcp-tmp-probe.js', true],
    ['src/mcp-tmp-probe-2.mjs', true],
    ['src/bridge-foo.js', false], // stale-ref-ok: self-test 负例，故意用不存在的假路径
    ['src/credentials.js', false], // stale-ref-ok: self-test 负例；该文件 2026-12-28 已搬进 src/lib/
    ['src/life-recap.js', false], // stale-ref-ok: self-test 负例；该文件 2026-12-28 已搬进 src/lib/
  ];
  let bad = 0;
  for (const [p, want] of cases) {
    const got = TRANSIENT_FIXTURE.test(p);
    if (got !== want) { bad += 1; console.log(`  ✗ ${p} 期望 ${want} 实际 ${got}`); }
  }
  console.log(bad ? `✗ 夹具判据 ${bad} 条不符` : `✓ 夹具判据 ${cases.length}/${cases.length} 全过`);
  process.exit(bad ? 1 : 0);
}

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
