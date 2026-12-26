// 亲密度×情绪联动单测 —— node scripts/test-intimacy-emotion.mjs
import assert from 'node:assert/strict';
import {
  toneOf, buildIntimacyToneLine, applyIntimacyMood,
  backoffRatioFor, milestoneFor, intimacyEmotionCatalog, resolveIntimacyEmotionConfig
} from '../src/intimacy-emotion-lib.js';

// 1 档位归类（六档：0/8/20/36/56/78，2026-11-19 间距递增「越往后越难」）
assert.equal(toneOf(0).id, 'distant');
assert.equal(toneOf(7).id, 'distant');
assert.equal(toneOf(8).id, 'acquaintance');
assert.equal(toneOf(19).id, 'acquaintance');
assert.equal(toneOf(20).id, 'familiar');
assert.equal(toneOf(35).id, 'familiar');
assert.equal(toneOf(36).id, 'close');
assert.equal(toneOf(55).id, 'close');
assert.equal(toneOf(56).id, 'intimate');
assert.equal(toneOf(77).id, 'intimate');
assert.equal(toneOf(78).id, 'confidant');
assert.equal(toneOf(100).id, 'confidant');
assert.equal(toneOf(null).id, 'distant', '非法值回落陌生档');
console.log('ok 1 档位归类（六档）');

// 2 语气指令：六档各不同，每档覆盖四维度（话题/主动/语气/长度）
const scores = [4, 12, 28, 45, 65, 90];
const lines = scores.map((s) => buildIntimacyToneLine(s));
assert.ok(lines.every((l) => l && l.endsWith('\n\n')));
assert.equal(new Set(lines).size, 6, '六档指令互不相同');
for (const [i, line] of lines.entries()) {
  for (const dim of ['话题', '主动', '语气', '长度']) {
    assert.ok(line.includes(dim), `第${i + 1}档缺维度「${dim}」：${line.slice(0, 90)}`);
  }
}
assert.ok(lines[0].includes('礼貌距离'));
assert.ok(lines[3].includes('愿意多说'));
assert.ok(lines[5].includes('完全松弛'));
assert.ok(buildIntimacyToneLine(90, { owner: true }).includes('完全松弛'), '老大语气档生效（A方案）');
assert.equal(buildIntimacyToneLine(90, { enabled: false }), '', '开关关闭不注入');
assert.equal(buildIntimacyToneLine(null), '', '无分数不注入');
console.log('ok 2 语气分层指令（六档 × 四维度）');

// 3 跨档情绪：首次不触发；升档给正面、降档给负面；同档不重复
let st = {};
assert.equal(applyIntimacyMood(28, st), null, '首次只记档位');
assert.equal(st.__intimacyToneSeen.id, 'familiar');
const up = applyIntimacyMood(45, st);
assert.ok(up && up.from === 'familiar' && up.to === 'close');
assert.ok(up.deltas.joy > 0 && up.deltas.affection > 0 && !up.deltas.sadness, '升档只给正面');
assert.equal(applyIntimacyMood(48, st), null, '同档内波动不重复给（36-55 都属 close）');
const down = applyIntimacyMood(28, st);
assert.ok(down && down.deltas.sadness > 0 && !down.deltas.joy, '降档只给负面');
assert.equal(applyIntimacyMood(28, {}), null, '没有上次档位不给情绪');
assert.equal(applyIntimacyMood(60, {}, { owner: true }), null, '老大情绪仍豁免（A方案保留）');
console.log('ok 3 跨档情绪增量');

// 4 被冷落退避倍率：六档单调递减
const ids = ['distant', 'acquaintance', 'familiar', 'close', 'intimate', 'confidant'];
const mids = [4, 12, 28, 45, 65, 90];
const ratios = mids.map((s) => backoffRatioFor(s));
for (let i = 1; i < ratios.length; i++) {
  assert.ok(ratios[i - 1] > ratios[i], `${ids[i - 1]} 倍率应大于 ${ids[i]}：${ratios[i - 1]} vs ${ratios[i]}`);
}
assert.ok(ratios[5] < 1 && ratios[0] > 1, '最深档<1、陌生档>1');
assert.equal(backoffRatioFor(90, { owner: true }), 0.5, '老大退避恒0.5');
assert.equal(backoffRatioFor(90, { enabled: false }), 1, '关闭时中性');
console.log('ok 4 退避关系倍率（六档单调）');

// 5 里程碑：首次不记，向上跨档有心念，同档不重复
let ms = {};
assert.equal(milestoneFor(28, ms), null, '第一次观察不记');
const hit = milestoneFor(45, ms);
assert.ok(hit && hit.text && hit.motivation === 'intimacy-milestone');
assert.equal(milestoneFor(48, ms), null, '同档不重复（36-55 都属 close）');
for (const s of [8, 20, 36, 56, 78]) {
  const m = {};
  milestoneFor(0, m); // 先落在陌生档
  assert.ok(milestoneFor(s, m)?.text, `${s}分（${toneOf(s).id}）跨档应有心念`);
}
const ownerMs = {};
milestoneFor(28, ownerMs, { owner: true }); // 首次观察只记档位
assert.ok(milestoneFor(60, ownerMs, { owner: true })?.text, '老大心念生效（A方案）');
console.log('ok 5 里程碑心念（六档全覆盖）');

// 6 目录自检
const cat = intimacyEmotionCatalog();
assert.equal(cat.tiers.length, 6);
assert.deepEqual(Object.keys(cat.backoffByTone).sort(),
  ['acquaintance', 'close', 'confidant', 'distant', 'familiar', 'intimate']);
console.log('ok 6 目录');

// 7 配置解析：默认值、覆盖、钳制、单调、开关
const D = resolveIntimacyEmotionConfig(undefined);
assert.deepEqual(D.tiers.map((t) => t.min), [0, 8, 20, 36, 56, 78], '无配置走默认六档阈值');
assert.equal(D.enabled, true);
const C = resolveIntimacyEmotionConfig({ socialV2: { intimacyEmotion: {
  enabled: false,
  tiers: [{}, { min: 10 }, { min: 20 }, { min: 30 }, { min: 40 }, { min: 50 }],
  gainOnCloser: { joy: 9, affection: 999, content: -5 },
  backoffByTone: { close: 0.3, distant: 99 }
} } });
assert.equal(C.enabled, false, '开关可关');
assert.deepEqual(C.tiers.map((t) => t.min), [0, 10, 20, 30, 40, 50], '阈值可覆盖');
assert.equal(C.gainOnCloser.joy, 9);
assert.equal(C.gainOnCloser.affection, 30, '越界钳到上限30');
assert.equal(C.gainOnCloser.content, 0, '负数钳到0');
assert.equal(C.backoffByTone.close, 0.3);
assert.equal(C.backoffByTone.distant, 4, '倍率越界钳到4');
const bad = resolveIntimacyEmotionConfig({ socialV2: { intimacyEmotion: {
  tiers: [{}, { min: 50 }, { min: 10 }, { min: 10 }, { min: 10 }, { min: 10 }]
} } });
assert.deepEqual(bad.tiers.map((t) => t.min), [0, 50, 51, 52, 53, 54], '非单调阈值被修正为递增');
assert.equal(buildIntimacyToneLine(35, {}, C), '', '关闭时不注入');
assert.equal(toneOf(12, C).id, 'acquaintance', '阈值10生效：12分进点头之交档');
console.log('ok 7 配置解析与钳制');
console.log('全部通过（7 组）。');
