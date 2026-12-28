// 控制台情绪聚合端点的边界与变异用例（2026-12-14，第四十三刀 · 下半）
//
// 与 test-emotion-console-routes.mjs 分开的理由：上半守主流程（账选哪本、500 不 500），
// 这半守的是「每个字段到底有没有被如实透出」——变异体全死在这里，主流程用例杀不掉它们。
// 桩共用 emotion-console-fixture.mjs，不重复写第二份 deps。
import assert from 'node:assert/strict';
import { mk } from './emotion-console-fixture.mjs';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await ok('outreach：无 lastInboundAt 的 ageMin 为 null 且排最后；>1440 分钟标 stale', async () => {
  const now = Date.now();
  const o = mk({
    self: {
      outreachByPeer: {
        a: { lastInboundAt: now - 10 * 60000 },
        b: {},                                    // 从没来过消息
        c: { lastInboundAt: now - 2000 * 60000 }, // 超过一天
        d: { lastInboundAt: now - 30 * 60000 },
      },
    },
  });
  await o.run();
  const list = o.last().body.outreach;
  assert.deepEqual(list.map((x) => x.peer), ['a', 'd', 'c', 'b']);
  assert.equal(list[0].ageMin, 10);
  assert.equal(list[1].stale, false);
  assert.equal(list[2].stale, true);
  assert.equal(list[3].ageMin, null);
});

await ok('outreach 的 lastOutboundAt / coldStreak 原样透出', async () => {
  const o = mk({ self: { outreachByPeer: { a: { lastInboundAt: Date.now() - 60000, lastOutboundAt: 777, coldStreak: 3 } } } });
  await o.run();
  const x = o.last().body.outreach[0];
  assert.equal(x.lastOutboundAt, 777);
  assert.equal(x.coldStreak, 3);
});

await ok('peerResidual：60 秒内命缓存、不读盘', async () => {
  const o = mk({ cache: { at: Date.now(), data: [{ qq: '1', name: 'cached', emotions: [{ key: '喜', level: 1 }] }] } });
  await o.run();
  const b = o.last().body;
  assert.equal(b.peerResidual[0].name, 'cached');
  assert.equal(o.reads.some((p) => p.includes('peer-emotion-state')), false, '缓存命中时不该读文件');
});

await ok('peerResidual：缓存过期则读盘并按 level 截断 + 写回缓存', async () => {
  const o = mk({
    cache: { at: 1, data: [] },
    files: {
      'peer-emotion-state.json': JSON.stringify({
        peers: { 42: { lastAt: Date.now() - 60000, emotions: { 喜: { peak: 0.9, halfLifeMs: 3600000, rebounds: 2 } } } },
      }),
    },
    projectLevel: () => 0.8,
  });
  await o.run();
  const b = o.last().body;
  assert.equal(b.peerResidual.length, 1);
  assert.equal(b.peerResidual[0].qq, '42');
  assert.equal(b.peerResidual[0].emotions[0].level, 0.8);
  assert.equal(b.peerResidual[0].emotions[0].peak, 0.9);
  assert.ok(o.cacheNow().at > 1, '拿到数据后应写回缓存');
  assert.equal(b.peerResidualAt, o.cacheNow().at);
});

await ok('peerResidual：余温 <0.5 视为已散，不进列表', async () => {
  const o = mk({
    cache: { at: 1, data: [] },
    files: { 'peer-emotion-state.json': JSON.stringify({ peers: { 7: { emotions: { 怒: { peak: 1 } } } } }) },
    projectLevel: () => 0.49,
  });
  await o.run();
  assert.deepEqual(o.last().body.peerResidual, []);
});

await ok('余温正好 0.5 仍然显示（阈值是 >= 0.5，不是 >）', async () => {
  const o = mk({
    cache: { at: 1, data: [] },
    files: { 'peer-emotion-state.json': JSON.stringify({ peers: { 7: { emotions: { 喜: { peak: 0.5 } } } } }) },
    projectLevel: () => 0.5,
  });
  await o.run();
  assert.equal(o.last().body.peerResidual.length, 1, '0.5 应保留');
  assert.equal(o.last().body.peerResidual[0].emotions[0].level, 0.5);
});

await ok('peerResidual：名字优先取 people 表，取不到回落 qq', async () => {
  const base = {
    cache: { at: 1, data: [] },
    files: { 'peer-emotion-state.json': JSON.stringify({ peers: { 42: { emotions: { 喜: { peak: 1 } } } } }) },
    projectLevel: () => 0.8,
  };
  const named = mk({ ...base, people: [{ qq: '42', name: '阿花' }] });
  await named.run();
  assert.equal(named.last().body.peerResidual[0].name, '阿花');

  const anon = mk({ ...base, people: [] });
  await anon.run();
  assert.equal(anon.last().body.peerResidual[0].name, '42');
});

await ok('最近触动跳过 peer_emotion（那是「读到别人的心情」，不是她被触动）', async () => {
  const o = mk({
    selfQuery: (q) => (q.action === 'events'
      ? { events: [{ type: 'peer_emotion', at: 111 }, { type: 'comfort', at: 222, cause: '被哄' }] }
      : {}),
  });
  await o.run();
  const b = o.last().body;
  assert.equal(b.lastEventAt, 222);
  assert.equal(b.lastEventType, 'comfort');
  assert.equal(b.lastCause, '被哄');
});

await ok('没有新账事件时回落到旧账的 lastEvent*', async () => {
  const o = mk({ self: { lastEventAt: 999, lastEventType: 'praise', lastCause: '被夸' } });
  await o.run();
  const b = o.last().body;
  assert.equal(b.lastEventAt, 999);
  assert.equal(b.lastEventType, 'praise');
});

await ok('peerObserved 透出 qq 与 deltas 三维（0 值要保留成 0，不能变空）', async () => {
  const o = mk({
    peerEvents: [{ at: 1, qq: '123', deltas: { key: '称赞', intensity: 0.7, valence: -0.3, arousal: 0, polarity: '负' } }],
  });
  await o.run();
  const x = o.last().body.peerObserved[0];
  assert.equal(x.qq, '123');
  assert.equal(x.key, '称赞');
  assert.equal(x.intensity, 0.7);
  assert.equal(x.valence, -0.3);
  assert.equal(x.arousal, 0);
  assert.equal(x.polarity, '负');
});

// 亲密度那块的可视化分数是六个分项相加（peerTalk/selfTalk/affinity/impression/owner/cold）。
// 只有让「合计」正好压在档上，任一分项被判成 0 才会让 gated 翻转——否则断言恒真、变异必存活。
await ok('intimacy：六个分项加起来正好压在档上 → gated=false，少一分就变 true', async () => {
  const o = mk({
    conversations: new Map([['private:5', { displayName: '阿五' }]]),
    intimacyDetail: { parts: { peerTalk: 1, selfTalk: 2, affinity: 3, impression: 4, owner: 0, cold: 6 }, score: 16 },
    intimacyCurrent: 16,
  });
  await o.run();
  const row = o.last().body.intimacy[0];
  assert.equal(row.key, 'private:5');
  assert.equal(row.name, '阿五');
  assert.equal(row.target, 16);
  assert.equal(row.score, 16);
  assert.equal(row.gated, false, '合计 16 不应被判成被压档（16<16 为 false）');
  assert.equal(row.close, false, 'close 档阈值默认 78');
});

await ok('intimacy：六个分项逐个单独发力都能被看见（少算任一分项，gated 就翻）', async () => {
  // 每个分项单独为 1、其余为 0、score 为 0：正确实现下 ungated=1 → gated=true。
  // 任一分项的 `|| 0` 被改成 `&& 0` 都会让合计变 0 → gated=false，断言即失败。
  for (const part of ['peerTalk', 'selfTalk', 'affinity', 'impression', 'owner', 'cold']) {
    const parts = { peerTalk: 0, selfTalk: 0, affinity: 0, impression: 0, owner: 0, cold: 0, [part]: 1 };
    const o = mk({
      conversations: new Map([['private:1', {}]]),
      intimacyDetail: { parts, score: 0 },
      intimacyCurrent: 0,
    });
    await o.run();
    assert.equal(o.last().body.intimacy[0].gated, true, `${part} 那一分丢了`);
  }
});

await ok('intimacy：只统计 private: 会话，群会话不进亲密度表', async () => {
  const o = mk({
    conversations: new Map([['group:9', { displayName: '群' }], ['private:5', { displayName: '阿五' }]]),
    intimacyDetail: { parts: {}, score: 0 },
  });
  await o.run();
  assert.deepEqual(o.last().body.intimacy.map((r) => r.key), ['private:5']);
});

await ok('affinity 行带 lastSeen / lastTouch：lastTouch 缺失时才回落 lastSeen', async () => {
  const o = mk({
    affinityPeople: { 'grp::alice': { score: 5, lastTouch: 55 }, 'grp::bob': { score: 1, lastSeen: 66 } },
    displayOf: () => 3,
  });
  await o.run();
  const rows = o.last().body.affinity;
  const alice = rows.find((r) => r.sender === 'alice');
  const bob = rows.find((r) => r.sender === 'bob');
  assert.equal(alice.lastTouch, 55);
  assert.equal(alice.lastSeen, 55, '没有 lastSeen 时回落到 lastTouch');
  assert.equal(bob.lastTouch, 0);
  assert.equal(bob.lastSeen, 66);
  assert.equal(alice.key, 'grp');
});

// owner=0 时上限是 80（不是 100）。这一格只有让合计越过 80 才测得出：
// 合计 90 时正确实现截到 80（gated=false，85 没被压），`>` 写成 `>=` 上限变 100 → 85<90 被判压档。
await ok('intimacy：owner=0 的上限是 80——合计 90 会截到 80，档位判定跟着它走', async () => {
  const o = mk({
    conversations: new Map([['private:8', {}]]),
    intimacyDetail: { parts: { peerTalk: 90, owner: 0 }, score: 85 },
    intimacyCurrent: 85,
  });
  await o.run();
  const row = o.last().body.intimacy[0];
  assert.equal(row.score, 85);
  assert.equal(row.gated, false, '上限 80 时 85 不该被判成被压档');
});

// 五轴快照里这一格现在的口径是「base 缺省 5」：base 为 0 时回落 5（0 被当没填），
// 所以 base 0 + dyn 2 应得 7。这条守的是这格的口径本身（`||` 写成 `&&` 会变成 2）。
// 注意：base=0 究竟该算 0 还是算没填，是产品口径问题，不是这里能定的；测试只钉住现状。
await ok('affinity 的轴快照：base=0 按「没填」回落 5，得 7（写成 && 会变 2）', async () => {
  const o = mk({
    affinityPeople: { 'grp::a': { score: 1 } },
    displayOf: () => 0,
    axes: { axes: { trust: { base: 0, dyn: 2 } } },
  });
  await o.run();
  const row = o.last().body.affinity[0];
  assert.equal(row.axes.trust, 7, 'base 0 回落 5 → 5+2=7');
});

// 流水里真账（type=target）要排在前面，其余按时间倒序跟在后面。
await ok('affinityHistory：真账优先、其余按时间倒序，且不能把真账重复算两遍', async () => {
  const lines = [
    { type: 'target', id: 't1' },
    { type: 'target', id: 't2' },
    { type: 'other', id: 'o1' },
  ].map((x) => JSON.stringify(x)).join('\n');
  const o = mk({ files: { 'affinity-history.jsonl': lines } });
  await o.run();
  assert.deepEqual(o.last().body.affinityHistory.map((x) => x.id), ['t2', 't1', 'o1']);
});

console.log(`\n${pass} passed`);