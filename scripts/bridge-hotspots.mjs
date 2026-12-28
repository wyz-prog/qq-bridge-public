// bridge.js 的「热点」：哪几段被改得最频繁。
//
// 为什么需要它：CodeScene 的做法不是「把大文件从头到尾平均拆掉」，而是先量
// **变更频率 × 代码复杂度**，把改得最多的那段先拆——因为维护成本全在那里。
// 我们这个 4 万行的文件也一样：按端点数平均搬，很可能搬的全是三个月没动过的冷代码。
//
// 实现：读 git 历史里 src/bridge.js 的每个 diff，取新增侧的行号区间，
// 按 500 行一档累计改动次数，输出最热的几档并附该行内容（便于认领）。
//
// 用法：node scripts/bridge-hotspots.mjs [--n=200] [--bucket=500]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const argN = Number((process.argv.find((a) => a.startsWith('--n=')) || '').split('=')[1]) || 200;
const argB = Number((process.argv.find((a) => a.startsWith('--bucket=')) || '').split('=')[1]) || 500;

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });

const shas = git(['log', `-n${argN}`, '--format=%H', '--', 'src/bridge.js']).trim().split('\n').filter(Boolean);
const buckets = new Map(); // 档号 → 改动行数
const commitsByBucket = new Map();

for (const sha of shas) {
  let patch = '';
  try {
    patch = git(['show', '--format=', '--unified=0', sha, '--', 'src/bridge.js']);
  } catch { continue; }
  const seen = new Set();
  for (const m of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const len = m[2] === undefined ? 1 : Number(m[2]);
    if (!len) continue;
    const b = Math.floor((start - 1) / argB);
    buckets.set(b, (buckets.get(b) || 0) + len);
    if (!seen.has(b)) { seen.add(b); commitsByBucket.set(b, (commitsByBucket.get(b) || 0) + 1); }
  }
}

const lines = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8').split(/\r?\n/);
const top = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

console.log(`【bridge.js 热点】最近 ${shas.length} 个改到 bridge.js 的提交，按 ${argB} 行一档`);
console.log('  档位（行号区间）        改动行数  触及提交数  该档首行内容');
for (const [b, changed] of top) {
  const from = b * argB + 1;
  const sample = (lines[from - 1] || '').trim().slice(0, 60);
  console.log(`  ${String(from).padStart(6)}-${String(from + argB - 1).padEnd(6)}  ${String(changed).padStart(7)}  ${String(commitsByBucket.get(b) || 0).padStart(9)}  ${sample}`);
}
console.log(`\n  总计改动行数（含删改的新增侧）：${[...buckets.values()].reduce((a, b) => a + b, 0)}`);