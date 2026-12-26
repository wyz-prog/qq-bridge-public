/**
 * 判据：动态召回策略（学习 krutziy/dsh-memory 的可测量公式）。
 * 门禁要求：反向用例（脏数据/缺字段/非数组/边界）+ 既有机制不变 + 幂等。
 */
import assert from 'node:assert/strict';
import {
  REHEARSAL_WEIGHT, ageDays, freshness, requiredScore,
  effectiveRehearsal, rehearsalBoost, evaluateHit, rankHits,
} from './journal-recall-policy.mjs';
import { rankFactsByQuery, extractFacts } from './journal-facts-view.mjs';

let pass = 0;
const t = (name, fn) => {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + ' :: ' + e.message); process.exitCode = 1; }
};

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const D = 86400000;

// ---- ① 动态门槛：越久越严格 ----
t('freshness：新鲜≈1，随年龄衰减，分层 τ 越大衰减越慢', () => {
  assert.ok(freshness(0, 7) > 0.99);
  assert.ok(freshness(7, 7) < 0.4 && freshness(7, 7) > 0.3); // exp(-1)
  assert.ok(freshness(30, 365) > freshness(30, 7), '长期片段更抗遗忘');
});

t('requiredScore：越久门槛越高，clamp 在 [base, max]', () => {
  const fresh = requiredScore({ baseMinScore: 0.42, strictness: 0.35, freshness: 1, maxRequired: 0.9 });
  const stale = requiredScore({ baseMinScore: 0.42, strictness: 0.35, freshness: 0, maxRequired: 0.9 });
  assert.ok(Math.abs(fresh - 0.42) < 1e-9, '新鲜 = base');
  assert.ok(Math.abs(stale - 0.77) < 1e-9, '陈旧 = base + strict');
  const capped = requiredScore({ baseMinScore: 0.42, strictness: 5, freshness: 0, maxRequired: 0.9 });
  assert.equal(capped, 0.9, '不能超过 maxRequired');
});

t('核心行为：同样的 sim，老记忆被门槛挡掉、新记忆通过', () => {
  const base = { score: 0.6, importance: 0.5, confidence: 0.5, accessEvents: [] };
  const fresh = evaluateHit({ ...base, anchorTs: NOW - 1 * D, level: 0 }, {}, NOW);
  const old = evaluateHit({ ...base, anchorTs: NOW - 60 * D, level: 0 }, {}, NOW);
  assert.equal(fresh.relevanceGatePassed, true, '1 天前 sim=0.6 应通过');
  assert.equal(old.relevanceGatePassed, false, '60 天前 sim=0.6 应被越久越严的门槛挡掉');
});

// ---- ② 复述分类 A-E：A 曝光不强化（本项目最看重的一条）----
t('A 被动曝光只记 exposureCount，不计入 boost', () => {
  const exposure = [{ kind: 'A', at: NOW }, { kind: 'A', at: NOW - 1000 }];
  const r = effectiveRehearsal(exposure, NOW, {});
  assert.equal(r.hits, 0, 'A 类复述权重为 0，不产生 boost');
  assert.equal(r.exposureCount, 2, '但要计数，供观测曝光/主动比');
  assert.equal(rehearsalBoost(r.hits), 0);
});

t('B/C/D/E 按权重强化，D 确认 > C 自然复述 > B 检索，E 纠正也计入', () => {
  const one = (kind) => effectiveRehearsal([{ kind, at: NOW }], NOW, {}).hits;
  assert.equal(one('B'), 1.0);
  assert.equal(one('C'), 1.5);
  assert.equal(one('D'), 2.0);
  assert.equal(one('E'), 1.0);
  assert.equal(REHEARSAL_WEIGHT.A, 0);
});

t('防自我循环：掺入大量 A 曝光不改变排序分', () => {
  const base = { score: 0.7, importance: 0.5, confidence: 0.5, anchorTs: NOW - 3 * D };
  const withoutA = evaluateHit({ ...base, accessEvents: [{ kind: 'B', at: NOW }] }, {}, NOW);
  const withA = evaluateHit({ ...base, accessEvents: [{ kind: 'B', at: NOW }, ...Array.from({ length: 50 }, (_, i) => ({ kind: 'A', at: NOW - i }))] }, {}, NOW);
  assert.equal(withA.rankScore, withoutA.rankScore, 'A 曝光不能抬高 rank，否则就是自我强化死循环');
  assert.equal(withA.exposureCount, 50, 'A 曝光全部计数供观测，但不参与 boost');
});

t('补偿项可抵消时间惩罚：高重要 + 常复述让老记忆重新通过', () => {
  const old = { score: 0.6, anchorTs: NOW - 60 * D, level: 0, confidence: 0.5 };
  const plain = evaluateHit({ ...old, importance: 0.5, accessEvents: [] }, {}, NOW);
  const boosted = evaluateHit({
    ...old, importance: 1.0,
    accessEvents: Array.from({ length: 10 }, (_, i) => ({ kind: 'D', at: NOW - i * D })),
  }, {}, NOW);
  assert.equal(plain.relevanceGatePassed, false);
  assert.equal(boosted.relevanceGatePassed, true, '重要性 + 有效复述应把老记忆拉回门槛内');
});

t('rankHits：按 rankScore 降序，pass/dropped 分区', () => {
  const hits = [
    { score: 0.5, anchorTs: NOW, importance: 0.5, confidence: 0.5 },
    { score: 0.9, anchorTs: NOW, importance: 0.5, confidence: 0.5 },
    { score: 0.1, anchorTs: NOW - 90 * D, importance: 0.5, confidence: 0.5 },
  ];
  const { pass, dropped } = rankHits(hits, {}, NOW);
  assert.equal(pass.length, 2);
  assert.equal(dropped.length, 1);
  assert.ok(pass[0].score >= pass[1].score, 'pass 内按 rank 降序');
});

// ---- ③ 待复核标记 ----
t('needsReview：说法有变的事实带待复核标记，稳定事实不带', () => {
  const e = (text, daysAgo) => ({ text, who: 'self', source: 'home', ts: NOW - daysAgo * D });
  const facts = extractFacts([
    e('她的正式名字是小吉', 1), e('她的正式名字是小吉呀', 5),
    e('老大喜欢喝冰美式', 1),
  ], { now: NOW });
  const diverged = facts.find((f) => f.text.includes('小吉'));
  const stable = facts.find((f) => f.text.includes('冰美式'));
  assert.equal(diverged.needsReview, true);
  assert.equal(diverged.confidence, 0.5, '说法有变降置信度');
  assert.equal(stable.needsReview, false);
  assert.equal(stable.confidence, 0.7);
});

// ---- 反向用例：脏数据不崩 ----
t('反向：ageDays 对缺字段/坏值返回 0，不抛错', () => {
  assert.equal(ageDays(NOW, {}), 0);
  assert.equal(ageDays(NOW, { anchorTs: 'bad' }), 0);
  assert.equal(ageDays('bad', { anchorTs: NOW }), 0);
});

t('反向：effectiveRehearsal 非数组/脏 kind/坏 at 不崩', () => {
  assert.deepEqual(effectiveRehearsal(null, NOW, {}), { hits: 0, exposureCount: 0 });
  assert.equal(effectiveRehearsal([{ kind: 'X', at: NOW }, { kind: 'B', at: 'bad' }, null], NOW, {}).hits, 0);
});

t('反向：evaluateHit / rankHits / rankFactsByQuery 脏入参不崩', () => {
  assert.ok(evaluateHit({}, {}, NOW));
  assert.deepEqual(rankHits(null, {}, NOW), { pass: [], dropped: [] });
  assert.deepEqual(rankFactsByQuery(null, 'x', { now: NOW }), { pass: [], dropped: [] });
});

t('幂等：同输入两次调用逐字一致', () => {
  const hits = [{ score: 0.6, anchorTs: NOW - 3 * D, importance: 0.8, confidence: 0.7, accessEvents: [{ kind: 'C', at: NOW }] }];
  assert.equal(JSON.stringify(rankHits(hits, {}, NOW)), JSON.stringify(rankHits(hits, {}, NOW)));
});

console.log(`\n${pass} passed`);
