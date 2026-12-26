/**
 * 判据：事实视图（从事情流水提炼事实，对齐 mem0 的四项差距补齐）。
 * 门禁要求：记忆类改动必须有反向用例（脏数据/缺字段/非数组/空库/缺索引/幂等/既有机制不变）。
 */
import assert from 'node:assert/strict';
import {
  bigrams, similarity, factText, readEntries, extractFacts, queryFacts, renderFacts, isActiveAt,
} from './journal-facts-view.mjs';
import { memScopeOf, dedupKey, renderJournalSection } from './shared-journal.mjs';

let pass = 0;
const t = (name, fn) => {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + ' :: ' + e.message); process.exitCode = 1; }
};

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const D = 24 * 60 * 60 * 1000;
const e = (text, who, source, daysAgo, extra = {}) => ({ text, who, source, ts: NOW - daysAgo * D, ...extra });

// ---- 分词与相似度 ----
t('bigrams：中文二分词，单字退化', () => {
  assert.deepEqual(bigrams('我喜欢吃辣'), ['我喜', '喜欢', '欢吃', '吃辣']);
  assert.deepEqual(bigrams('辣'), ['辣']);
  assert.deepEqual(bigrams(''), []);
  assert.deepEqual(bigrams(null), []);
});

t('similarity：相同=1，无关=0，近似>0.6', () => {
  assert.equal(similarity('老大喜欢吃辣', '老大喜欢吃辣'), 1);
  assert.equal(similarity('吃辣', '开车'), 0);
  assert.ok(similarity('老大早上起不来', '老大早上起不来呀') > 0.6);
});

// ---- ① 存原文→存事实：同一件事反复陈述聚成一条 ----
t('聚类：同 who 同一件事多次提及 → 一条候选，mentions 累加', () => {
  const rows = [
    e('老大喜欢喝冰美式', 'partner', 'qq', 1),
    e('老大喜欢喝冰美式', 'partner', 'wechat', 2),
    e('老大喜欢喝冰美式', 'partner', 'home', 3),
  ];
  const facts = extractFacts(rows, { now: NOW });
  const hit = facts.find((f) => f.text.includes('冰美式'));
  assert.ok(hit, '应提炼出事实候选');
  assert.equal(hit.mentions, 3);
  assert.equal(hit.actor, 'user');
});

t('跨窗口聚合：不同 source 也是同一件事（run 不参与身份）', () => {
  const facts = extractFacts([
    e('她的正式名字是小吉', 'self', 'qq', 1),
    e('她的正式名字是小吉', 'self', 'home', 2),
  ], { now: NOW });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].actor, 'agent');
});

// ---- ② 时序有效性 ----
t('时序：validFrom=最早、lastSeen=最近、代表句取最新说法', () => {
  const facts = extractFacts([
    e('用的是智谱画图', 'self', 'home', 5),
    e('用的是智谱画图', 'self', 'home', 1),
  ], { now: NOW });
  const f = facts[0];
  assert.equal(f.validFrom, NOW - 5 * D);
  assert.equal(f.lastSeen, NOW - 1 * D);
  assert.equal(f.staleDays, 1);
  assert.equal(f.stale, false);
});

t('时序：超过 staleDays 标旧（>24h 不做默认陈旧，阈值可配）', () => {
  const facts = extractFacts([e('老大前几天感冒了', 'partner', 'qq', 20)], { now: NOW, staleDays: 14 });
  assert.equal(facts[0].stale, true);
  assert.ok(facts[0].staleDays >= 20);
});

// ---- ③ 按需查询 ----
t('query：子串命中代表句/变体，大小写不敏感', () => {
  const facts = extractFacts([
    e('老大有一张百炼抵扣金', 'partner', 'qq', 1),
    e('老大喜欢喝冰美式', 'partner', 'qq', 1),
  ], { now: NOW });
  assert.equal(queryFacts(facts, '百炼').length, 1);
  assert.equal(queryFacts(facts, 'BAILIAN').length, 0);
  assert.equal(queryFacts(facts, '冰美式')[0].text.includes('冰美式'), true);
});

t('query：空查询返回 topN，不报错', () => {
  const facts = extractFacts([e('甲', 'self', 'qq', 1), e('乙', 'self', 'qq', 1)], { now: NOW });
  assert.ok(queryFacts(facts, '', { topN: 1 }).length <= 1);
});

// ---- ④ 冲突标记（只标记不裁决，新的在前）----
t('冲突：同一件事的表述变体 → divergent=true，variants 新的在前，不自动覆盖', () => {
  const facts = extractFacts([
    e('她的正式名字是小吉', 'self', 'qq', 1),
    e('她的正式名字是小吉呀', 'self', 'home', 5),
  ], { now: NOW });
  const hit = facts.find((f) => f.text.includes('小吉'));
  assert.ok(hit);
  assert.equal(hit.divergent, true);
  assert.ok(hit.variants[0].ts > hit.variants[1].ts, '新说法必须在前');
  assert.ok(hit.variants.some((v) => v.text.includes('小吉呀')), '旧说法保留，不丢弃');
});

// ---- 反向用例：真实数据教训——表情/短碎片不进事实候选 ----
t('反向：剥掉表情/动作标签后再聚类，闲聊短句不是事实', () => {
  assert.equal(factText('继续[QQ表情:害羞][QQ表情:害羞]'), '继续');
  assert.equal(factText('今晚折腾你[表情:呲牙]'), '今晚折腾你');
  assert.equal(factText('  好  good  '), '好 good');
  // 带不同表情的短闲聊被清理后变短，应被 MIN_FACT_LEN 过滤，不聚成事实
  const junk = [
    e('继续[QQ表情:害羞]', 'partner', 'qq', 1),
    e('继续哦[QQ表情:害羞]', 'partner', 'qq', 2),
    e('像这样[表情:亲亲]', 'partner', 'qq', 3),
  ];
  assert.deepEqual(extractFacts(junk, { now: NOW }), []);
  // 纯 emoji/符号串即便长度≥6 也不进
  const emoji = [
    e('🐛🐛🐛🐛🐛🐛', 'partner', 'qq', 1),
    e('知道🐛🐛🐛🐛🐛', 'partner', 'qq', 2),
    e('！！！！！！', 'partner', 'qq', 3),
  ];
  assert.deepEqual(extractFacts(emoji, { now: NOW }), []);
});

t('反向：语义互斥但字面不像 → 不强行并成一簇（边界：字符串启发式抓不到语义冲突）', () => {
  const facts = extractFacts([
    e('她的正式名字是小吉', 'self', 'qq', 1),
    e('她的正式名字叫小鲸鲸', 'self', 'home', 5),
  ], { now: NOW });
  assert.equal(facts.length, 2, '两种说法字面差太远，保持两条独立候选，不假装合并');
  assert.ok(facts.every((f) => f.divergent === false), '不应误标 divergent');
});

// ---- 反向用例：脏数据不崩、旧机制不变 ----
t('反向：非数组 / 空 / null 入参返回 []，不抛错', () => {
  assert.deepEqual(extractFacts(null, { now: NOW }), []);
  assert.deepEqual(extractFacts([], { now: NOW }), []);
  assert.deepEqual(extractFacts('not-array', { now: NOW }), []);
  assert.deepEqual(queryFacts(null, 'x'), []);
  assert.equal(renderFacts(null).includes('0 条候选'), true);
});

t('反向：脏行（缺 text / 缺 ts / 非对象 / 空白文本）跳过不崩', () => {
  const rows = [null, {}, { text: '   ' }, { text: '这是一条有效事实', ts: 'bad', who: 'self', source: 'qq' }, 'string'];
  const facts = extractFacts(rows, { now: NOW });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].text, '这是一条有效事实');
  assert.ok(facts[0].lastSeen > 0, '脏 ts 用 now 兜底，不是 NaN');
});

t('反向：未知 who → unknown 维度，不误判成 user/agent', () => {
  // 文本须 ≥MIN_FACT_LEN，否则被短碎片过滤，facts[0] 不存在——那是过滤逻辑生效，不是 bug
  const facts = extractFacts([e('这是一条正式的事实', 'other', 'qq', 1)], { now: NOW });
  assert.equal(facts[0].actor, 'unknown');
  assert.equal(memScopeOf({}).actor, 'unknown');
});

t('反向：缺索引/缺分片时 readEntries 降级，不抛错', () => {
  const rows = readEntries({ includeCold: true, hotPath: 'Z:/NONEXIST/hot.jsonl', coldDir: 'Z:/NONEXIST', indexPath: 'Z:/NONEXIST/index.json' });
  assert.deepEqual(rows, []);
});

t('既有机制不变：dedupKey / renderJournalSection / memScopeOf 逐字行为保持', () => {
  const x = e('老大喜欢喝冰美式', 'partner', 'qq', 1);
  assert.equal(typeof dedupKey(x), 'string');
  assert.match(dedupKey(x), /^qq\|/);
  assert.equal(typeof renderJournalSection([x]), 'string');
  assert.equal(memScopeOf(x).actor, 'user');
});

t('幂等：同输入两次提炼结果逐字一致', () => {
  const rows = [
    e('老大喜欢喝冰美式', 'partner', 'qq', 1),
    e('名字是小吉', 'self', 'home', 2),
    e('名字叫小鲸鲸', 'self', 'home', 5),
  ];
  const a = JSON.stringify(extractFacts(rows, { now: NOW }));
  const b = JSON.stringify(extractFacts(rows, { now: NOW }));
  assert.equal(a, b);
});

// ---- ⑨ 时序双轴 valid_from / invalid_at / isActiveAt ----
t('时序双轴：valid_from=生效起点、invalidAt=null（未被推翻）、effectiveUntil=软失效边界', () => {
  const f = extractFacts([e('老大喜欢喝冰美式', 'partner', 'qq', 5)], { now: NOW, staleDays: 14 })[0];
  assert.equal(f.valid_from, f.validFrom);
  assert.equal(f.invalidAt, null, '未显式推翻则为 null，不虚构失效事件');
  assert.equal(f.effectiveUntil, f.lastSeen + 14 * D);
});

t('isActiveAt：生效后、软失效前为 true；失效后为 false', () => {
  const f = extractFacts([e('老大的新电脑配置', 'partner', 'qq', 5)], { now: NOW, staleDays: 14 })[0];
  assert.equal(isActiveAt(f, f.validFrom + 1000), true);
  assert.equal(isActiveAt(f, f.effectiveUntil + 1000), false, '越过软失效边界应判无效');
  assert.equal(isActiveAt(f, f.validFrom - 1000), false, '生效前无效');
});

t('isActiveAt：显式 invalidAt 之后失效，之前有效', () => {
  const f = extractFacts([e('老大换了新的手机号', 'partner', 'qq', 5)], { now: NOW, staleDays: 999 })[0];
  f.invalidAt = f.validFrom + 10 * D;
  assert.equal(isActiveAt(f, f.validFrom + 9 * D), true);
  assert.equal(isActiveAt(f, f.validFrom + 11 * D), false);
});

t('反向：isActiveAt 对脏数据返回 false，不抛错', () => {
  assert.equal(isActiveAt(null), false);
  assert.equal(isActiveAt({}, NOW), false);
  assert.equal(isActiveAt({ validFrom: 'bad', effectiveUntil: 'bad' }, NOW), false);
});

t('queryFacts asOf：只返回该时点有效的事实', () => {
  const facts = extractFacts([
    e('老大喜欢喝冰美式', 'partner', 'qq', 5),
    e('老大的旧电脑配置', 'partner', 'qq', 40),
  ], { now: NOW, staleDays: 14 });
  // at 落在「冰美式」有效区间（validFrom=NOW-5D，soft-expire=NOW+9D）内；
  // 「旧电脑」validFrom=NOW-40D、soft-expire=NOW-26D，此时已失效 → 应被过滤
  const at = NOW - 3 * D;
  const hit = queryFacts(facts, '老大', { asOf: at });
  assert.ok(hit.length >= 1, '冰美式在该时点有效，应命中');
  assert.ok(hit.every((f) => isActiveAt(f, at)), 'asOf 结果必须全在该时点有效');
  assert.ok(!hit.some((f) => f.text.includes('旧电脑')), '已失效的旧事实应被 asOf 过滤');
});

console.log(`\n${pass} passed`);
