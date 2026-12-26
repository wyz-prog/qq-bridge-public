// 第 152 刀（内切）：mux-handle-turn-end.js 968 行 → 669 行 + mux-turn-end-completed.js 368 行
// 目的：拆出去的新模块自己不能变成新巨石（file-cap 800 行红线）。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';

const ROOT = process.cwd();
const main = fs.readFileSync(path.join(ROOT, 'src', 'mux/mux-handle-turn-end.js'), 'utf8');
const sub = fs.readFileSync(path.join(ROOT, 'src', 'mux/mux-turn-end-completed.js'), 'utf8');
const mainLines = main.split('\n');
const subLines = sub.split('\n');

console.log('\n── 形状 ──');
assert.ok(sub.startsWith("// 段落再搬出：createMuxTurnEndCompleted"), '子模块头注释缺失');
assert.ok(sub.includes('export function createMuxTurnEndCompleted(deps)'), '子模块工厂缺失');
assert.ok(sub.includes('return async function muxTurnEndCompleted('), '子模块执行函数缺失');
console.log('✓ 子模块结构完整');

console.log('\n── 都不许是新巨石 ──');
assert.ok(mainLines.length < 800, `主模块 ${mainLines.length} 行仍超 800`);
assert.ok(subLines.length < 800, `子模块 ${subLines.length} 行超 800`);
console.log(`✓ 主 ${mainLines.length} 行 / 子 ${subLines.length} 行，均在 800 以内`);

console.log('\n── 依赖注入一致性 ──');
const depKeys = [...sub.matchAll(/^ {2}const (\w+) = deps\.\1;$/gm)].map((m) => m[1]);
assert.ok(depKeys.length >= 55, `子模块 deps 只有 ${depKeys.length} 个，疑似抽取不全`);
const callLine = mainLines.find((l) => l.includes('createMuxTurnEndCompleted({'));
assert.ok(callLine, '找不到装配行');
const passed = [...callLine.matchAll(/(\w+)(?=\s*[,}])/g)].map((m) => m[1]);
const missing = depKeys.filter((k) => !passed.includes(k));
assert.deepStrictEqual(missing, [], `装配行少传了：${missing.join(', ')}`);
console.log(`✓ ${depKeys.length} 个 deps 键全部在装配行传入`);

console.log('\n── 结构护栏（防止以后改坏行为）──');
const importIdx = mainLines.findIndex((l) => l.includes("from './mux-turn-end-completed.js'"));
assert.ok(importIdx >= 0 && importIdx < 5, 'import 必须在文件顶部');
const guardIdx = mainLines.findIndex((l) => l.trim().startsWith("if (ended.reason.kind === 'completed'"));
const asmIdx = mainLines.findIndex((l) => l.includes('if (!createMuxTurnEndCompletedImpl)'));
const callIdx = mainLines.findIndex((l) => l.includes('await createMuxTurnEndCompletedImpl({'));
assert.ok(guardIdx > 0 && guardIdx < asmIdx, '「completed 且有正文」守卫必须在装配之前，否则空回合也会走播报');
assert.ok(asmIdx < callIdx, '装配行必须在调用行之前');
const factoryReturnIdx = mainLines.findIndex((l) => l.includes('return async function muxHandleTurnEnd'));
const declIdx = mainLines.findIndex((l) => l.includes('let createMuxTurnEndCompletedImpl = null;'));
assert.ok(declIdx > 0 && declIdx < factoryReturnIdx, '装配器必须声明在工厂顶部，不能放循环体内每次重建');
assert.ok(!mainLines.some((l) => /await createMuxTurnEndCompletedImpl\(\{[^}]*\b(?:the|than|not|safe|summary)\b/.test(l)), '调用参数里混进了注释噪声词');
console.log('✓ 守卫在前、装配在工厂顶部、参数干净');

console.log('\n✓ 第 152 刀直测通过：内切后两个文件都 <800 行，deps 全传入，completed 守卫完好');