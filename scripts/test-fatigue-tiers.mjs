/**
 * 疲惫四档行为回归（2026-12-04）
 * 测 src/social-wake-config.js 的 fatigueTierV2 —— 2026-12-13 从 bridge.js 搬出后改直连生产模块。
 * （原来是从 bridge.js 抽源码 + new Function 跑，测的其实是"这段文本还在那个位置"。）
 * 跑法：node scripts/test-fatigue-tiers.mjs
 */
import assert from 'node:assert/strict';
import { fatigueTierV2 as fatigueTierV2Impl } from '../src/social/social-wake-config.js';

let wake = {};
// 桥接侧的薄封装就是「把 cfg.socialV2.wake 喂进去」，这里等价复现。
const fatigueTierV2 = (key, st) => fatigueTierV2Impl(key, st, wake);

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' :: ' + e.message); }
}
const group = (v) => fatigueTierV2('group:<group-id>', { emotionFatigue: v });
const priv = (v) => fatigueTierV2('private:<qq-id>', { emotionFatigue: v });

t('私聊任何疲惫值都不注入想睡提示', () => {
  for (const v of [0, 40, 60, 90]) {
    const r = priv(v);
    assert.equal(r.tier, 'private');
    assert.equal(r.hint, '');
    assert.equal(r.prob, 1);
  }
});

t('清醒档 <35：不降频、不注入', () => {
  const r = group(20);
  assert.equal(r.tier, 'awake');
  assert.equal(r.prob, 1);
  assert.equal(r.cooldown, 1);
  assert.equal(r.hint, '');
});

t('轻度档 35~55：概率 0.7、冷却 1.3', () => {
  const r = group(40);
  assert.equal(r.tier, 'tired');
  assert.equal(r.prob, 0.7);
  assert.equal(r.cooldown, 1.3);
  // 2026-12-10：hint 从「指令」（少绕弯子，一句说完）改为「状态」（有点乏，脑子转得慢），
  // 断言跟着改成"非空且说清是乏"，不再固化具体台词。
  assert.ok(r.hint.length > 0 && r.hint.includes('乏'));
});

t('打盹档 55~78：概率 0.2、冷却 3、hint 是状态不是指令', () => {
  const r = group(66);
  assert.equal(r.tier, 'drowsy');
  assert.equal(r.prob, 0.2);
  assert.equal(r.cooldown, 3);
  assert.ok(r.hint.includes('打盹'));
  assert.ok(!r.hint.includes('别'), 'hint 不该再下指令');
});

t('真睡档 ≥78：概率 0，交给自动真睡', () => {
  const r = group(80);
  assert.equal(r.tier, 'sleep');
  assert.equal(r.prob, 0);
  assert.ok(r.hint.includes('撑不住'));
});

t('阈值可从 cfg.socialV2.wake 覆盖', () => {
  wake.autoSleepFatigue = 70;
  assert.equal(group(72).tier, 'sleep');
  wake.autoDrowsyFatigue = 45;
  assert.equal(group(50).tier, 'drowsy');
  wake = {};
});

console.log('\n' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);