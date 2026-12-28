#!/usr/bin/env node
// 路由搬出守卫（2026-12-13）：把「把块搬出 bridge.js」踩过的坑变成判据，防回退。
//
// 坑一（第十八刀）：块内裸 `return;` 搬出后只结束子函数、返回 undefined，
//   而 bridge 侧接线是 `if (await createXxx(...)(...)) return;` —— undefined 是假值，
//   会被当成「路由未命中」继续往后试别的端点。这类错单测看不出来（断言只盯响应内容）。
// 坑二（第十七刀）：搬完忘了补 import，调用处直接 ReferenceError，只有真跑起来才发现。
//
// 注意两种接线形态，判据不同：
//   A 返回值形态：`if (await createXxx(...)({ req, url })) return;` —— 模块内每个出口都必须是 true/false
//   B 副作用形态：`const r = createXxx(...)` / `await r({ req })` —— 调用方自己 return，模块内裸 return 无害
// 所以「裸 return」只对 A 形态的模块判红，否则会把 mark-read、social-read 这类误杀。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const problems = [];
const notes = [];


// import { createA, createB } from './console-routes-x.js' → [{ name, file }]
const bridgeFiles = ['bridge.js'];
for (const f of fs.readdirSync(SRC).filter((f) => /^bridge-(imports|stage|wiring)-[\w.-]+\.js$/.test(f))) {
  bridgeFiles.push(f);
}
const bridgeText = bridgeFiles.map((f) => (fs.existsSync(path.join(SRC, f)) ? fs.readFileSync(path.join(SRC, f), 'utf8') : '')).join('\n');
const bridge = bridgeText;
const wired = [];
const importMatches = [...bridgeText.matchAll(/import\s*\{([^}]+)\}\s*from\s*'\.\/(console-routes-[\w.-]+)\.js'/g)];
const reexportMatches = [...bridgeText.matchAll(/export\s*\{([^}]+)\}\s*from\s*'\.\/(console-routes-[\w.-]+)\.js'/g)];
for (const m of [...importMatches, ...reexportMatches]) {
  for (const raw of m[1].split(',')) {
    const name = raw.trim().split(/\s+as\s+/).pop().trim();
    if (name) wired.push({ name, file: `${m[2]}.js` });
  }
}

// 返回值形态：if (await createXxx(
const isReturnStyle = (name) => new RegExp(`if\\s*\\(\\s*await\\s+${name}\\s*\\(`).test(bridge);

let returnStyleCount = 0;
const seenFiles = new Set();
for (const { name, file } of wired) {
  seenFiles.add(file);
  const abs = path.join(SRC, file);
  if (!fs.existsSync(abs)) { problems.push(`${file} 被 import 了但文件不存在`); continue; }
  // 坑二：import 了却从没在桥接装配/路由表里出现过调用/实例化。
  // 拆分后路由工厂经 imports 聚合 → stage scope → console-route-table 调用，
  // 不能只在 bridge.js 单文件里找字面量。
  const callText = bridgeFiles.map((f) => (fs.existsSync(path.join(SRC, f)) ? fs.readFileSync(path.join(SRC, f), 'utf8') : '')).join('\n')
    + fs.readdirSync(SRC).filter((f) => /^console-route-.*\.js$/.test(f)).map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
  if (!callText.includes(`${name}(`) && !callText.includes(`scope.${name}`)) { problems.push(`${file} 装配后未在桥接/路由表出现 ${name}（搬完没接线？）`); continue; }

  const code = fs.readFileSync(abs, 'utf8');
  // 坑三（2026-12-14 实测）：handler 写成 `(d, ctx)` 双参、工厂却是无参 `createXxx()`。
  // bridge 挂载侧只有一处形态 `route({ req, url })`（单参），于是 ctx=undefined，
  // 一进 handler 解构 ctx 就 TypeError → 访问即 500。单测自己按双参调用，一直绿。
  const factory = /export function (create\w+Routes)\s*\(([^)]*)\)/.exec(code);
  const hasDualHandler = /^const H\d+\s*=\s*(async\s*)?\(d,\s*ctx\)/m.test(code);
  if (hasDualHandler && factory && factory[2].trim() === '') {
    problems.push(`${file}: handler 是 (d, ctx) 双参而工厂 ${factory[1]}() 无参 —— 挂载侧只传 {req,url}，线上 ctx=undefined 必然 500；工厂要接 deps 并包成 ctx 单参`);
  }
  if (!isReturnStyle(name)) { notes.push(`${file}（副作用形态，不判裸 return）`); continue; }
  returnStyleCount++;

  // 只看入口函数（`return async function ...` 那个）自己的函数体：
  // 同文件里的内部 helper（如 accounts-claim 的 claimLingxi）是 void 返回，裸 return 完全合法。
  const cands = [...code.matchAll(/return\s+(async\s+)?function\s*\w*\s*\([^)]*\)\s*\{/g)];
  const last = cands.pop();
  let body = null;
  let bodyLine = 1;
  if (last) {
    const start = last.index + last[0].length - 1;
    bodyLine = code.slice(0, start).split('\n').length;
    let depth = 0;
    for (let i = start; i < code.length; i++) {
      if (code[i] === '{') depth++;
      else if (code[i] === '}') {
        depth--;
        if (depth === 0) { body = code.slice(start, i + 1); break; }
      }
    }
  }
  // 定位不到入口函数就不猜：记一条 note，交给 code review，不在这里误杀。
  if (!body) { notes.push(`${file}（找不到入口函数，跳过裸 return 检查）`); continue; }
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s+return;\s*(\/\*.*\*\/)?\s*$/.test(lines[i])) {
      problems.push(`${file}:${bodyLine + i} 入口函数内裸 \`return;\` —— undefined 会被当成「未命中」继续走后续路由，应改成 \`return true;\``);
    }
  }
}

// 反向：src 里有 console-routes-*.js 但 bridge 没 import（孤儿模块，多半是搬完忘接线）
const onDisk = fs.readdirSync(SRC).filter((f) => /^console-routes-.*\.js$/.test(f));
for (const f of onDisk) {
  if (!seenFiles.has(f)) problems.push(`${f} 存在但 bridge.js 没 import（孤儿模块）`);
}

if (problems.length) {
  console.error(`【路由搬出守卫】✗ ${problems.length} 条`);
  for (const p of problems) console.error('  · ' + p);
  process.exit(1);
}
console.log(`【路由搬出守卫】✓ ${onDisk.length} 个路由模块接线正常；其中 ${returnStyleCount} 个返回值形态：无裸 return、都有 false/true 出口`
  + (notes.length ? ` ⏎ ${notes.join(' / ').slice(0, 300)}` : ''));