// 第 155 刀：main() 里的 flushQueue（90 行发件队列冲刷）整段搬进 src/outbound-flush-queue.js
// 本刀新增两类护栏：自递归必须走模块内 run()（不能注入自身，装配时还没定义）；
//                    跨调用 let 一律 get/set（flushQueueAgain / flushingQueue）。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = process.cwd();
const main = bridgeSource();
const mod = fs.readFileSync(path.join(ROOT, 'src', 'outbound/outbound-flush-queue.js'), 'utf8');
const mLines = main.split('\n');

console.log('\n── 形状 ──');
assert.ok(mod.includes('export function createFlushQueue(deps)'), '工厂缺失');
assert.ok(mod.includes('const run = async () => {'), '应为具名 run，便于自递归');
assert.ok(mod.includes('return run;'), '工厂必须吐回 run');
assert.ok(mod.split('\n').length < 800, '模块超 800 行');
console.log('✓ 模块', mod.split('\n').length, '行');

console.log('\n── 自递归不许注入自身 ──');
assert.ok(!/const flushQueue = deps\.flushQueue/.test(mod), '不许把 flushQueue 当依赖注入（装配时自己还没定义）');
assert.ok(!/^\s*flushQueue\(\);/m.test(mod), '递归调用必须写成 run()');
console.log('✓ 递归走模块内 run()');

console.log('\n── deps 与装配行一一对应 ──');
const deps = [...mod.matchAll(/^ {2}const (\w+) = deps\.\1;$/gm)].map((m) => m[1]);
const asm = mLines.find((l) => /(^|\s)(scope\.)?flushQueue\s*=\s*createFlushQueue\(\{/.test(l));
assert.ok(asm, '找不到装配行');
const missing = deps.filter((d) => !new RegExp(`\\b${d}\\b`).test(asm));
assert.deepStrictEqual(missing, [], `装配行漏传：${missing.join(', ')}`);
console.log(`✓ ${deps.length} 个依赖全部传入`);

console.log('\n── 跨调用 let 走 get/set ──');
for (const n of ['flushQueueAgain', 'flushingQueue']) {
  assert.ok(new RegExp(`get${n[0].toUpperCase()}${n.slice(1)}: \\(\\) => ${n}`).test(asm), `${n} 必须有 getter`);
  assert.ok(new RegExp(`set${n[0].toUpperCase()}${n.slice(1)}: \\(v\\) => \\{ ${n} = v; \\}`).test(asm), `${n} 必须有 setter`);
  assert.ok(!new RegExp(`\\b${n}\\b`).test(mod.replace(new RegExp(`get${n[0].toUpperCase()}${n.slice(1)}|set${n[0].toUpperCase()}${n.slice(1)}`, 'g'), '')), `${n} 不许再以裸名出现`);
}
console.log('✓ flushQueueAgain / flushingQueue 都成对注入');

console.log('\n✓ 第 155 刀直测通过：flushQueue 已搬出，自递归与跨调用 let 都按规矩处理');