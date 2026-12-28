#!/usr/bin/env node
/**
 * precommit-attrib-check.mjs — 提交闸失败必须能自报家门（2026-12-22）
 *
 * 症状（现场原话）：commit-own 输出里 27 道闸全是 ✓，最后却打「✘ 本笔被上面标红的闸
 * 闸拦下（前面每条 ✘ 闸失败：… 就是原因）」——而整份输出里一条 `✘ 闸失败：<名>` 都没有，
 * 只能靠 `git add -A` 复现、逐条对着源码找，多花一轮。
 *
 * 根因：`.githooks/pre-commit` 里有两种 `fail=1` 写法——
 *   A. `node x.mjs || { echo "✘ 闸失败：x.mjs" >&2; fail=1; }`   有归因
 *   B. `if ! node x.mjs; then echo "修法：…"; fail=1; fi`        只打修法，不打闸名
 * 2026-12-22 那轮归因修复只覆盖了 A（用正则改 `|| fail=1`），B 的三处被漏下。
 * 结果是：闸确实拦住了，但现场看不到"是谁拦的"，与"闸坏了静默 exit 1"表现一样。
 *
 * 判据：pre-commit 里每一处真正会置 fail=1 的语句，同一行或上方 8 行内必须出现
 *       `✘ 闸失败：`（中文冒号）。汇总行 `[ "$fail" -eq 0 ]` 与纯注释不算。
 *
 * 用法：node scripts/precommit-attrib-check.mjs
 *   --list  只列问题不退出（排查用）
 *   退出码 0 = 全部有归因；1 = 有裸 fail=1
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = path.join(ROOT, '.githooks', 'pre-commit');
const LIST_ONLY = process.argv.includes('--list');
const LOOKUP = 8;

if (!fs.existsSync(HOOK)) {
  console.error(`✘ 找不到 ${HOOK}`);
  process.exit(1);
}

const lines = fs.readFileSync(HOOK, 'utf8').split(/\r?\n/);
const MARK = '✘ 闸失败';

const bad = [];
lines.forEach((line, i) => {
  // 只看真正置位的语句：排除注释、排除判断/比较/汇总
  if (!/\bfail=1\b/.test(line)) return;
  if (/^\s*#/.test(line)) return;
  if (/\[ "\$fail" -eq 0 \]|\[ "\$fail" -ne 0 \]|"\$fail"/.test(line) && !/fail=1/.test(line)) return;

  const from = Math.max(0, i - LOOKUP);
  const window = lines.slice(from, i + 1).join('\n');
  if (window.includes(MARK)) return;

  bad.push({ line: i + 1, text: line.trim() });
});

if (!bad.length) {
  console.log(`✓ 归因齐全：${lines.length} 行里每处 fail=1 都带「${MARK}：<闸名>」`);
  process.exit(0);
}

console.error(`✘ 有 ${bad.length} 处 fail=1 没自报家门（现场只能看到"被拦下"、看不到是谁拦的）：`);
for (const b of bad) console.error(`  L${b.line}: ${b.text}`);
console.error('');
console.error('修法：在该行上方补一行  echo "✘ 闸失败：<脚本名>" >&2');
console.error('      （本期已修 3 处：new-export-needs-test / src-change-needs-test / check-import-resolution）');
if (LIST_ONLY) process.exit(0);
process.exit(1);
