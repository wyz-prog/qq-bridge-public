// 控制台情绪聚合端点（GET /api/console/emotion）核心行为测试（2026-12-14，第四十三刀）
//
// 为什么值得测：这个端点 290 多行、13 个 try/catch 各自兜底，写错全是「面板某格悄悄变成 —」，
// 而健康检查看不出来。这里只守最要紧的三条主流程：
//   ① 旧账（emotion_legacy / emotion.json）坏了，不能把整页打成 500——新账 moodV2 是独立账；
//   ② top3Source 必须如实反映「这仨数是从哪本账读的」，否则又回到 2026-11-24 那次
//      「顶上显示 100、卡片显示 50」的口径打架；
//   ③ mood 表在但空着，要回落旧账，不能给一张空榜。
// 边界用例（outreach / 缓存 / 亲密度分项 / peerObserved）在 test-emotion-console-edges.mjs。
import assert from 'node:assert/strict';
import { createEmotionConsoleRoutes } from '../src/console-routes/console-routes-emotion-console.js';
import { mk } from './emotion-console-fixture.mjs';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await ok('接线形态：一个 handler、ctx 单参', () => {
  const routes = createEmotionConsoleRoutes({});
  assert.equal(Object.keys(routes).length, 1);
  assert.equal(routes['GET /api/console/emotion'].length, 1);
});

await ok('账本全坏也不打成 500：返回空结构，新账独立', async () => {
  const o = mk({ backendReady: false, peopleThrows: true });
  await o.run();
  const b = o.last().body;
  assert.equal(o.last().status, 200);
  assert.deepEqual(b.emotions, {});
  assert.deepEqual(b.sorted, []);
  assert.deepEqual(b.top3, []);
  assert.equal(b.top3Source, 'legacy');
  assert.deepEqual(b.outreach, []);
  assert.deepEqual(b.history, []);
});

await ok('旧账兜底：top3 按值降序取前三、history 取最近 14 条并反序', async () => {
  const history = Array.from({ length: 20 }, (_, i) => ({ i }));
  const o = mk({
    self: { emotions: { 平静: 10, 满足: 30, 累: 20, 好奇: 5 }, history },
  });
  await o.run();
  const b = o.last().body;
  assert.deepEqual(b.top3, [{ key: '满足', val: 30 }, { key: '累', val: 20 }, { key: '平静', val: 10 }]);
  assert.equal(b.top3Source, 'legacy');
  assert.equal(b.history.length, 14);
  assert.equal(b.history[0].i, 19, 'history 应反序（最新在前）');
  assert.equal(b.history[13].i, 6);
});

await ok('新账有数就用新账：top3 转 Number 并降序，top3Source=mood', async () => {
  const o = mk({
    self: { emotions: { 旧账高的: 100 } },
    selfQuery: (q) => (q.action === 'mood' ? { mood: { emotions: { 满足: '50', 好奇: '70', 累: '20' }, updatedAt: Date.now() } } : {}),
  });
  await o.run();
  const b = o.last().body;
  assert.equal(b.top3Source, 'mood');
  assert.deepEqual(b.top3, [{ key: '好奇', val: 70 }, { key: '满足', val: 50 }, { key: '累', val: 20 }]);
  assert.equal(typeof b.top3[0].val, 'number');
});

await ok('mood 表存在但为空 → 回落到旧账（不能显示空榜）', async () => {
  const o = mk({
    self: { emotions: { 平静: 9 } },
    selfQuery: (q) => (q.action === 'mood' ? { mood: { emotions: {}, updatedAt: 5 } } : {}),
  });
  await o.run();
  assert.equal(o.last().body.top3Source, 'legacy');
  assert.deepEqual(o.last().body.top3, [{ key: '平静', val: 9 }]);
});

console.log(`\n${pass} passed`);