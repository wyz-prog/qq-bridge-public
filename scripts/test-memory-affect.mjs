// scripts/test-memory-affect.mjs —— C9 判据：记忆带情绪标签 + 召回按当前情绪做有界偏置
//
// 判据分三层：
//   1. 纯函数层：指纹要减基线、重合度要有界、偏置不能超过 weight。
//   2. 选择器层：不偏置时结果必须与"取最近 N 条"逐项相同（老数据零变化）；
//      偏置时只能换掉"基础分本来就接近"的那几条，且日程类豁免。
//   3. 接线层：memory-domain 写入真的落 affect 字段；bridge 只保留薄接线。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
let pass = 0;
let fail = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log(`  PASS ${name}`); } catch (e) { fail += 1; console.log(`  FAIL ${name}: ${e.message}`); }
}
async function okAsync(name, fn) {
  try { await fn(); pass += 1; console.log(`  PASS ${name}`); } catch (e) { fail += 1; console.log(`  FAIL ${name}: ${e.message}`); }
}

const A = await import(pathToFileURL(join(src, 'memory/memory-affect.js')).href);
const { createMemoryDomain } = await import(pathToFileURL(join(src, 'memory/memory-domain.js')).href);
const E = await import(pathToFileURL(join(src, 'emotion/emotion-lib.js')).href);
const bridge = readFileSync(join(src, 'bridge.js'), 'utf8');
const BASE = E.resolveEmotionConfig({}).baseline;

/** 造一条情绪记录：默认全在基线上（没有任何情绪），over 里给绝对 0..100 值。 */
function recOf(over = {}) {
  return { emotions: { ...BASE, ...over }, updatedAt: 0, lastEventAt: 0, lastCauseByKey: {} };
}

console.log('--- 1. 纯函数层 ---');
ok('P1 模块导出齐全', () => {
  for (const fn of ['affectFingerprint', 'affectTag', 'affectSimilarity', 'affectBias', 'selectByAffect', 'resolveAffectBiasConfig', 'createMemoryAffect']) {
    assert.equal(typeof A[fn], 'function', `${fn} 缺失`);
  }
});

ok('P2 指纹必须减基线（否则每条记忆都"很开心"）', () => {
  const flat = A.affectFingerprint(BASE, BASE);
  assert.equal(flat.length, 12);
  assert.deepEqual(flat, new Array(12).fill(0), '全在基线时应全 0');
  const v = A.affectFingerprint({ ...BASE, joy: 65 }, BASE);
  assert.equal(v[E.EMOTION_KEYS.indexOf('joy')], 0.2, 'joy +20 → 0.2');
});

ok('P3 死区：小于 0.03 的偏差当噪声丢掉', () => {
  const v = A.affectFingerprint({ ...BASE, anger: BASE.anger + 2 }, BASE);
  assert.equal(v[E.EMOTION_KEYS.indexOf('anger')], 0);
});

ok('P4 情绪标签：基线上不生成（不写垃圾字段）', () => {
  assert.equal(A.affectTag(null, null), null);
  assert.equal(A.affectTag(recOf(), E.resolveEmotionConfig({})), null);
  const t = A.affectTag(recOf({ anger: 70 }), E.resolveEmotionConfig({}));
  assert.ok(t && t.v.length === 12);
  assert.equal(t.k, 'anger');
  assert.ok(t.i > 0 && t.i <= 100);
});

ok('P5 重合度：同调=1 / 反向=0 / 缺标签=0.5', () => {
  const a = { v: new Array(12).fill(0) };
  a.v[1] = 0.4;
  const same = { v: a.v.slice() };
  const opp = { v: a.v.map((x) => -x) };
  assert.equal(A.affectSimilarity(a, same), 1);
  assert.equal(A.affectSimilarity(a, opp), 0);
  assert.equal(A.affectSimilarity(undefined, a), 0.5);
  assert.equal(A.affectSimilarity({ v: new Array(12).fill(0) }, { v: new Array(12).fill(0) }), 0.5, '两边都没情绪算中立');
});

ok('P6 偏置有界：|bias| ≤ weight，重合度 0.5 时恰好 0', () => {
  assert.equal(A.affectBias(0.5, 0.15), 0);
  assert.equal(A.affectBias(1, 0.15), 0.15);
  assert.equal(A.affectBias(0, 0.15), -0.15);
  for (const s of [0, 0.13, 0.5, 0.77, 1]) assert.ok(Math.abs(A.affectBias(s, 0.15)) <= 0.15 + 1e-9);
});

ok('P7 配置：默认 shadow、权重被夹到 0.15 以内', () => {
  const d = A.resolveAffectBiasConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.mode, 'shadow', '默认影子模式');
  assert.equal(d.agendaExempt, true);
  assert.equal(A.resolveAffectBiasConfig({ socialV2: { memory: { affectBias: { weight: 9 } } } }).weight, 0.15);
  assert.equal(A.resolveAffectBiasConfig({ socialV2: { memory: { affectBias: { enabled: false } } } }).enabled, false);
  assert.equal(A.resolveAffectBiasConfig({ socialV2: { memory: { affectBias: { mode: 'active' } } } }).mode, 'active');
});

console.log('--- 2. 选择器层 ---');
const CONF = { enabled: true, mode: 'active', weight: 0.15, agendaExempt: true, logDedupeMs: 0 };

ok('S1 没有标签时，结果与"取最近 N 条"逐项相同（老数据零变化）', () => {
  const list = Array.from({ length: 12 }, (_, i) => ({ text: `t${i}` }));
  const snap = A.affectFingerprint(recOf({ anger: 70 }).emotions, BASE);
  const out = A.selectByAffect(list, (x) => x.affect, { v: snap }, CONF, 8);
  assert.deepEqual(out.map((x) => x.text), list.slice(-8).map((x) => x.text));
});

ok('S2 情绪同调的老条目能挤进截断线，但只能挤掉"基础分接近"的那条', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ text: `t${i}` }));
  const snap = { v: A.affectFingerprint(recOf({ anger: 70 }).emotions, BASE) };
  list[1].affect = { v: snap.v };        // 最早的一条，和现在同调
  const out = A.selectByAffect(list, (x) => x.affect, snap, CONF, 8);
  const ids = out.map((x) => x.text);
  assert.ok(ids.includes('t1'), '同调的老条目应被拉上来');
  assert.ok(!ids.includes('t2'), '被挤掉的应是最靠近截断线的那条，而不是最新那条');
  assert.ok(ids.includes('t9'), '最新的永远不该被情绪挤掉');
  assert.equal(out.length, 8);
});

ok('S3 日程豁免：约定类话题不参与情绪偏置', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ text: `t${i}` }));
  const snap = { v: A.affectFingerprint(recOf({ anger: 70 }).emotions, BASE) };
  list[1].affect = { v: snap.v };
  const out = A.selectByAffect(list, (x) => x.affect, snap, CONF, 8, () => true);
  assert.deepEqual(out.map((x) => x.text), list.slice(-8).map((x) => x.text));
});

ok('S4 同调幅度有上限：weight=0 时完全不换位', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ text: `t${i}` }));
  const snap = { v: A.affectFingerprint(recOf({ anger: 70 }).emotions, BASE) };
  list[1].affect = { v: snap.v };
  const out = A.selectByAffect(list, (x) => x.affect, snap, { ...CONF, weight: 0 }, 8);
  assert.deepEqual(out.map((x) => x.text), list.slice(-8).map((x) => x.text));
});

console.log('--- 3. 门面层（shadow / active / 写入） ---');
function facade(cfg) {
  const logs = [];
  const m = A.createMemoryAffect({ cfg, log: (s) => logs.push(s), now: () => 1_700_000_000_000 });
  return { m, logs };
}

ok('F1 shadow：只记账，返回的仍是原排序；且日志不重复刷', () => {
  const { m, logs } = facade({ socialV2: { memory: { affectBias: { mode: 'shadow' } } } });
  const topics = Array.from({ length: 10 }, (_, i) => ({ text: `话题${i}` }));
  const snap = { v: A.affectFingerprint(recOf({ anger: 70 }).emotions, BASE) };
  topics[1].affect = { v: snap.v };
  const out = m.pickTopics(topics, topics.map((_, i) => i), recOf({ anger: 70 }), 8);
  assert.deepEqual(out.map((t) => t.text), topics.slice(-8).map((t) => t.text), 'shadow 不许改排序');
  assert.equal(logs.length, 1, '该变而未变时要留一条影子日志');
  m.pickTopics(topics, topics.map((_, i) => i), recOf({ anger: 70 }), 8);
  assert.equal(logs.length, 1, '同一结论在去重窗口内不重复写日志');
});

ok('F2 active：真的换位', () => {
  const { m } = facade({ socialV2: { memory: { affectBias: { mode: 'active' } } } });
  const topics = Array.from({ length: 10 }, (_, i) => ({ text: `话题${i}` }));
  const snap = { v: A.affectFingerprint(recOf({ anger: 70 }).emotions, BASE) };
  topics[1].affect = { v: snap.v };
  const out = m.pickTopics(topics, topics.map((_, i) => i), recOf({ anger: 70 }), 8);
  assert.ok(out.some((t) => t.text === '话题1'));
  assert.equal(out.length, 8);
});

ok('F3 当前情绪平静 / 没有情绪记录 → 不偏置也不报错', () => {
  const { m, logs } = facade({ socialV2: { memory: { affectBias: { mode: 'active' } } } });
  const topics = Array.from({ length: 10 }, (_, i) => ({ text: `话题${i}` }));
  topics[1].affect = { v: new Array(12).fill(0.5) };
  assert.deepEqual(m.pickTopics(topics, topics.map((_, i) => i), null, 8).map((t) => t.text), topics.slice(-8).map((t) => t.text));
  assert.deepEqual(m.pickTopics(topics, topics.map((_, i) => i), recOf(), 8).map((t) => t.text), topics.slice(-8).map((t) => t.text));
  assert.equal(logs.length, 0);
});

ok('F4 印象选择：不偏置时与"最近 10 条"相同', () => {
  const { m } = facade({});
  const entries = Array.from({ length: 20 }, (_, i) => [`人${i}`, { lastSeenAt: i }]);
  const out = m.pickImpressions(entries, recOf({ anger: 70 }), 10);
  assert.deepEqual(out.map((e) => e[0]), entries.slice(-10).map((e) => e[0]));
});

// 写入侧：memory-domain 必须真的把 affect 落盘（不是只在召回端会算）
function memoryDeps(overrides = {}) {
  const st = { unread: [], recentMessages: [], activeTopics: [], pendingThoughts: [], memberImpressions: {}, profile: {} };
  const deps = {
    cfg: { socialV2: {} },
    decayTopics: () => {},
    inferTopicExpiry: () => 0,
    lookupMemberUid: () => '',
    memoryStrength: () => 1,
    redactKnownTokensOnly: (s) => String(s ?? ''),
    reinforceMemory: () => {},
    resolveForgetConfig: () => ({ enabled: false }),
    saveSocialV2State: () => {},
    topicImportance: () => 1,
    topicLabel: () => '',
    topicSimilarity: () => 1,
    truncateText: (s, n) => String(s ?? '').slice(0, n),
    ...overrides
  };
  return { deps, st };
}

await okAsync('W1 写入话题时落 affect 字段，重新提起会刷新', async () => {
  const tagA = { v: new Array(12).fill(0), k: 'anger', i: 30, at: 1 };
  let cur = tagA;
  const { deps, st } = memoryDeps({ affectOf: () => cur });
  const m = createMemoryDomain(deps);
  m.appendMemoryV2(st, 'activeTopic', '明天八点开锅', {});
  assert.deepEqual(st.activeTopics[0].affect, tagA, '新话题应带上写入时的情绪');
  const tagB = { v: new Array(12).fill(0), k: 'joy', i: 20, at: 2 };
  cur = tagB;
  m.appendMemoryV2(st, 'activeTopic', '明天八点开锅', {});
  assert.deepEqual(st.activeTopics[0].affect, tagB, '同一件事被重新提起 = 用现在的情绪再记一遍');
});

await okAsync('W2 写入印象时落 affect；拿不到情绪时沿用旧的不抹掉', async () => {
  let cur = { v: new Array(12).fill(0), k: 'joy', i: 20, at: 3 };
  const { deps, st } = memoryDeps({ affectOf: () => cur });
  const m = createMemoryDomain(deps);
  m.appendMemoryV2(st, 'memberImpression', '爱玩梗', { target: '老王' });
  assert.equal(st.memberImpressions['老王'].affect.k, 'joy');
  cur = null;
  m.appendMemoryV2(st, 'memberImpression', '爱熬夜', { target: '老王' });
  assert.equal(st.memberImpressions['老王'].affect.k, 'joy', '拿不到情绪时不许把旧标签抹掉');
});

await okAsync('W3 没有 affectOf 依赖（老装配）时不崩、也不多写字段', async () => {
  const { deps, st } = memoryDeps();
  const m = createMemoryDomain(deps);
  m.appendMemoryV2(st, 'activeTopic', '随便聊聊', {});
  assert.equal(st.activeTopics.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(st.activeTopics[0], 'affect'), false);
});

console.log('--- 4. 接线层（bridge 只保留薄接线） ---');
// 2026-12-27 修（陈旧断言）：这四条原来钉在 src/bridge.js 上。301a065d「搬家切片 src-顶层」
// 之后 affect 的接线已经整体搬到 bridge-stage-02 / bridge-memory-format，bridge.js 里
// 一个 Affect 字样都不剩 —— 测试于是常红，而它又没登记进 coverage 清单，没人发现。
// 现在改为钉「当前真实接线位置」，并且反过来断言 bridge.js 不许再长回来。
ok('B1 装配层引入新模块、业务落在独立文件，bridge.js 里不留实现', () => {
  const stage = readFileSync(join(src, 'bridge-stage-02.js'), 'utf8');
  const fmt = readFileSync(join(src, 'bridge-memory-format.js'), 'utf8');
  assert.match(stage, /import \{ createMemoryAffect \} from '\.\/memory\/memory-affect\.js';/);
  assert.match(stage, /const memoryAffect = createMemoryAffect\(\{ cfg/);
  assert.match(fmt, /function formatMemoryV2\(st, fcfg, affectRec\)/);
  assert.match(fmt, /memoryAffect\.pickTopics\(topics, \[\.\.\.keep\]/);
  assert.match(fmt, /memoryAffect\.pickImpressions\(topImpressions\(impressions, 20\)/);
  assert.equal(/memoryAffect/.test(bridge), false, 'bridge.js 里不许再出现 memoryAffect（搬迁成果）');
});

ok('B2 会话状态带上自己的 key（写入端要靠它取当前情绪）', () => {
  const stateMod = readFileSync(join(src, 'bridge-get-social-v2-state.js'), 'utf8');
  assert.match(stateMod, /st\.key = key;/);
});

// 2026-12-27（coverage 棘轮）：遗忘曲线「开启」这条分支从没被测过 —— 测试默认 resolveForgetConfig
// 返回 {enabled:false}，于是衰减式清理（decayTopics）那一行等于写在纸上。
// 这行要是不走，开着遗忘曲线的机器上话题就退化成 24h 硬删，等于配置项白设。
ok('W4 遗忘曲线开启时话题走 decayTopics 衰减清理，未开启时走 24h 硬删', () => {
  const calls = [];
  const { deps, st } = memoryDeps({
    resolveForgetConfig: () => ({ enabled: true }),
    decayTopics: (topics, fc) => { calls.push({ n: topics.length, enabled: fc.enabled }); }
  });
  st.activeTopics = [{ text: '旧话题', lastMentionAt: 1 }];
  createMemoryDomain(deps).appendMemoryV2(st, 'note', '随手一句', {});
  assert.deepEqual(calls, [{ n: 1, enabled: true }], 'enabled 时必须调一次 decayTopics 并透传配置');

  const off = memoryDeps({
    resolveForgetConfig: () => ({ enabled: false }),
    decayTopics: () => { throw new Error('未开启时不许走衰减'); }
  });
  off.st.activeTopics = [
    { text: '今天刚提过', lastMentionAt: Date.now() - 1000 },
    { text: '两天前的老话题', lastMentionAt: Date.now() - 2 * 24 * 60 * 60 * 1000 }
  ];
  createMemoryDomain(off.deps).appendMemoryV2(off.st, 'note', '随手一句', {});
  assert.deepEqual(off.st.activeTopics.map((t) => t.text), ['今天刚提过'], '未开启时只留 24h 内的');
});

console.log(`\nRESULT ${pass}/${pass + fail} PASS`);
if (fail) process.exit(1);
