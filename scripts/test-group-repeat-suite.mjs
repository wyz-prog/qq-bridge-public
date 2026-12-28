// 群聊重复/不合逻辑案例的聚合回归入口（2026-11-25 建）。
//
// 为什么要有这个文件：案例 20261112-group-repeat-and-illogic 的护栏是三个脚本，
// 但 `regression` 字段只能写**一条命令**（scripts/lib/regression-cmd.mjs 的 parseRegression
// 只解析单条，逗号串会被整体当成一个路径），于是三个真实存在的脚本被判成
// 「绑定的脚本不存在」→ BROKEN-GATE P0，护栏指向空气 14 天。
//
// 这里按顺序串起三条，任一失败即整体失败，regression 只需绑本文件。
// node scripts/test-group-repeat-suite.mjs
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUITE = [
  ['test-send-gate-coverage.mjs', '发送闸门覆盖（防重复）'],
  ['test-system-notice.mjs', '系统提示（防不合逻辑的提示）'],
  ['test-snapshot-hygiene.mjs', '快照卫生（防上下文残留）'],
];

let failed = 0;
for (const [file, label] of SUITE) {
  const r = spawnSync(process.execPath, [path.join(HERE, file)], { stdio: 'inherit' });
  const ok = r.status === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? '✅' : '❌'} ${label} — ${file} (rc=${r.status})`);
}

console.log(`\n${failed === 0 ? '✅ SUITE ALL PASS' : `❌ SUITE FAIL：${failed}/${SUITE.length} 个脚本失败`}`);
process.exit(failed === 0 ? 0 : 1);
