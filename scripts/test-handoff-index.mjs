#!/usr/bin/env node
// HANDOFF.md 索引判据测试（2026-12-12，N20）
// 为什么要有：索引化之后，"入口文件"本身也得有判据——否则下次有人往里堆正文，
// 三周后又变成 17KB 年鉴，而没有任何人收到提示。判据三条，全在 verify 的 handoff 步：
//   ① HANDOFF.md 必须存在；② ≤8KB；③ 索引里引用的 handoff/<id>.json 必须真实存在。
// 环境无关：用 HANDOFF_MD 指临时文件，不写仓库里任何东西，CI 与本地同一份结果。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-index-'));
let pass = 0;
let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

/** 只跑交接单这一步，避免把别的会话正在红的步骤算进来。 */
function run(mdPath) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify.mjs'), '--only=handoff'], {
    encoding: 'utf8',
    env: { ...process.env, HANDOFF_MD: mdPath },
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const tail = (s) => s.split(/\r?\n/).filter((l) => l.includes('交接单')).slice(-1)[0] || s.slice(0, 200);

console.log('\n【HANDOFF 索引判据】');

// ① 真索引：≤8KB 且引用真实存在的单
const real = path.join(ROOT, 'HANDOFF.md');
const size = fs.existsSync(real) ? fs.statSync(real).size : 0;
ok('真 HANDOFF.md 存在且 ≤8KB', size > 0 && size <= 8 * 1024, `${size} 字节`);
const r1 = run(real);
ok('真索引通过（exit 0）', r1.code === 0 && /索引 \d+KB/.test(r1.out), tail(r1.out));

// ② 超限：正文又堆回入口 → 判红并说清该搬去哪
const big = path.join(tmp, 'big.md');
fs.writeFileSync(big, `# 交接\n\n${'正文正文正文正文\n'.repeat(1800)}`, 'utf8');
const r2 = run(big);
ok('超 8KB 判红（exit 1）', r2.code === 1 && /超 8KB/.test(r2.out), tail(r2.out));

// ③ 指向空气：索引里写了一张不存在的单 → 判红（否则"看起来有全景、其实早过期"）
const dangling = path.join(tmp, 'dangling.md');
fs.writeFileSync(dangling, '# 交接索引\n\n| 12-12 | `handoff/no-such-task.json` | working | 不存在 |\n', 'utf8');
const r3 = run(dangling);
ok('引用不存在的单判红（exit 1）', r3.code === 1 && /不存在的交接单/.test(r3.out), tail(r3.out));

// ④ 文件缺失：入口没了，下个会话根本不知道该读什么
const r4 = run(path.join(tmp, 'missing.md'));
ok('HANDOFF.md 缺失判红（exit 1）', r4.code === 1 && /缺 HANDOFF\.md/.test(r4.out), tail(r4.out));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} HANDOFF 索引 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
