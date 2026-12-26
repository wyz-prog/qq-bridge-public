#!/usr/bin/env node
/**
 * hooks-exec-check.mjs — .githooks/ 里的钩子必须是 100755
 *
 * 为什么需要这条闸（2026-12-22，现场抓到的）
 * ─────────────────────────────────────────────────────────────
 * `git ls-files -s .githooks/` 的结果：
 *    100755 .githooks/commit-msg
 *    100644 .githooks/post-commit          ← 跑了两个多月，一直是 644
 *    100755 .githooks/pre-commit
 *    100644 .githooks/reference-transaction
 * 644 的钩子，git 在 Linux/macOS（以及 core.fileMode=true 的检出、CI、别人 clone 的库）
 * 上**直接忽略**，只打一行 "hook was ignored because it's not set as executable"。
 * 本机是 Windows、core.fileMode=false，所以这个问题被彻底掩盖：gate-receipt、ci-sync、
 * 外部审查全靠 post-commit 点火，而它在任何非 Windows 环境里从来没跑过一次。
 *
 * 为什么会复发：Windows 上 `git add` 一律写 100644（文件系统没有执行位），只有显式
 * `git update-index --chmod=+x` 能改；而任何一个会话下一次 `git add` 这个文件，
 * 就会把它打回 644 —— 实测发生了一次：别的会话把我设好的 100755 连带提交成 100644。
 * 也就是说这不是一次性手误，是「平台默认值 vs 依赖执行位的钩子」的结构性冲突，
 * 只能靠闸拦。
 *
 * 用法：node scripts/hooks-exec-check.mjs        （exit 0 全对 / exit 1 有钩子丢了执行位）
 * 修法：git update-index --chmod=+x .githooks/<文件名>
 */
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const git = (args) => {
  for (const g of ['/srv/\tools\\Git2\\cmd\\git.exe', 'git']) {
    try {
      return execFileSync(g, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch { /* 换下一个 git */ }
  }
  return '';
};

const out = git(['ls-files', '-s', '.githooks/']);
if (!out.trim()) {
  console.error('[hooks-exec] ✗ 读不到 .githooks/ 的索引（不在仓库根目录？）');
  process.exit(1);
}

const bad = [];
let total = 0;
for (const line of out.split('\n')) {
  if (!line.trim()) continue;
  const m = line.match(/^(\d{6})\s+([0-9a-f]+)\s+\d+\t(.+)$/);
  if (!m) continue;
  const [, mode, , file] = m;
  // 旧备份（.bak-*）是历史留档，不参与执行，不算问题
  if (/\.bak[-.]/i.test(file) || file.endsWith('.sample')) continue;
  total += 1;
  if (mode !== '100755') bad.push({ mode, file });
}

if (!bad.length) {
  console.log(`[hooks-exec] ✓ ${total} 个钩子都是 100755`);
  process.exit(0);
}

console.error(`[hooks-exec] ✗ ${bad.length}/${total} 个钩子在索引里不是 100755 —— 这些钩子在 Linux/macOS 检出上会被 git 直接忽略：`);
for (const b of bad) console.error(`    ${b.mode}  ${b.file}`);
console.error('  为什么这不是小事：本机 Windows 的 core.fileMode=false 会把这个问题完全盖住，');
console.error('  但 CI、别人 clone 的库、任何 Linux 检出上，这些钩子等于不存在。');
console.error('  修法：git update-index --chmod=+x ' + bad.map((b) => b.file).join(' '));
process.exit(1);
