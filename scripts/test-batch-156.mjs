// 第 156 刀：main() 里的 deliverPromptNow（205 行，投递热路径）搬进 src/bridge-deliver-prompt-now.js
import fs from 'node:fs';
import assert from 'node:assert';
import { bridgeSource, importsBridgeMain } from './lib/bridge-source.mjs';

const main = bridgeSource();
const mod = fs.readFileSync('src/bridge-deliver-prompt-now.js', 'utf8');

console.log('\n── 模块形状 ──');
assert.ok(mod.includes('export function createDeliverPromptNow(deps)'), '工厂缺失');
assert.ok(mod.includes('return async function deliverPromptNow(key, promptText, opts = {})'), '必须原样保留函数签名');
assert.ok(mod.split('\n').length < 800, '模块超 800 行');
console.log('✓', mod.split('\n').length, '行');

console.log('\n── 主文件只留 hoisted wrapper ──');
// 拆分后 wrapper 落在 bridge-stage-07.js 里，缩进不再是主文件顶层的 2 空格；只要求 hoisted（非 const）。
assert.ok(/^\s*async function deliverPromptNow\(\.\.\.args\) \{/m.test(main), '必须是函数声明（hoisted），不许用 const，否则定义前调用会 TDZ');
// 拆分后装配器落在 bridge-stage-07.js，挂在 scope 上做懒建。
assert.ok(/if \(!scope\.createDeliverPromptNowImpl\) scope\.createDeliverPromptNowImpl = createDeliverPromptNow\(\{/.test(main), '装配器缺失');
// 函数体本来就该在专用模块里；这里只钉「主文件本体」不再留函数体（bridgeSource() 是全量，会误伤）。
assert.ok(!fs.readFileSync('src/bridge.js', 'utf8').includes('const wakeBlocked = () => opts.wakeReason'), '函数体还留在主文件');
console.log('✓ 主文件只剩 wrapper');

console.log('\n── deps 与装配行一一对应 ──');
const deps = [...mod.matchAll(/^ {2}const (\w+) = deps\.\1;$/gm)].map((m) => m[1]);
const asm = main.split('\n').find((l) => l.includes('createDeliverPromptNowImpl = createDeliverPromptNow({'));
assert.ok(asm, '找不到装配行');
const missing = deps.filter((d) => !new RegExp(`\\b${d}\\b`).test(asm));
assert.deepStrictEqual(missing, [], `装配行漏传：${missing.join(', ')}`);
console.log(`✓ ${deps.length} 个值依赖全部传入`);

console.log('\n── main 作用域的 mutable 名走 getter ──');
for (const n of ['currentMode', 'dshReady', 'lastWakeBlocks']) {
  const G = `get${n[0].toUpperCase()}${n.slice(1)}`;
  assert.ok(mod.includes(`const ${G} = deps.${G};`), `${n} 必须 getter 注入`);
  assert.ok(asm.includes(`${G}: () => ${n}`) || asm.includes(`${G}: () => scope.${n}`), `装配行缺 ${G}`);
  assert.ok(!mod.includes(`const ${n} = deps.${n};`), `${n} 不许按值注入`);
}
console.log('✓ currentMode / dshReady / lastWakeBlocks 都是 getter');

console.log('\n── import 不越界 ──');
assert.ok(mod.includes("import { ourMemoryPath } from './dsh/dsh-our-memory.js';"), '用到的外部函数要在模块自带 import');
// 2026-12-27：口径抽到 scripts/lib/bridge-source.mjs 的 importsBridgeMain()（与 arch-gate 单源共用）
assert.ok(!importsBridgeMain(mod), '模块不许反向依赖 bridge.js');
console.log('✓ 依赖方向单向');

console.log('\n✓ 第 156 刀直测通过：deliverPromptNow 已搬出，签名与投递语义不变');