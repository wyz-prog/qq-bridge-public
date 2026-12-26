/**
 * 真人疲惫累计回归（2026-12-04）
 * 双过程模型 Process S：清醒累积 / 静默恢复 / 聊天耗神 / 合成显示值。
 * 跑法：node scripts/test-fatigue-load.mjs
 */
import assert from 'node:assert/strict';
import {
  resolveEmotionConfig,
  applyFatigueLoad,
  addMessageFatigueLoad,
  effectiveFatigueOf
} from '../src/emotion/emotion-lib.js';

const cfg = resolveEmotionConfig({});
const H = 3600000;
const at = (hour) => {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};
const night = at(2);
const day = at(14);
let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' :: ' + e.message); }
}

t('配置段存在，缺省参数生效', () => {
  const f = cfg.fatigueLoad;
  assert.equal(f.enabled, true);
  assert.equal(f.wakeRatePerHour, 6);
  assert.equal(f.nightMultiplier, 2.5);
  assert.equal(f.msgCost, 1.5);
  assert.equal(f.recoverRatePerHour, 18);
  assert.equal(f.maxCatchupHours, 8);
});

t('老记录按「当天醒来时刻」初始化负荷（凌晨 2 点回溯 8 小时）', () => {
  const rec = { emotions: { fatigue: 13.7 }, lastInteractionAt: night - 3 * H };
  applyFatigueLoad(rec, cfg, night);
  assert.ok(rec.fatigueLoad > 40 && rec.fatigueLoad < 50, 'load=' + rec.fatigueLoad);
});

t('刚发过真人消息不会把熬夜旧账清零', () => {
  const rec = { emotions: { fatigue: 13.7 }, lastInteractionAt: night - 60000, lastMessageAt: night - 60000 };
  applyFatigueLoad(rec, cfg, night);
  assert.ok(rec.fatigueLoad > 40, 'load=' + rec.fatigueLoad);
});

t('自主活动刷新 lastInteractionAt 不再阻断恢复（2026-12-08 修）', () => {
  // 这是「控制台疲惫一直是 100」的根因回归：自主心跳每 20~30 分钟刷新 lastInteractionAt，
  // 旧口径被当成「刚休息过」→ 永远不恢复。新口径只看 lastMessageAt。
  const rec = {
    emotions: { fatigue: 13.7 }, lastInteractionAt: night - 60000, lastMessageAt: night - 3 * H,
    fatigueLoad: 80, fatigueLoadAt: night - 3 * H
  };
  applyFatigueLoad(rec, cfg, night);
  assert.ok(rec.fatigueLoad < 80, 'load 应该往下走，实际=' + rec.fatigueLoad);
});

t('白天同样时长累积明显更慢', () => {
  // 双过程：同一段 07:00→15:00 的清醒，白天曲线峰值低，涨得比夜间少。
  const rec = { emotions: { fatigue: 13.7 }, lastInteractionAt: day - 3 * H };
  applyFatigueLoad(rec, cfg, day);
  assert.ok(rec.fatigueLoad > 38 && rec.fatigueLoad < 44, 'load=' + rec.fatigueLoad);
});

t('静默超过 20 分钟后按恢复速率下降', () => {
  const rec = { emotions: { fatigue: 50 }, lastInteractionAt: night - 3 * H, fatigueLoad: 80, fatigueLoadAt: night - 3 * H };
  applyFatigueLoad(rec, cfg, night);
  assert.ok(rec.fatigueLoad > 20 && rec.fatigueLoad < 30, 'load=' + rec.fatigueLoad);
});

t('仍在聊天时不走恢复，继续按夜间速率累积', () => {
  const rec = { emotions: { fatigue: 50 }, lastInteractionAt: night - 10 * 60000, lastMessageAt: night - 10 * 60000, fatigueLoad: 30, fatigueLoadAt: night - 10 * 60000 };
  applyFatigueLoad(rec, cfg, night);
  assert.ok(rec.fatigueLoad > 30 && rec.fatigueLoad < 35, 'load=' + rec.fatigueLoad);
});

t('消息消耗：夜间 ×2、连击加成、老大 ×1.15', () => {
  const rec = { emotions: { fatigue: 10 }, fatigueLoad: 0, fatigueLoadAt: night };
  const cost = addMessageFatigueLoad(rec, cfg, { now: night, streak: 3, envScale: 1.15 });
  assert.equal(cost, 5, 'cost=' + cost);
});

t('吵架比闲聊更耗神（×1.5）', () => {
  const a = { emotions: {}, fatigueLoad: 0 };
  const b = { emotions: {}, fatigueLoad: 0 };
  const normal = addMessageFatigueLoad(a, cfg, { now: night, streak: 2, envScale: 1 });
  const hostile = addMessageFatigueLoad(b, cfg, { now: night, streak: 2, envScale: 1, hostile: true });
  assert.ok(Math.abs(hostile - normal * 1.5) < 0.1, `${hostile} vs ${normal}`);
});

t('合成显示值取主观困倦与客观负荷的较大者', () => {
  const rec = { emotions: { fatigue: 13.7 }, fatigueLoad: 60 };
  assert.equal(effectiveFatigueOf(rec, cfg), 60);
  const fresh = { emotions: { fatigue: 48 }, fatigueLoad: 5 };
  assert.equal(effectiveFatigueOf(fresh, cfg), 48);
});

t('聊天消耗封顶在 chatCap，且不再堆进睡眠压力', () => {
  const rec = { emotions: {}, fatigueLoad: 99, fatigueLoadAt: night };
  for (let i = 0; i < 5; i++) addMessageFatigueLoad(rec, cfg, { now: night, streak: 5, envScale: 1 });
  assert.equal(rec.chatLoad, 12, 'chatLoad=' + rec.chatLoad);
  assert.equal(rec.fatigueLoad, 99, '睡眠压力不该被聊天顶上去');
  const again = { emotions: {}, fatigueLoad: 90, chatLoad: 11.5 };
  addMessageFatigueLoad(again, cfg, { now: night, streak: 5, envScale: 1 });
  assert.equal(again.chatLoad, 12, '封顶后不再涨');
});

t('急性聊天疲劳 1.5 小时左右自己退掉，睡眠压力照旧按清醒时间推', () => {
  const rec = {
    emotions: { fatigue: 10 }, lastMessageAt: night - 61 * 60000, fatigueLoad: 40, fatigueLoadAt: night - 61 * 60000,
    chatLoad: 12, chatLoadAt: night - 3 * H
  };
  applyFatigueLoad(rec, cfg, night);
  assert.ok(rec.chatLoad > 0.9 && rec.chatLoad < 1.9, '3 小时应退到 12×e^-2≈1.6，实际=' + rec.chatLoad);
  assert.ok(rec.fatigueLoad > 0, '睡眠压力仍按自己的曲线走，不被 chatLoad 干扰');
});

t('同一时刻重复读取是幂等的', () => {
  const rec = { emotions: { fatigue: 20 }, lastInteractionAt: night, fatigueLoad: 40, fatigueLoadAt: night };
  assert.equal(applyFatigueLoad(rec, cfg, night), false);
  assert.equal(rec.fatigueLoad, 40);
});

console.log('\n' + pass + ' pass / ' + fail + ' fail');
process.exit(fail ? 1 : 0);
