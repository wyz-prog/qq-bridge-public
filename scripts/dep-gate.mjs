#!/usr/bin/env node
// dep-gate.mjs —— 模块边界规则（架构适应度函数）
//
// 为什么需要它：arch-gate 守的是「文件多大、函数多长」，守不住「谁 import 谁」。
// 拆迁拆到今天，src 里已经没有模块反向 import bridge.js、也没有循环依赖（306 文件 / 507 条边）。
// 这份干净是花二十三刀换来的，必须有机器判据守住，否则下一刀就可能把依赖爬回去。
//
// 社区做法（GitLab 的 dependency_cruiser.mjs）：边界规则做成棘轮 —— 现存违规进 todo 清单，
// 规则只对「新增」报红。我们起点更干净：三条规则现在都是 0，直接零容忍。
//
// 规则：
//   A no-back-import   除 bridge.js 自己外，任何 src 模块不得 import bridge.js
//                      （bridge.js 是编排层，依赖只能从它指向别人，不能反向）
//   B no-cycle         不得出现 A→B→A 的循环依赖
//   C no-route-cross    console-routes-*.js 之间不得互相 import（路由只依赖 lib，不依赖路由）
//
// 用法：
//   node scripts/dep-gate.mjs           # 检查（0=干净 / 1=违规 / 2=工具错）
//   node scripts/dep-gate.mjs --json    # 机器可读
//   node scripts/dep-gate.mjs --list    # 只列依赖图统计（扇入/扇出）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const dirArg = process.argv.find((a) => a.startsWith('--dir='));
// --dir 只给自测用：拿假 fixture 证明三条规则真能红（真库跑的是 --dir 不传时的 src/）
const SRC = dirArg ? path.resolve(dirArg.slice(6)) : path.join(ROOT, 'src');
const SELF = 'bridge.js';

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const LIST_ONLY = argv.includes('--list');

let files;
try {
  files = fs.readdirSync(SRC).filter((f) => /\.m?js$/.test(f));
} catch (e) {
  console.error(`[dep-gate] 读不到 src/：${e.message}`);
  process.exit(2);
}

const fileSet = new Set(files);
const edges = new Map();

const IMPORT_RE = /(?:^|\n)\s*import\s*['"](\.[^'"]+)['"]|(?:^|\n)\s*(?:import[\s\S]{0,400}?|export[\s\S]{0,400}?)from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|require\(\s*['"](\.[^'"]+)['"]\s*\)/g;

for (const f of files) {
  const text = fs.readFileSync(path.join(SRC, f), 'utf8');
  const out = new Set();
  IMPORT_RE.lastIndex = 0;
  let m;
  while ((m = IMPORT_RE.exec(text)) !== null) {
    const spec = m[1] || m[2] || m[3];
    let target = spec.replace(/^\.\//, '');
    if (!target.endsWith('.js') && !target.endsWith('.mjs')) target += '.js';
    if (fileSet.has(target)) out.add(target);
  }
  edges.set(f, out);
}

const stats = {
  files: files.length,
  edges: [...edges.values()].reduce((a, s) => a + s.size, 0),
};

if (LIST_ONLY) {
  const fanOut = [...edges.entries()].map(([f, s]) => [f, s.size]).sort((a, b) => b[1] - a[1]);
  const fanIn = new Map();
  for (const [, ts] of edges) for (const t of ts) fanIn.set(t, (fanIn.get(t) ?? 0) + 1);
  const topIn = [...fanIn.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`文件 ${stats.files}，边 ${stats.edges}`);
  console.log('\n扇出（依赖别人最多）：');
  for (const [f, n] of fanOut.slice(0, 8)) console.log(`  ${String(n).padStart(3)}  ${f}`);
  console.log('\n扇入（被依赖最多）：');
  for (const [f, n] of topIn.slice(0, 8)) console.log(`  ${String(n).padStart(3)}  ${f}`);
  process.exit(0);
}

// 规则 A：反向 import bridge.js
const backImports = files
  .filter((f) => f !== SELF && edges.get(f)?.has(SELF))
  .map((f) => ({ from: `src/${f}`, to: `src/${SELF}` }));

// 规则 B：循环依赖
const cycles = [];
{
  const state = new Map(); // 1=栈中 2=完成
  const stack = [];
  const dfs = (n) => {
    state.set(n, 1);
    stack.push(n);
    for (const t of edges.get(n) || []) {
      if (state.get(t) === 1) {
        const i = stack.indexOf(t);
        if (i >= 0) cycles.push({ chain: stack.slice(i).concat(t).map((x) => `src/${x}`) });
      } else if (!state.get(t)) {
        dfs(t);
      }
    }
    stack.pop();
    state.set(n, 2);
  };
  for (const f of files) if (!state.get(f)) dfs(f);
}

// 规则 C：路由模块互相 import
const ROUTE_RE = /^console-routes-.+\.js$/;
const routeCross = [];
for (const f of files) {
  if (!ROUTE_RE.test(f)) continue;
  for (const t of edges.get(f) || []) {
    if (ROUTE_RE.test(t)) routeCross.push({ from: `src/${f}`, to: `src/${t}` });
  }
}

const rules = [
  { id: 'no-back-import', desc: '模块不得反向 import bridge.js（依赖只能从编排层指向模块）', hits: backImports },
  { id: 'no-cycle', desc: '不得出现循环依赖', hits: cycles },
  { id: 'no-route-cross', desc: 'console-routes-* 之间不得互相 import', hits: routeCross },
];

const failed = rules.filter((r) => r.hits.length > 0);

if (JSON_OUT) {
  console.log(JSON.stringify({ stats, rules: rules.map((r) => ({ id: r.id, hits: r.hits.length })), ok: failed.length === 0 }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

console.log(`【dep-gate】${stats.files} 个 src 文件 / ${stats.edges} 条静态依赖边`);
for (const r of rules) {
  const mark = r.hits.length ? '✗' : '✓';
  console.log(`  ${mark} ${r.id.padEnd(16)} ${String(r.hits.length).padStart(3)} 处  ${r.desc}`);
  for (const h of r.hits.slice(0, 6)) {
    if (h.chain) console.log(`      ${h.chain.join(' → ')}`);
    else console.log(`      ${h.from} → ${h.to}`);
  }
  if (r.hits.length > 6) console.log(`      …还有 ${r.hits.length - 6} 处`);
}

if (failed.length) {
  console.error('\n[dep-gate] ✗ 边界被打破。修法：把被依赖的逻辑往下沉到 lib 模块，别让模块反向拉主文件。');
  process.exit(1);
}
console.log('\n[dep-gate] ✓ 边界干净');