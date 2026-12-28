// 第三阶段判据：main() 装配入口收敛到 bootstrap.installAll（对标 dsh-world apply(ctx,config)）
// 同时修复 identityGuard/lateNote 未在 SERVICES 清单登记、register 静默失败的 bug。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bs = await import(pathToFileURL(join(root, 'src', 'bootstrap.js')).href);
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

console.log('--- 清单完整性 ---');
const MUST = ['atomicWriteSync', 'rawConfig', 'faults', 'stateTx', 'quoteData', 'turnGate',
  'outboundShape', 'deliveryQueue', 'disposerRegistry', 'identityGuard', 'lateNote'];
ok('S1 SERVICES 覆盖全部 11 个服务（含 identityGuard/lateNote）', () => {
  for (const n of MUST) assert.ok(bs.SERVICES[n], `缺服务 ${n}`);
});
ok('S2 register identityGuard/lateNote 不再静默失败', () => {
  assert.equal(bs.register('identityGuard', { x: 1 }), true);
  assert.equal(bs.register('lateNote', { y: 2 }), true);
  assert.equal(bs.registeredList().includes('identityGuard'), true);
});

console.log('--- 统一装配入口 ---');
ok('C1 导出 installAll 统一入口', () => assert.equal(typeof bs.installAll, 'function'));
ok('C2 installAll 幂等：首次登记后重复调用不新增', () => {
  const instances = { faults: {}, stateTx: {}, deliveryQueue: {}, quoteData: {}, turnGate: {},
    outboundShape: {}, identityGuard: {}, lateNote: {} };
  bs.installAll(instances);
  const afterFirst = bs.registeredList().length;
  bs.installAll(instances);
  const afterSecond = bs.registeredList().length;
  assert.equal(afterSecond, afterFirst, '第二次 installAll 不应新增登记');
});
ok('C3 installAll 忽略未在清单的服务名（防御）', () => {
  assert.doesNotThrow(() => bs.installAll({ notAService: {} }));
});

console.log('--- 拓扑排序 ---');
ok('T1 依赖者排在依赖之后（stateTx 在 atomicWriteSync 后）', () => {
  const o = bs.bootOrder();
  assert.ok(o.indexOf('stateTx') > o.indexOf('atomicWriteSync'));
  assert.ok(o.indexOf('outboundShape') > o.indexOf('quoteData'));
  assert.ok(o.indexOf('deliveryQueue') > o.indexOf('stateTx'));
});

console.log('--- 接入点 ---');
// 拆分后装配入口落在 stage-17（runStage17 内 scope.bootstrap.installAll），不再回读 bridge.js 单体。
const bridge = readFileSync(join(root, 'src', 'bridge.js'), 'utf8');
const stage17 = readFileSync(join(root, 'src', 'bridge-stage-17.js'), 'utf8');
const allSrc = [bridge, stage17].join('\n');
ok('A1 main() 用 installAll 统一装配', () => assert.match(allSrc, /bootstrap\.installAll\(/));
ok('A2 main() 不再逐条 register 服务', () => {
  const found = allSrc.match(/bootstrap\.register\('(faults|stateTx|deliveryQueue|quoteData|turnGate|outboundShape|identityGuard|lateNote)'/g) || [];
  assert.ok(found.length === 0, `仍有 ${found.length} 条逐条 register`);
});

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
