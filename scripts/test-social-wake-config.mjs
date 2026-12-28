// 唤醒配置归一化与判定（social-wake-config.js）
//
// 这族的 bug 都是静默的：配置写反了她就永远不醒，或者一直赖着不睡。
// 所以断言写到「具体字段等于几」和「哪种情况下必须判 false」这一层。
import assert from 'node:assert/strict';
import {
  defaultWakeConfigV2, refreshDefaultWakeConfigV2, isWakeableV2, fatigueTierV2
} from '../src/social/social-wake-config.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}

const NOW = 1_800_000_000_000;
const zero = () => 0;
const one = () => 1;

console.log('\n[1] defaultWakeConfigV2：默认值就是「潜水 + 无限 + 只被 @/点名/提问叫醒」');

t('默认形态', () => {
  const d = defaultWakeConfigV2({}, NOW, zero);
  assert.equal(d.mode, 'diving');
  assert.equal(d.infinite, true);
  assert.equal(d.sleepUntil, null, '无限潜水不该写 sleepUntil');
  assert.equal(d.triggers.anyMessage, false, '潜水模式不是每条都醒');
  assert.equal(d.triggers.probability, 0);
  assert.equal(d.batchWindowMs, 8000);
  assert.equal(d.confirmedBy, 'default');
  assert.equal(d.lastWakeAt, 0);
});

t('defaultMode=active → 每条都醒', () => {
  const d = defaultWakeConfigV2({ defaultMode: 'active' }, NOW, zero);
  assert.equal(d.mode, 'active');
  assert.equal(d.triggers.anyMessage, true);
});

t('默认所有触发开关都开着（语音也开）', () => {
  const tr = defaultWakeConfigV2({}, NOW, zero).triggers;
  for (const k of ['atMention', 'nameMention', 'question', 'poke', 'voice']) assert.equal(tr[k], true, k);
  assert.deepEqual(tr.speakerIds, []);
  assert.deepEqual(tr.keywords, []);
});

t('推荐值显式关掉时要真的关', () => {
  const tr = defaultWakeConfigV2({
    recommendedAtMention: false, recommendedVoice: false, recommendedPoke: false
  }, NOW, zero).triggers;
  assert.equal(tr.atMention, false);
  assert.equal(tr.voice, false);
  assert.equal(tr.poke, false);
});

t('有限睡眠：random=0 取下界、random=1 取上界', () => {
  const cfg = { recommendedDefaultInfinite: false };
  const lo = defaultWakeConfigV2(cfg, NOW, zero);
  assert.equal(lo.infinite, false);
  assert.equal(Date.parse(lo.sleepUntil), NOW + 300000, '默认下界是 5 分钟');
  const hi = defaultWakeConfigV2(cfg, NOW, one);
  assert.equal(Date.parse(hi.sleepUntil), NOW + 7200000, '默认上界是 2 小时');
});

t('硬下界 sleepMinMs 会把随机值抬上去', () => {
  const d = defaultWakeConfigV2({ recommendedDefaultInfinite: false, sleepMinMs: 600000 }, NOW, zero);
  assert.equal(Date.parse(d.sleepUntil), NOW + 600000);
});

t('硬上界 sleepMaxMs 会把随机值压下来', () => {
  const d = defaultWakeConfigV2({ recommendedDefaultInfinite: false, sleepMaxMs: 3600000 }, NOW, one);
  assert.equal(Date.parse(d.sleepUntil), NOW + 3600000);
});

t('probability 夹在 0..1', () => {
  assert.equal(defaultWakeConfigV2({ recommendedProbability: 2 }, NOW, zero).triggers.probability, 1);
  assert.equal(defaultWakeConfigV2({ recommendedProbability: -1 }, NOW, zero).triggers.probability, 0);
  assert.equal(defaultWakeConfigV2({ recommendedProbability: 0.3 }, NOW, zero).triggers.probability, 0.3);
});

t('keywords 一律转字符串（配置里混数字不能让判定炸）', () => {
  assert.deepEqual(defaultWakeConfigV2({ recommendedKeywords: ['a', 1] }, NOW, zero).triggers.keywords, ['a', '1']);
});

t('batchWindowMs 不得小于 1 秒', () => {
  assert.equal(defaultWakeConfigV2({ batchWindowMs: 500 }, NOW, zero).batchWindowMs, 1000);
  assert.equal(defaultWakeConfigV2({ batchWindowMs: 3000 }, NOW, zero).batchWindowMs, 3000);
});

console.log('\n[2] refreshDefaultWakeConfigV2：只刷「还在用默认值」的会话');

t('AI/管理员设过的（confirmedBy≠default）一个字都不许动', () => {
  const st = { wakeConfig: { confirmedBy: 'ai', mode: 'active', infinite: true } };
  const before = JSON.stringify(st.wakeConfig);
  assert.equal(refreshDefaultWakeConfigV2(st, {}, NOW, zero), false);
  assert.equal(JSON.stringify(st.wakeConfig), before);
});

t('默认配置会被刷新到新推荐值', () => {
  const st = { wakeConfig: { confirmedBy: 'default', mode: 'active', infinite: true } };
  assert.equal(refreshDefaultWakeConfigV2(st, {}, NOW, zero), true);
  assert.equal(st.wakeConfig.mode, 'diving', '应回到当前的默认模式');
});

t('刷新时保留运行期计数（唤醒次数/最后唤醒时间/确认时间）', () => {
  const st = { wakeConfig: { confirmedBy: 'default', lastWakeAt: 111, wakeCount: 7, noActionCount: 3, confirmedAt: 222 } };
  refreshDefaultWakeConfigV2(st, {}, NOW, zero);
  assert.equal(st.wakeConfig.lastWakeAt, 111);
  assert.equal(st.wakeConfig.wakeCount, 7);
  assert.equal(st.wakeConfig.noActionCount, 3);
  assert.equal(st.wakeConfig.confirmedAt, 222);
});

t('没有 wakeConfig 的会话直接跳过', () => {
  assert.equal(refreshDefaultWakeConfigV2({}, {}, NOW, zero), false);
  assert.equal(refreshDefaultWakeConfigV2(null, {}, NOW, zero), false);
});

console.log('\n[3] isWakeableV2：防永眠，只要还剩一条路就算「能醒」');

t('全都关掉 → 不能醒（要被防永眠重置）', () => {
  assert.equal(isWakeableV2('group:1', { mode: 'diving', infinite: true, triggers: {} }, NOW), false);
});

t('active 模式 → 能醒', () => {
  assert.equal(isWakeableV2('group:1', { mode: 'active', triggers: {} }, NOW), true);
});

for (const [name, triggers] of [
  ['@ 提到', { atMention: true }],
  ['点名', { nameMention: true }],
  ['拍一拍', { poke: true }],
  ['提问', { question: true }],
  ['任意消息', { anyMessage: true }],
  ['关键词', { keywords: ['在吗'] }],
  ['概率', { probability: 0.2 }],
  ['指定发言人', { speakerIds: ['12345'] }]
]) {
  t(`${name} 单独开着 → 就能醒`, () => {
    assert.equal(isWakeableV2('group:1', { mode: 'diving', triggers }, NOW), true);
  });
}

t('空关键词数组不算唤醒途径', () => {
  assert.equal(isWakeableV2('group:1', { mode: 'diving', triggers: { keywords: [] } }, NOW), false);
});

t('群聊：有限睡眠没到期 → 算一条路（定时醒）', () => {
  const wc = { mode: 'diving', infinite: false, sleepUntil: new Date(NOW + 60000).toISOString(), triggers: {} };
  assert.equal(isWakeableV2('group:1', wc, NOW), true);
});

t('群聊：睡过头了 → 不算路', () => {
  const wc = { mode: 'diving', infinite: false, sleepUntil: new Date(NOW - 1000).toISOString(), triggers: {} };
  assert.equal(isWakeableV2('group:1', wc, NOW), false);
});

t('私聊：有限睡眠不能当保命符（否则会静默睡到醒来）', () => {
  const wc = { mode: 'diving', infinite: false, sleepUntil: new Date(NOW + 600000).toISOString(), triggers: {} };
  assert.equal(isWakeableV2('private:1', wc, NOW), false);
});

t('认不出的场所键按群聊基线收敛（venueOf.unknown 两侧都 false，等同私聊不走定时醒）', () => {
  const wc = { mode: 'diving', infinite: false, sleepUntil: new Date(NOW + 600000).toISOString(), triggers: {} };
  assert.equal(isWakeableV2('not-a-key', wc, NOW), false);
});

t('infinite=true 时 sleepUntil 不算数', () => {
  const wc = { mode: 'diving', infinite: true, sleepUntil: new Date(NOW + 600000).toISOString(), triggers: {} };
  assert.equal(isWakeableV2('group:1', wc, NOW), false);
});

t('脏 wakeConfig（null / 非对象）一律判不能醒', () => {
  assert.equal(isWakeableV2('group:1', null, NOW), false);
  assert.equal(isWakeableV2('group:1', 'oops', NOW), false);
});

t('triggers 为 null 时不能抛异常（脏状态要判不能醒，不能把进程炸了）', () => {
  assert.equal(isWakeableV2('group:1', { mode: 'diving', triggers: null }, NOW), false);
});

t('sleepUntil 正好等于现在 = 已到期，不算唤醒途径', () => {
  const wc = { mode: 'diving', infinite: false, sleepUntil: new Date(NOW).toISOString(), triggers: {} };
  assert.equal(isWakeableV2('group:1', wc, NOW), false);
});

console.log('\n[4] fatigueTierV2：四档只对群聊生效');

t('私聊永远不分档（否则她会对着老大一直喊困）', () => {
  for (const f of [0, 40, 60, 99]) {
    const r = fatigueTierV2('private:1', { emotionFatigue: f }, {});
    assert.equal(r.tier, 'private');
    assert.equal(r.prob, 1);
    assert.equal(r.hint, '');
  }
});

t('认不出的场所键按私聊基线收敛（venueOf.unknown.isGroup=false，不分档）', () => {
  const r = fatigueTierV2('not-a-key', { emotionFatigue: 90 }, {});
  assert.equal(r.tier, 'private');
  assert.equal(r.prob, 1);
  assert.equal(r.hint, '');
});

t('群聊四档边界：34 清醒 / 35 轻度 / 55 打盹 / 78 真睡', () => {
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 34 }, {}).tier, 'awake');
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 35 }, {}).tier, 'tired');
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 55 }, {}).tier, 'drowsy');
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 78 }, {}).tier, 'sleep');
});

t('真睡档：唤醒概率 0', () => {
  const r = fatigueTierV2('group:1', { emotionFatigue: 90 }, {});
  assert.equal(r.prob, 0);
  assert.equal(r.cooldown, 1);
});

t('打盹档：概率 0.2、冷却 ×3', () => {
  const r = fatigueTierV2('group:1', { emotionFatigue: 60 }, {});
  assert.equal(r.prob, 0.2);
  assert.equal(r.cooldown, 3);
});

t('轻度档：概率 0.7、冷却 ×1.3', () => {
  const r = fatigueTierV2('group:1', { emotionFatigue: 40 }, {});
  assert.equal(r.prob, 0.7);
  assert.equal(r.cooldown, 1.3);
});

t('阈值和倍率都可由配置覆盖', () => {
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 65 }, { autoSleepFatigue: 60 }).tier, 'sleep');
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 40 }, { tiredProbabilityScale: 0.5 }).prob, 0.5);
  assert.equal(fatigueTierV2('group:1', { emotionFatigue: 60 }, { drowsyCooldownScale: 5 }).cooldown, 5);
});

t('没有疲惫值字段时按 0 处理（不能变成 NaN 误判真睡）', () => {
  const r = fatigueTierV2('group:1', {}, {});
  assert.equal(r.fatigue, 0);
  assert.equal(r.tier, 'awake');
});

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);