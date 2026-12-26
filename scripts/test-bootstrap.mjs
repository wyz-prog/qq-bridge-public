// 判据：薄装配清单（照 dsh-world index.js apply/inject 的"统一登记入口与依赖"）
// 只做只读清单，不改启动链行为。判据：清单完整 + 依赖顺序 + 无重复 + bridge 接入。
// TDD：先红，改完绿，反向验证退回必红。
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const modUrl = pathToFileURL(`${ROOT}/src/bootstrap.js`).href;
const results = [];
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function check(name, fn) {
  try { await fn(); results.push([name, true, '']); }
  catch (e) { results.push([name, false, e?.message || String(e)]); }
}

let lib;
await check('B0 模块可加载+导出', async () => {
  lib = await import(modUrl);
  assert(typeof lib.SERVICES === 'object' && !Array.isArray(lib.SERVICES), '无 SERVICES 清单');
  assert(typeof lib.register === 'function', '无 register');
  assert(typeof lib.bootOrder === 'function', '无 bootOrder');
  assert(typeof lib.dependenciesOf === 'function', '无 dependenciesOf');
});
await check('B1 清单覆盖六项新服务', async () => {
  for (const s of ['faults','quoteData','deliveryQueue','turnGate','outboundShape','stateTx','rawConfig','atomicWriteSync'])
    assert(lib.SERVICES[s], `缺服务 ${s}`);
});
await check('B2 依赖声明存在且顺序可解析', async () => {
  const order = lib.bootOrder();
  assert(Array.isArray(order) && order.length >= 8, `顺序表过短: ${JSON.stringify(order)}`);
  // stateTx 必须在 deliveryQueue 之前（队列依赖事务底座）
  assert(order.indexOf('stateTx') < order.indexOf('deliveryQueue'), '依赖顺序错：stateTx 应早于 deliveryQueue');
});
await check('B3 dependenciesOf 返回依赖数组', async () => {
  const deps = lib.dependenciesOf('deliveryQueue');
  assert(Array.isArray(deps) && deps.includes('stateTx'), `依赖解析错: ${JSON.stringify(deps)}`);
});
await check('B4 重复登记幂等', async () => {
  const a = lib.register('faults', { label: 'A' });
  const b = lib.register('faults', { label: 'B' });
  assert(a === true && b === false, `重复登记非幂等: a=${a} b=${b}`);
});
await check('B5 接入点: bridge.js import + installAll 统一装配', async () => {
  const s = bridgeSource();
  assert(/from '\.\/bootstrap\.js'/.test(s), 'bridge 未 import bootstrap');
  assert(/bootstrap\.installAll\(/.test(s), 'bridge 无 installAll 统一装配调用');
});

for (const [name, ok, err] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${err ? ' :: ' + err : ''}`);
const pass = results.filter(r => r[1]).length;
console.log(`RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
