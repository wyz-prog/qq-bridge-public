// 第 154 刀：main() 里的 checkDshOnce（142 行健康探测闭包）整段搬进 src/dsh-health-check.js
// 本刀踩到的三类坑，全部固化成断言：
//   ① 装配器立即传参会踩 main 里 later 声明的 TDZ（socialV2 / scheduleProactiveCheckV2Impl）
//   ② main 作用域 let 按值注入 → 永远拿到首次调用的旧值
//   ③ tune 补了 deps 绑定却没同步装配行 → 运行期 undefined（slangWindows）
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = process.cwd();
const main = bridgeSource();
const mod = fs.readFileSync(path.join(ROOT, 'src', 'dsh/dsh-health-check.js'), 'utf8');
const mLines = main.split('\n');

console.log('\n── 形状 ──');
assert.ok(mod.includes('export function createCheckDshOnce(deps)'), '工厂缺失');
assert.ok(/return async \(\) => \{/.test(mod), '执行函数（async 箭头）缺失');
assert.ok(mod.split('\n').length < 800, '模块超 800 行');
console.log('✓ 模块', mod.split('\n').length, '行');

console.log('\n── deps 与装配行一一对应（缺一个就是运行期 undefined）──');
const deps = [...mod.matchAll(/^ {2}const (\w+) = deps\.\1;$/gm)].map((m) => m[1]);
const asm = mLines.find((l) => l.includes('checkDshOnceImpl = createCheckDshOnce({'));
assert.ok(asm, '找不到装配行');
const missing = deps.filter((d) => !new RegExp(`\\b${d}\\b`).test(asm));
assert.deepStrictEqual(missing, [], `装配行漏传：${missing.join(', ')}`);
assert.ok(deps.length >= 35, `deps 只有 ${deps.length} 个`);
console.log(`✓ ${deps.length} 个依赖全部传进装配行`);

console.log('\n── 懒装配（防 TDZ）──');
const declIdx = mLines.findIndex((l) => l.includes('let checkDshOnceImpl = null;'));
const wrapIdx = mLines.findIndex((l) => l.includes('const checkDshOnce = (...args) => {'));
assert.ok(declIdx > 0 && wrapIdx === declIdx + 1, '必须是 let impl=null + 箭头包装，不能立即调用工厂');
assert.ok(!mLines.some((l) => /const checkDshOnce = createCheckDshOnce\(/.test(l)), '不许立即装配');
console.log('✓ 首次调用才装配，避开 socialV2 的 TDZ');

console.log('\n── main 作用域 let 不许按值注入 ──');
const fnIdx = mLines.findIndex((l) => /^async function main\(/.test(l));
const letNames = new Set();
for (let i = fnIdx; i < Math.min(fnIdx + 12000, mLines.length); i += 1) {
  const m = mLines[i].match(/^ {2}(?:let|var)\s+([A-Za-z_$][\w$]*)/);
  if (m) letNames.add(m[1]);
}
const byValue = deps.filter((d) => letNames.has(d) && new RegExp(`\\b${d}\\b`).test(asm));
assert.deepStrictEqual(byValue, [], `这些 main 内 let 被按值注入，会拿到旧值：${byValue.join(', ')}`);
console.log('✓ 无 main 内 let 被按值固定');

console.log('\n✓ 第 154 刀直测通过：checkDshOnce 已搬出且懒装配、依赖齐全、无旧值捕获');