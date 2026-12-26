// 判据：注册即 disposer + 逆序清 + 幂等（照 dsh-world runtime.js）
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const modUrl = pathToFileURL(`${ROOT}/src/disposer-registry.js`).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

let lib;
await check('R0 模块可加载', async () => {
  lib = await import(modUrl);
  assert(typeof lib.register === 'function', '无 register');
});

await check('R1 逆序执行：C → B → A', () => {
  lib.resetForTest();
  const order = [];
  lib.register('A', () => order.push('A'));
  lib.register('B', () => order.push('B'));
  lib.register('C', () => order.push('C'));
  const r = lib.disposeAllSync();
  assert(order.join(',') === 'C,B,A', `顺序错误：${order.join(',')}`);
  assert(r.count === 3, `count 错误：${r.count}`);
});

await check('R2 幂等：第二次不重复执行', () => {
  lib.resetForTest();
  let n = 0;
  lib.register('once', () => { n += 1; });
  lib.disposeAllSync();
  const second = lib.disposeAllSync();
  assert(n === 1, `执行了 ${n} 次`);
  assert(second.skipped === true, '第二次未标记 skipped');
});

await check('R3 单个 disposer 抛错不影响其余', () => {
  lib.resetForTest();
  const order = [];
  lib.register('bad', () => { throw new Error('boom'); });
  lib.register('good', () => order.push('good'));
  const r = lib.disposeAllSync();
  assert(order.includes('good'), 'good 未执行');
  assert(r.errors.length === 1 && r.errors[0].name === 'bad', '错误未收集');
  assert(r.ok === false, 'ok 应为 false');
});

await check('R4 unregister 生效', () => {
  lib.resetForTest();
  let n = 0;
  const off = lib.register('x', () => { n += 1; });
  off();
  assert(lib.size() === 0, '清单未移除');
  lib.disposeAllSync();
  assert(n === 0, '已注销的 disposer 仍执行');
});

await check('R5 启动失败即 stop：异常路径清空清单', () => {
  lib.resetForTest();
  let n = 0;
  lib.register('cleanup', () => { n += 1; });
  try { throw new Error('startup failure'); }
  catch { lib.disposeAllSync(); }
  assert(n === 1 && lib.size() === 0, `清理失败：n=${n} size=${lib.size()}`);
});

await check('R6 bridge SIGINT/SIGTERM 收尾接入 disposeAllSync', () => {
  const src = bridgeSource();
  const sigint = src.slice(src.indexOf("process.on('SIGINT'"), src.indexOf("process.on('SIGINT'") + 300);
  const sigterm = src.slice(src.indexOf("process.on('SIGTERM'"), src.indexOf("process.on('SIGTERM'") + 300);
  assert(/disposeAllSync/.test(sigint), 'SIGINT 段未接入');
  assert(/disposeAllSync/.test(sigterm), 'SIGTERM 段未接入');
});

let pass = 0;
for (const [name, ok, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? '  :: ' + err : ''}`);
  if (ok) pass += 1;
}
console.log(`\n${pass}/${results.length} PASS`);
if (pass !== results.length) process.exitCode = 1;
