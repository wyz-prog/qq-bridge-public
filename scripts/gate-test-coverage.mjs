#!/usr/bin/env node
// "测试有多少真的会跑"棘轮。
//
// 为什么需要：仓库里有近 500 个 test-*.mjs，但 verify 真正跑到的只是其中一小撮。
// 2026-12-12 查到一个已经死掉的用例（test-send-gate-coverage.mjs）：它从 bridge.js 里按锚点
// 抠函数，而函数早就搬去 src/*-domain.js，跑起来 4 条 ✗。它从没在 verify 里跑过，所以
// **红了半年也没人知道**——这种"绿着但已经死了"的测试，比没有测试更贵。
//
// 判据：CI 里真跑到的测试文件数只许涨。分母是所有 scripts/test-*.mjs。
// 涨了不强制 --update（人可以先记着），跌了必须说明——跌通常意味着"某条链被拆掉了"。
//
// 用法：node scripts/gate-test-coverage.mjs [--json] [--update] [--list]

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'scripts', 'test-ci-baseline.json');
const TEST_RE = /scripts\/test-[A-Za-z0-9._-]+\.mjs/g;

const read = (rel) => {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    return '';
  }
};
const pkg = JSON.parse(read('package.json'));

// 1) check:core 这条主链（verify 的核心测试步）
const coreCmd = pkg.scripts['check:core'] || '';
const coreTests = new Set(coreCmd.match(TEST_RE) || []);

// 2) 覆盖率门禁自己点名的测试（TEST_FILES 常量）
const covTests = new Set((read('scripts/coverage-gate.mjs').match(TEST_RE) || []));

// 3) 变异冒烟每个目标挂的测试
const mutTests = new Set((read('scripts/mutation-smoke.mjs').match(TEST_RE) || []));

// 4) harness 层（verify 加 --with-harness 才跑，仍算"在 CI 链上"）
const harnessCmd = pkg.scripts['test:harness'] || '';
const harnessTests = new Set(harnessCmd.match(TEST_RE) || []);

// 5) 宽测清单里 **files 那一半**：它们在 CI 与本地都跑（localOnly 只在本地跑，不算）。
//    2026-12-12 的教训：把整份 120 条都算进来，等于把"本机能跑"当"CI 真跑到"，CI 当次就红。
let batchTests = new Set();
// 「文件在工作树里」不够：并行会话会写出还没入库的新测试，本地算进广度、CI 上根本没有这个文件
// （2026-12-12 CI 真红：test-handoff-index / test-role-tools 就是这么混进 120 的）。只认已入库的。
let tracked = new Set();
try {
  tracked = new Set(
    execFileSync('git', ['ls-files', 'scripts'], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/)
      .filter(Boolean),
  );
} catch {
  /* 不在 git 仓库里就不按入库过滤 */
}
try {
  const man = JSON.parse(read('scripts/test-batch.json'));
  // 注意：不要复用带 /g 的 TEST_RE 做 .test()，lastIndex 会推进，一半条目被静默跳过
  batchTests = new Set(
    (man.files || []).filter(
      (f) =>
        /^scripts\/test-[A-Za-z0-9._-]+\.mjs$/.test(f) &&
        fs.existsSync(path.join(ROOT, f)) &&
        (!tracked.size || tracked.has(f)),
    ),
  );
} catch {
  /* 没有清单就按 0 算 */
}

const covered = new Set([...coreTests, ...covTests, ...mutTests, ...harnessTests, ...batchTests]);
const all = fs
  .readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^test-.*\.mjs$/.test(f))
  .map((f) => `scripts/${f}`);
const missing = all.filter((f) => !covered.has(f)).sort();

const argv = process.argv.slice(2);
const loadBaseline = () => {
  try {
    return JSON.parse(read('scripts/test-ci-baseline.json'));
  } catch {
    return null;
  }
};

const doc = { at: new Date().toISOString(), covered: [...covered].filter((f) => all.includes(f)).sort() };
const coveredCount = doc.covered.length;

if (argv.includes('--update')) {
  fs.writeFileSync(
    BASELINE,
    `${JSON.stringify({ ...doc, note: 'CI 里真跑到的测试文件数（只许涨）。由 scripts/gate-test-coverage.mjs --update 生成。' }, null, 2)}\n`,
    'utf8',
  );
  console.log(`【测试覆盖广度】基线已更新：${coveredCount}/${all.length}`);
  process.exit(0);
}

if (argv.includes('--json')) {
  console.log(JSON.stringify({ total: all.length, covered: coveredCount, missingCount: missing.length, missing }, null, 2));
  process.exit(0);
}

const prev = loadBaseline();
const floor = prev && typeof prev.covered === 'number' ? prev.covered : prev && Array.isArray(prev.covered) ? prev.covered.length : null;
const pct = all.length ? ((coveredCount / all.length) * 100).toFixed(1) : '0.0';

console.log(`【测试覆盖广度】CI 里真跑 ${coveredCount}/${all.length} 个 test 文件（${pct}%）`);
if (prev) {
  const dropped = (prev.covered || []).filter((f) => !doc.covered.includes(f));
  if (floor != null && coveredCount < floor) {
    console.log(`  ✗ ${coveredCount} < 基线 ${floor}：有测试从 CI 链上掉下来了${dropped.length ? `：${dropped.slice(0, 5).join('、')}` : ''}`);
    process.exit(1);
  }
  if (dropped.length) {
    console.log(`  · 掉出 ${dropped.length} 个但总数没跌，换进来的是：${doc.covered.filter((f) => !prev.covered.includes(f)).slice(0, 3).join('、')}`);
  }
  if (coveredCount > floor) console.log(`  ⚠ 比基线多 ${coveredCount - floor} 个，可 --update 收紧`);
}
console.log(`  · 门禁外 ${missing.length} 个（靠 regression-check 的 sweep 扫，不在 verify 里）`);
if (argv.includes('--list')) console.log(missing.map((f) => `    ${f}`).join('\n'));