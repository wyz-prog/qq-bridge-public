// 工厂化模块自测：装配契约（缺依赖必须抛错、函数必须齐全）+ 可纯测的行为。
import assert from 'node:assert/strict';
import { createRepeatWake } from '../src/bridge-repeat-wake.js';
import { createMemoryFlow } from '../src/bridge-memory-flow.js';
import { createQuotaProbe } from '../src/bridge-quota-probe.js';
import { createImageText } from '../src/bridge-image-text.js';
import { createMeme } from '../src/bridge-meme.js';
import { createQuotaTier } from '../src/bridge-quota-tier.js';
import { createSession } from '../src/bridge-session.js';
import { createQuotaMonitor } from '../src/bridge-quota-monitor.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

const cases = [
  ['createRepeatWake', createRepeatWake, ['compactRepeatBlocks', 'evaluateWakeTriggerV2']],
  ['createMemoryFlow', createMemoryFlow, ['buildOwnerMemoryInjection', 'catchUpLostHistory']],
  ['createQuotaProbe', createQuotaProbe, ['applyProbeResult']],
  ['createImageText', createImageText, ['convertImagesToText']],
  ['createMeme', createMeme, ['createMemeV2']],
  ['createQuotaTier', createQuotaTier, ['probeTierOnce', 'quarantineTier']],
  ['createSession', createSession, ['ensureSession']],
  ['createQuotaMonitor', createQuotaMonitor, ['runQuotaMonitor']],
];

for (const [name, factory, fns] of cases) {
  // 空依赖必须立刻抛错，而不是带着 undefined 跑到线上才炸
  assert.throws(() => factory({}), /缺失/, `${name} 空依赖应抛错`);
  ok(`${name} 空依赖抛错`);

  assert.throws(() => factory(), /缺失/, `${name} 无参应抛错`);
  ok(`${name} 无参抛错`);

  // 注入全量依赖（值先给 undefined，只验装配不验执行）应能装配成功
  const deps = new Proxy({}, { has: () => true, get: () => undefined });
  const mod = factory(deps);
  assert.ok(mod && typeof mod === 'object', `${name} 应返回对象`);
  for (const f of fns) assert.equal(typeof mod[f], 'function', `${name}.${f} 应是函数`);
  ok(`${name} 装配成功，导出 ${fns.join('+')}`);
}

console.log(`\n✓ 工厂化装配自测通过：${n} 条断言`);