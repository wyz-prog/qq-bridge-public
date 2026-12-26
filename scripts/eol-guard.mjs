#!/usr/bin/env node
// eol-guard：拦住「把 LF 文件写成 CRLF」造成的假性全改。
// 判据只有一条：本笔暂存区里某文本文件含 CRLF，而它在 HEAD 里是纯 LF → 拒收。
// 历史 CRLF 文件（HEAD 本身含 CRLF）不拦，避免误伤仓库既有风格。
// 用法：node scripts/eol-guard.mjs            # 检查暂存区
//       node scripts/eol-guard.mjs --list     # 只打印可疑文件
import { execFileSync } from 'node:child_process';

const TEXT_RE = /\.(m?js|cjs|ts|json|md|ya?ml|html|css|less|scss|txt|sh)$/i;
const BIN_EXT_RE = /\.(bat|cmd|ps1)$/i; // Windows 脚本保持 CRLF，不检查

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts, windowsHide: true });
}

const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACM'])
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean)
  .filter((f) => TEXT_RE.test(f) && !BIN_EXT_RE.test(f));

const bad = [];
for (const f of staged) {
  let cur;
  let old;
  try {
    cur = git(['cat-file', '-p', `:${f}`]);
  } catch {
    continue;
  }
  try {
    old = git(['cat-file', '-p', `HEAD:${f}`]);
  } catch {
    continue; // 新文件：无基线，不判
  }
  const curCrlf = cur.includes('\r\n');
  const oldCrlf = old.includes('\r\n');
  if (curCrlf && !oldCrlf) {
    const n = (cur.match(/\r\n/g) || []).length;
    bad.push(`${f}（HEAD 是 LF，暂存区有 ${n} 处 CRLF）`);
  }
}

if (bad.length === 0) {
  if (process.argv.includes('--list')) console.log(`eol-guard: ${staged.length} 个文本文件，无 LF→CRLF 污染`);
  process.exit(0);
}

console.error('✗ eol-guard 拦下：以下文件被写成 CRLF，会让 diff 变成整篇重写');
for (const b of bad) console.error(`  - ${b}`);
console.error('修法：node scripts/eol-fix.mjs <文件...>  （或在编辑器里把该文件行尾设为 LF）');
process.exit(1);