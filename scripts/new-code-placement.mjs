// 新代码落点：最近的改动里，有多少行新代码还在往 bridge.js 里塞。
//
// 为什么它比「bridge.js 总行数」更能代表健康：
// 绞杀者模式（Strangler Fig）真正起作用的一步不是「把老代码搬出去」，
// 而是「新功能一律写在新模块里，老文件自然不再长」。总行数可以靠搬运降下来，
// 但只要新功能还在往巨石里加，搬多少都会回填。
//
// 口径：最近 N 个提交，统计 src/bridge.js 与 src/ 其余文件的新增行数（diff 的 + 行），
// 输出「新增行落在 bridge.js 的比例」。目标：≤20% 为健康，>50% 说明还在长胖。
//
// 用法：node scripts/new-code-placement.mjs [--n=100] [--json]
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const n = Number((process.argv.find((a) => a.startsWith('--n=')) || '').split('=')[1]) || 100;
const asJson = process.argv.includes('--json');

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true });

const shas = git(['log', `-n${n}`, '--format=%H', '--', 'src/']).trim().split('\n').filter(Boolean);

let bridgeAdd = 0;
let bridgeDel = 0;
let othersAdd = 0;
const perFile = new Map();

for (const sha of shas) {
  let out = '';
  try {
    out = git(['show', '--format=', '--numstat', sha, '--', 'src/']);
  } catch { continue; }
  for (const line of out.split('\n')) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (!m) continue;
    const add = m[1] === '-' ? 0 : Number(m[1]);
    const del = m[2] === '-' ? 0 : Number(m[2]);
    const f = m[3];
    if (f.endsWith('bridge.js')) { bridgeAdd += add; bridgeDel += del; }
    else { othersAdd += add; perFile.set(f, (perFile.get(f) || 0) + add); }
  }
}

const total = bridgeAdd + othersAdd;
const ratio = total ? bridgeAdd / total : 0;

if (asJson) {
  console.log(JSON.stringify({ commits: shas.length, bridgeAdd, bridgeDel, othersAdd, total, bridgeRatio: Number(ratio.toFixed(4)) }));
} else {
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  console.log(`【新代码落点】最近 ${shas.length} 个改动 src/ 的提交`);
  console.log(`  bridge.js 新增 ${bridgeAdd} 行 / 删除 ${bridgeDel} 行（净 ${bridgeAdd - bridgeDel >= 0 ? '+' : ''}${bridgeAdd - bridgeDel}）`);
  console.log(`  其余模块新增 ${othersAdd} 行`);
  console.log(`  新增行落在 bridge.js 的比例：${pct(ratio)}  ${ratio <= 0.2 ? '✅ 健康（≤20%）' : ratio <= 0.5 ? '⚠️ 偏高（>20%）' : '❌ 还在长胖（>50%）'}`);
  const top = [...perFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (top.length) console.log(`  新增最多的模块：${top.map(([f, v]) => `${path.basename(f)} ${v}`).join(' · ')}`);
}