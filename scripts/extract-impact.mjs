#!/usr/bin/env node
// extract-impact.mjs — 搬块前的「影响面」预检（TIA 思路，只做静态、只读）。
//
// 为什么要有：搬出一段代码后，成批的旧测试会莫名变红——它们靠 readFileSync 抽 bridge.js
// 的源码文本、按 marker 切段、或数某个函数名出现几次。搬之前没人知道哪些测试会跟着动，
// 只能搬完跑 wide 才发现，一次 80 秒，还要人工分辨「真回归」还是「锚点被搬走了」。
//
// 社区口径（Azure DevOps / chisel 的 Test Impact Analysis）：按「受影响范围」选测试，
// 不要按「改了哪个测试文件」；看不懂的改动一律回退到全跑，别猜。
// 这个脚本只回答一件事：**这段代码牵动哪些测试，以及这些测试是怎么牵动的**。
//
// 用法：
//   node scripts/extract-impact.mjs --start=15730 --end=16010
//   node scripts/extract-impact.mjs --symbol=createSendMessageRoute
//   node scripts/extract-impact.mjs --start=… --end=… --json
//
// 退出码恒为 0（这是预检报告，不是门禁）。要拦人，拦在 review 上，别拦在这里。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  })
);

const BRIDGE = path.join(ROOT, 'src', 'bridge.js');
const lines = fs.readFileSync(BRIDGE, 'utf8').split(/\r?\n/);

let start;
let end;
if (args.symbol) {
  const name = String(args.symbol);
  // 优先找定义行（function X / const X = / let X =），而不是第一处 import/调用
  const defRe = new RegExp(`^(?:\\s{0,2})(?:async\\s+)?(?:function|const|let)\\s+${name}\\b`);
  let idx = lines.findIndex((l) => defRe.test(l));
  if (idx < 0) idx = lines.findIndex((l) => new RegExp(`\\b${name}\\b`).test(l));
  if (idx < 0) {
    console.error(`✗ 在 bridge.js 里找不到 ${name}`);
    process.exit(0);
  }
  start = idx + 1;
  // 花括号配平取块尾（块内字符串里带括号会偏一点，偏了也只是多算几行，不影响结果）
  let depth = 0;
  let opened = false;
  end = start;
  for (let i = idx; i < lines.length; i += 1) {
    const l = lines[i] || '';
    for (const ch of l) {
      if (ch === '{') { depth += 1; opened = true; }
      else if (ch === '}') depth -= 1;
    }
    if (opened && depth <= 0) { end = i + 1; break; }
    end = i + 1;
  }
} else {
  start = Number(args.start);
  end = Number(args.end);
}
if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
  console.error('用法：node scripts/extract-impact.mjs --start=<行> --end=<行>  或  --symbol=<名字>');
  process.exit(0);
}

const block = lines.slice(start - 1, end);
const blockText = block.join('\n');
const outsideText = lines.slice(0, start - 1).concat(lines.slice(end)).join('\n');

// 1) 块内命名的函数/变量：搬走后这些名字会从 bridge.js 消失
//    （顶格的会被 import 走；缩进的常是 handler 内部的具名 helper，搬的时候容易被忘掉）
const symbols = new Set();
for (const l of block) {
  const m = /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(l)
    || /^\s{0,4}const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/.exec(l);
  if (m && m[1].length >= 6) symbols.add(m[1]);
}

// 2) 块内独有的字符串字面量（≥6 字、含中文或全大写），才可能是测试里的 marker。
//    必须「除本块外 bridge.js 里不再出现」——否则 "agent token 无效" 这种通用文案会把
//    所有带守卫的测试都拉进来，报告一吵就没人看。
const literals = new Set();
for (const m of blockText.matchAll(/(['"`])((?:[^\\]|\\.){6,60}?)\1/g)) {
  const s = m[2];
  if (!/[\u4e00-\u9fa5]/.test(s) && !/^[A-Z_]{4,}$/.test(s)) continue;
  if (outsideText.includes(s)) continue;
  literals.add(s);
}

// 3) bridge.js 里其他位置还在用这些符号吗（还在用 = 不能删 import，得保留再导出）
const stillUsed = [...symbols].filter((s) => new RegExp(`\\b${s}\\b`).test(outsideText));

const testFiles = fs.readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^(test|check)-.*\.mjs$/.test(f))
  .map((f) => ({ f, text: fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8') }));

const hits = [];
for (const { f, text } of testFiles) {
  const symHit = [...symbols].filter((s) => new RegExp(`\\b${s}\\b`).test(text));
  const litHit = [...literals].filter((s) => text.includes(s));
  if (!symHit.length && !litHit.length) continue;
  // 怎么牵动的：抽源码（读 bridge.js）比只引用名字严重得多
  const sniffsSource = /readFileSync\([^)]*bridge\.js/.test(text);
  hits.push({
    file: f,
    symbols: symHit,
    literals: litHit,
    sniffsSource,
    severity: sniffsSource ? '高（抽 bridge.js 源码，搬完可能直接红）' : '中（引用了名字/文案，可能只是注释）'
  });
}
hits.sort((a, b) => (Number(b.sniffsSource) - Number(a.sniffsSource)) || (b.symbols.length - a.symbols.length));

const out = {
  range: { start, end, lines: block.length },
  symbols: [...symbols],
  stillUsedInBridge: stillUsed,
  tests: hits
};

if (args.json) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`\n【影响面】bridge.js ${start}–${end}（${block.length} 行）`);
  console.log(`  块内顶层标识符：${symbols.size ? [...symbols].join(', ') : '（无）'}`);
  if (stillUsed.length) console.log(`  ⚠ 搬走后 bridge 里还在用：${stillUsed.join(', ')} —— import 不能删，可能还得保留再导出`);
  console.log(`  被牵动的测试：${hits.length} 个`);
  for (const h of hits) {
    console.log(`   · ${h.file}  ${h.severity}`);
    if (h.symbols.length) console.log(`       符号：${h.symbols.slice(0, 8).join(', ')}${h.symbols.length > 8 ? ' …' : ''}`);
    if (h.literals.length) console.log(`       文案：${h.literals.slice(0, 4).map((s) => JSON.stringify(s)).join(', ')}`);
  }
  if (!hits.length) console.log('   （没有测试直接引用这块——搬完也要跑一遍 wide，配置/间接依赖看不出来）');
  console.log('\n提醒：这是静态预检，看不出来自 YAML/JSON 配置或间接 import 的依赖；看不懂就全跑。\n');
}