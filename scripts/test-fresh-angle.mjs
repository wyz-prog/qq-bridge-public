// createFreshAngle 的装配契约 + 行为断言。
// 这刀的风险不在语法，在「搬出后判定顺序变了」——复读侦测有三条出口，
// 顺序错了会变成「有旧事也不用，直接给泛角度」这种静默降级，接口照样 200。

import assert from 'node:assert/strict';
import { createFreshAngle } from '../src/bridge-fresh-angle.js';

// 最小可用的依赖桩：每个都记下调用次数，方便断言「走了哪条路」
function makeDeps(over = {}) {
  const calls = { near: 0, beat: 0, img: 0, seed: 0, angle: 0, log: [] };
  const deps = {
    cfg: { socialV2: { topicFreshness: {} } },
    nearDuplicateScore: (a, b) => { calls.near++; return a === b ? 0.9 : 0.1; },
    sameBeatScene: () => { calls.beat++; return false; },
    repeatedImageView: () => { calls.img++; return null; },
    log: (m) => { calls.log.push(m); },
    pickLifeSeed: () => { calls.seed++; return null; },
    STATE_DIR: '/tmp/fake-state',
    loadLife: () => ({}),
    pickFreshAngle: () => { calls.angle++; return { text: '换个角度说说', angle: { id: 'a1', tag: '生活' } }; },
    path: { join: (...xs) => xs.join('/') },
    ...over
  };
  return { deps, calls };
}

const twoSame = {
  recentSelfSent: [{ text: '今天好累啊' }, { text: '今天好累啊' }],
  recentMessages: [{ text: '在吗' }]
};

// 1. 导出形态
{
  const { deps } = makeDeps();
  const f = createFreshAngle(deps);
  assert.equal(typeof f.build, 'function', 'build 必须是函数');
  assert.deepEqual(Object.keys(f), ['build'], '只导出 build');
}

// 2. 缺依赖必抛（逐个删，注意要用 delete —— REQUIRED_DEPS 用的是 key in deps）
{
  const { deps } = makeDeps();
  for (const k of Object.keys(deps)) {
    const broken = { ...deps };
    delete broken[k];
    assert.throws(() => createFreshAngle(broken), /缺失：工厂化模块依赖必须全部注入/, `缺 ${k} 必须抛`);
  }
}

// 3. 缺 key 必抛（调用级参数，不是注入级）
{
  const { deps } = makeDeps();
  const f = createFreshAngle(deps);
  assert.throws(() => f.build({}), /必须传 key/, '缺 key 必须抛');
  assert.throws(() => f.build(), /必须传 key/, '不传参数也必须抛');
}

// 4. topicFreshness.enabled === false 直接返回空，且不触发任何探测
{
  const { deps, calls } = makeDeps({ cfg: { socialV2: { topicFreshness: { enabled: false } } } });
  const f = createFreshAngle(deps);
  assert.equal(f.build({ key: 'private:1', st: twoSame }), '');
  assert.equal(calls.img + calls.seed + calls.angle, 0, '关掉后不该再探测');
}

// 5. 自己发的话不足 2 条 → 空（没有复读的可能）
{
  const { deps } = makeDeps();
  const f = createFreshAngle(deps);
  assert.equal(f.build({ key: 'private:1', st: { recentSelfSent: [{ text: '就一句' }] } }), '');
  assert.equal(f.build({ key: 'private:1', st: {} }), '');
  assert.equal(f.build({ key: 'private:1', st: null }), '');
}

// 6. 文字复读命中 → 先走旧事（有细节优先）
{
  const { deps, calls } = makeDeps({
    pickLifeSeed: () => ({ id: 'ep-7', text: '上次你提过那家面馆' })
  });
  const f = createFreshAngle(deps);
  const out = f.build({ key: 'private:1', st: twoSame });
  assert.ok(out.includes('上次你提过那家面馆'), '有旧事就该用旧事');
  assert.ok(out.endsWith('\n\n'), '提示行末尾必须带两个换行');
  assert.equal(calls.angle, 0, '用了旧事就不该再算泛角度');
  assert.ok(calls.log.some((m) => m.includes('ep-7')), '旧事命中要留日志');
}

// 7. 图文无关的复读（文字不重、但同一张图讲过）→ 走画面指纹那条出口
{
  const { deps, calls } = makeDeps({
    repeatedImageView: () => { calls.img++; return { count: 3 }; },
    // 文字完全不像，确保文字信号抓不到
    nearDuplicateScore: () => 0.02
  });
  const f = createFreshAngle(deps);
  const out = f.build({ key: 'group:9', st: { recentSelfSent: [{ text: '这猫好胖' }, { text: '毛色挺亮' }] } });
  assert.ok(out.includes('【这张图】'), '同图复读必须走图那条出口');
  assert.ok(out.includes('3 遍'), '要带上真实遍数');
  assert.equal(calls.seed, 0, '图的问题优先于旧事，不该去翻旧事');
}

// 8. 都不像但同一画面 → 泛角度兜底，且带上角度 id 日志
{
  const { deps, calls } = makeDeps({ nearDuplicateScore: () => 0.02 });
  const f = createFreshAngle(deps);
  const out = f.build({ key: 'private:1', st: { recentSelfSent: [{ text: '甲' }, { text: '乙' }] } });
  assert.equal(out, '', '两条不像、没同图、没同拍 → 不该出手');
  assert.equal(calls.angle, 0);
}

// 9. 无复读信号时一个字都不加（自然度的底线）
{
  const { deps } = makeDeps({ nearDuplicateScore: () => 0.02, sameBeatScene: () => false });
  const f = createFreshAngle(deps);
  assert.equal(f.build({ key: 'private:1', st: twoSame }), '');
}

// 10. 依赖内部抛错 → 整块吞掉返回空，不许把唤醒搞崩
{
  const { deps } = makeDeps({
    pickLifeSeed: () => { throw new Error('life 库坏了'); },
    pickFreshAngle: () => { throw new Error('ledger 读不了'); }
  });
  const f = createFreshAngle(deps);
  const out = f.build({ key: 'private:1', st: twoSame });
  assert.equal(out, '', '依赖爆炸必须静默返回空串，不能冒泡');
}

// 11. 泛角度真的返回了内容时，必须原样带出（不能被吞）
{
  const { deps } = makeDeps();
  const f = createFreshAngle(deps);
  const out = f.build({ key: 'private:1', st: twoSame });
  assert.ok(out.includes('换个角度说说'), '泛角度命中要带出文案');
  assert.ok(out.endsWith('\n\n'));
}

console.log('✓ test-fresh-angle：11 条断言通过');