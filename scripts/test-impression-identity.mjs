/**
 * 印象修复的离线验证：从 bridge.js 里「原样切出」函数体，配 stub 跑真实逻辑。
 *
 * 为什么这样测：appendMemoryV2 / formatMemoryV2 是 main() 闭包内的函数，
 * 无法 import。手抄一份再测等于测抄写，不是测线上代码。这里按行切出来、
 * 只补上它依赖的几个外部符号，跑的就是即将上线的同一份实现。
 */
import assert from 'node:assert/strict';
import { createMemoryDomain } from '../src/memory/memory-domain.js';
import { createMemoryAffect } from '../src/memory/memory-affect.js';
import { normalizeTraits, renderTraitLine } from '../src/impression-trait.js';
import { bridgeSource, cutFunction } from './lib/bridge-source.mjs';

const SRC = bridgeSource().split('\n').map((l) => l.replace(/\r$/, ''));

/** 按大括号配平切出 `function name(...) { ... }`。
 *  【2026-12-19】拆分后这些函数搬进 src/*.js 的工厂里（2 空格缩进），
 *  旧实现「找同缩进的收尾行」会在函数体内的 2 空格 `}`（如 if 块收尾）提前截断，
 *  把工厂尾部的 `return {...}; }` 一起带出来 → new Function 语法错。改用配平。 */
function sliceFn(name) {
  const text = cutFunction(SRC.join('\n'), name, 'function');
  if (!text) throw new Error(`找不到函数 ${name}`);
  // 拆分后函数在工厂里读 `scope.xxx`（工厂参数表里就是这些依赖）；这里剥掉前缀，
  // 让它们落到 new Function 的形参上（getMemoryDomain / normalizeTraits 等）。
  return text.replace(/^\s*export\s+/, '').replace(/\bscope\./g, '');
}

const body = [
  'void redactKnownTokensOnly; void truncateText; void memoryStrength; void reinforceMemory; void memoryStage; void saveSocialV2State;',
  sliceFn('lookupMemberUid'),
  sliceFn('topImpressions'),
  sliceFn('formatMemoryV2'),
  sliceFn('appendMemoryV2'),
  'return { lookupMemberUid, topImpressions, formatMemoryV2, appendMemoryV2 };'
].join('\n');

// 2026-12-11 C9 补丁：formatMemoryV2 多了情绪偏置依赖（memoryAffect），appendMemoryV2 已外移到
// memory-domain.js（bridge 里只剩薄包装 → getMemoryDomain）。这里把这两个符号补进来，
// 选择器用真实模块、appendMemoryV2 走真实的 createMemoryDomain —— 测的仍是线上那份实现。
const memoryAffect = createMemoryAffect({ cfg: {}, log: () => {} });
let domain = null;
const R = {
  cfg: {},
  redactKnownTokensOnly: (s) => String(s ?? ''),
  truncateText: (s, n) => String(s ?? '').slice(0, n),
  memoryStrength: (item) => Number(item?.strength ?? 1),
  resolveForgetConfig: () => ({ enabled: true, topicHalfLifeMs: 6 * 3600e3, impressionHalfLifeMs: 7 * 86400e3, reinforceOnAppend: 0.5 })
};

const factory = new Function(
  'cfg', 'redactKnownTokensOnly', 'truncateText', 'memoryStrength', 'reinforceMemory',
  'memoryStage', 'saveSocialV2State', 'resolveForgetConfig', 'FORGET_DEFAULTS', 'memoryAffect', 'getMemoryDomain', 'normalizeTraits', 'renderTraitLine', body
);

const { lookupMemberUid, topImpressions, formatMemoryV2, appendMemoryV2 } = factory(
  R.cfg,
  R.redactKnownTokensOnly,
  R.truncateText,
  R.memoryStrength,
  () => false,                                               // reinforceMemory
  () => 'clear',                                             // memoryStage
  () => {},                                                  // saveSocialV2State
  R.resolveForgetConfig,
  { enabled: true },
  memoryAffect,
  () => domain,
  normalizeTraits,
  renderTraitLine
);

domain = createMemoryDomain({
  affectOf: () => null,
  cfg: R.cfg,
  decayTopics: () => false,
  inferTopicExpiry: () => 0,
  lookupMemberUid,
  memoryStrength: R.memoryStrength,
  redactKnownTokensOnly: R.redactKnownTokensOnly,
  reinforceMemory: () => false,
  resolveForgetConfig: R.resolveForgetConfig,
  saveSocialV2State: () => {},
  topicImportance: () => 1,
  topicLabel: () => '',
  topicSimilarity: () => 0,
  truncateText: R.truncateText
});

let pass = 0;
function ok(label, fn) {
  try { fn(); console.log('  ✅', label); pass += 1; }
  catch (e) { console.log('  ❌', label, '→', e.message); process.exitCode = 1; }
}

const mkState = () => ({
  memberImpressions: {},
  recentMessages: [
    { sender: '大肥鱼', userId: '1064818262', isSelf: false },
    { sender: '萌物小宝（有问题找叶）', userId: '3992027604', isSelf: false },
    { sender: '小吉', userId: '999', isSelf: true }
  ]
});

console.log('\n— 尾号反查 —');
ok('能按昵称找到 QQ 号', () => {
  const st = mkState();
  assert.equal(lookupMemberUid(st, '大肥鱼'), '1064818262');
});
ok('找自己的消息不算（isSelf 跳过）', () => {
  assert.equal(lookupMemberUid(mkState(), '小吉'), '');
});
ok('查不到返回空串', () => {
  assert.equal(lookupMemberUid(mkState(), '查无此人'), '');
});
ok('同名取最近说话的那个', () => {
  const st = mkState();
  st.recentMessages.push({ sender: '大肥鱼', userId: '7777777', isSelf: false });
  assert.equal(lookupMemberUid(st, '大肥鱼'), '7777777');
});

console.log('\n— 写入时绑定尾号 —');
ok('首次记印象会带上 uid', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '爱开玩笑', { target: '大肥鱼' });
  assert.equal(st.memberImpressions['大肥鱼'].uid, '<qq-id>');
});
ok('查不到尾号时也能建条目（只是没 uid）', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '没见过面', { target: '路人' });
  assert.equal(st.memberImpressions['路人'].uid, undefined);
  assert.equal(st.memberImpressions['路人'].traits.length, 1);
});

console.log('\n— 改名迁移（核心修复）—');
ok('同一个人改名后，旧印象跟着走、不分裂成两条', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '爱拿锅碗的梗逗人', { target: '萌物小宝（有问题找叶）' });
  // 他改名叫「小宝」
  st.recentMessages = [{ sender: '小宝', userId: '3992027604', isSelf: false }];
  appendMemoryV2(st, 'memberImpression', '会提醒我定闹钟', { target: '小宝' });
  assert.equal(Object.keys(st.memberImpressions).length, 1, '应只剩一条');
  assert.ok(st.memberImpressions['小宝'], '新名字下有条目');
  assert.ok(!st.memberImpressions['萌物小宝（有问题找叶）'], '旧名字已被清掉');
  assert.equal(st.memberImpressions['小宝'].traits.length, 2, '两条印象都保留');
  assert.equal(st.memberImpressions['小宝'].interactionCount, 2, '互动次数累计');
});
ok('不同的人同名不会互相吞（uid 不同）', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '甲', { target: '大肥鱼' });
  st.recentMessages = [{ sender: '大肥鱼', userId: '5555555', isSelf: false }];
  appendMemoryV2(st, 'memberImpression', '乙', { target: '大肥鱼' });
  // 同名会覆盖（写的是同一个 key），但 uid 应更新为最新的那个人
  assert.equal(st.memberImpressions['大肥鱼'].uid, '5555555');
});

console.log('\n— 排序：挤出的是「最久没联系」而不是「最早记住」—');
ok('topImpressions 按 lastSeenAt 升序、取最近 N', () => {
  const im = {
    early: { lastSeenAt: 100 },       // 最早记住，但一直有联系
    dead: { lastSeenAt: 10 },         // 很久没联系
    mid: { lastSeenAt: 50 }
  };
  const picked = topImpressions(im, 2).map(([k]) => k);
  assert.deepEqual(picked.sort(), ['early', 'mid'], '应挤掉 dead');
});
ok('超过 10 条时，最早的没有被饿死（只要还在联系）', () => {
  const im = {};
  for (let i = 0; i < 12; i += 1) im['p' + i] = { lastSeenAt: i * 100 };
  im.p0.lastSeenAt = 99999;  // p0 是第一个记的，但最近还在联系
  const picked = topImpressions(im, 10).map(([k]) => k);
  assert.ok(picked.includes('p0'), 'p0 应留在注入清单里');
  assert.ok(!picked.includes('p1'), 'p1 最久没联系，应被挤出');
});

console.log('\n— 渲染 —');
ok('有 uid 的显示尾号，没有的不显示', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '爱开玩笑', { target: '大肥鱼' });
  appendMemoryV2(st, 'memberImpression', '没见过面', { target: '路人' });
  const text = formatMemoryV2(st, null);
  assert.match(text, /大肥鱼（#8262）/);
  assert.match(text, /- 路人：/, '没有 uid 的老式条目照常显示');
  assert.doesNotMatch(text, /路人（#/);
});
ok('空库不渲染印象区块', () => {
  assert.doesNotMatch(formatMemoryV2(mkState(), null), /对群友的印象/);
});

console.log('\n— C10 印象带证据（2026-12-11）—');
ok('新印象是 { text, evidence, at, conf }，默认 conf=2', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '爱开玩笑', { target: '大肥鱼' });
  const t = st.memberImpressions['大肥鱼'].traits[0];
  assert.equal(t.text, '爱开玩笑');
  assert.equal(t.evidence, '');
  assert.equal(t.conf, 2, '对话中直接记下 = 默认置信 2');
  assert.ok(Number(t.at) > 0, '要记下时间');
});
ok('带 evidence 写入 → 置信度升到 3，证据留下', () => {
  const st = mkState();
  appendMemoryV2(st, 'memberImpression', '爱拿锅碗的梗逗人', { target: '大肥鱼', evidence: '“锅里有啥也没报”' });
  const t = st.memberImpressions['大肥鱼'].traits[0];
  assert.equal(t.conf, 3);
  assert.equal(t.evidence, '“锅里有啥也没报”');
});
ok('旧字符串 traits 自动迁移为 { text, evidence:"", conf:3 }', () => {
  const st = mkState();
  st.memberImpressions['老群友'] = { traits: ['旧印象一', '旧印象二'], lastSeenAt: 12345, interactionCount: 1 };
  appendMemoryV2(st, 'memberImpression', '新印象', { target: '老群友' });
  const traits = st.memberImpressions['老群友'].traits;
  assert.equal(traits.length, 3);
  assert.equal(traits[0].text, '旧印象一');
  assert.equal(traits[0].conf, 3, '旧串按高置信迁移，注入行为不变');
  assert.equal(traits[0].evidence, '');
  assert.equal(traits[0].at, 12345, '沿用原落库时间');
});
ok('conf<2 的印象留在库里但不注入', () => {
  const st = mkState();
  st.memberImpressions['大肥鱼'] = {
    traits: [{ text: '只是我猜的', evidence: '', at: 1, conf: 1 }, { text: '确实爱笑', evidence: '', at: 2, conf: 2 }],
    interactionCount: 3
  };
  const text = formatMemoryV2(st, null);
  assert.doesNotMatch(text, /只是我猜的/, '低置信条目不得进提示词');
  assert.match(text, /确实爱笑/);
});
ok('注入正文（每人）不超过 60 字', () => {
  const st = mkState();
  // 每条自身 ≤50 字（TRAIT_TEXT_MAX），三条拼起来超过 60，才验到渲染层截断。
  const traits = [1, 2, 3].map((i) => ({ text: `第${i}条${'很长'.repeat(20)}`, evidence: '', at: i, conf: 3 }));
  st.memberImpressions['大肥鱼'] = { traits, interactionCount: 3 };
  const line = formatMemoryV2(st, null).split('\n').find((l) => l.includes('大肥鱼'));
  const body = line.slice(line.indexOf('：') + 1, line.indexOf('（互动'));
  assert.ok(body.length <= 60, `正文应 ≤60 字，实得 ${body.length}`);
  assert.match(body, /…$/, '截断要有省略号');
});

console.log(`\n通过 ${pass} 项${process.exitCode ? '，有失败' : '，全部通过'}`);
