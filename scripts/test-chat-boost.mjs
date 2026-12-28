// 越聊越嗨测试（2026-10-30）
//
// 验证「互动把困倦压下去、把精神抬起来」这一机制：
//   · 配置有默认值且可关；
//   · applyChatBoost 纯函数：降 fatigue、抬 joy/playfulness、钳在 floor、连击放大、
//     被骂/难过时（posFactor）被抑制、群聊无人点名（envScale）被折减；
//   · 沉默超过 livelyWindowMs 后连击清零，作息重新接管；
//   · peopleEmotion.recordInbound 集成：连击叠加触底、整体心情漏出、
//     负情绪下抑制、沉默后连击重置且落库。
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveEmotionConfig,
  createEmotionRecord,
  decayEmotionRecord,
  applyChatBoost,
  chatFatigueFloor
} from '../src/emotion/emotion-lib.js';
import { createPeopleEmotion } from '../src/emotion/emotion-people.js';
import { createEmotionDb } from '../src/emotion/emotion-db.js';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const ecfg = resolveEmotionConfig({});
const CB = ecfg.chatBoost;

console.log('\n【1】配置与开关');
check('chatBoost 有默认值且开启', () => {
  assert.strictEqual(CB.enabled, true);
  assert.ok(CB.fatigueCut > 0 && CB.joyAdd > 0 && CB.playfulnessAdd > 0);
  assert.ok(CB.floorFatigue >= 0 && CB.floorFatigue < 100);
  assert.ok(CB.maxStreak >= 1 && CB.livelyWindowMs >= 1000);
});
check('config 关掉即生效', () => {
  const off = resolveEmotionConfig({ socialV2: { emotion: { chatBoost: { enabled: false } } } });
  assert.strictEqual(off.chatBoost.enabled, false);
});

// 2026-11-16：聊天困倦下限会跟着昼夜水位抬，白天/深夜行为不同 —— 常态用例固定用白天下午。
const DAY = new Date(2026, 10, 16, 14, 0, 0).getTime();

console.log('\n【2】applyChatBoost 纯函数');
check('常态：困倦下降、开心/玩心上升', () => {
  const rec = createEmotionRecord(ecfg, DAY);
  const r = applyChatBoost(rec, ecfg, { now: DAY, streak: 1, envScale: 1, posFactor: 1 });
  assert.ok(r && r.applied.fatigue < 0, 'fatigue 应下降');
  assert.ok(r.applied.joy > 0 && r.applied.playfulness > 0, 'joy/playfulness 应上升');
  assert.strictEqual(rec.emotions.fatigue, Math.round((25 - CB.fatigueCut) * 10) / 10);
});
check('下限钳制：不会聊到「负数」', () => {
  const rec = createEmotionRecord(ecfg, DAY);
  rec.emotions.fatigue = 12;
  const r = applyChatBoost(rec, ecfg, { now: DAY, streak: 5, envScale: 1, posFactor: 1 });
  // 2026-11-16：下限不再是固定 10，而是跟着昼夜水位抬（chatFatigueFloor）。
  const floor = chatFatigueFloor(ecfg, DAY);
  assert.ok(r && rec.emotions.fatigue >= floor, `fatigue=${rec.emotions.fatigue} 不应低于 floor ${floor}`);
  assert.strictEqual(rec.emotions.fatigue, floor);
});
check('深夜保留一点困意：下限跟着水位抬，不再恒钉 10', () => {
  const night = new Date(2026, 10, 16, 2, 0, 0).getTime(); // 凌晨 2 点，水位 94
  const day = new Date(2026, 10, 16, 14, 0, 0).getTime(); // 下午 2 点，水位 19
  const nightFloor = chatFatigueFloor(ecfg, night);
  const dayFloor = chatFatigueFloor(ecfg, day);
  assert.ok(nightFloor > dayFloor + 10, `夜里 floor=${nightFloor.toFixed(1)} 应明显高于白天 ${dayFloor.toFixed(1)}`);
  const rec = createEmotionRecord(ecfg, night);
  rec.emotions.fatigue = 90;
  for (let i = 0; i < 5; i += 1) applyChatBoost(rec, ecfg, { now: night, streak: 5, envScale: 1, posFactor: 1 });
  const floor = chatFatigueFloor(ecfg, night);
  assert.ok(rec.emotions.fatigue >= floor - 0.05, `连聊 5 轮后 fatigue=${rec.emotions.fatigue} 应仍 >= floor ${floor.toFixed(1)}`);
  assert.ok(rec.emotions.fatigue > 25, `深夜连聊不应把人聊成 ${rec.emotions.fatigue}（应保留困意）`);
});
check('连击放大：streak 越大压得越狠', () => {
  const a = createEmotionRecord(ecfg, 1000); a.emotions.fatigue = 90;
  const b = createEmotionRecord(ecfg, 1000); b.emotions.fatigue = 90;
  applyChatBoost(a, ecfg, { now: 1000, streak: 1, envScale: 1, posFactor: 1 });
  applyChatBoost(b, ecfg, { now: 1000, streak: 5, envScale: 1, posFactor: 1 });
  assert.ok((90 - b.emotions.fatigue) > (90 - a.emotions.fatigue), '高连击应压得更低');
});
check('被骂/难过时无「嗨」（posFactor=0 不改动）', () => {
  const rec = createEmotionRecord(ecfg, 1000);
  const snap = JSON.parse(JSON.stringify(rec.emotions));
  const r = applyChatBoost(rec, ecfg, { now: 1000, streak: 5, envScale: 1, posFactor: 0 });
  assert.strictEqual(r, null, '正性为 0 应返回 null');
  assert.deepStrictEqual(rec.emotions, snap);
});
check('群聊无人点名被折减（envScale<1 → 幅度更小）', () => {
  const a = createEmotionRecord(ecfg, 1000); a.emotions.fatigue = 90;
  const b = createEmotionRecord(ecfg, 1000); b.emotions.fatigue = 90;
  applyChatBoost(a, ecfg, { now: 1000, streak: 3, envScale: 1, posFactor: 1 });
  applyChatBoost(b, ecfg, { now: 1000, streak: 3, envScale: 0.55, posFactor: 1 });
  assert.ok((90 - b.emotions.fatigue) < (90 - a.emotions.fatigue), '群聊折减后幅度应更小');
});

console.log('\n【3】沉默后连击清零，作息重新接管');
check('距上次互动超窗口 → chatStreak 归零', () => {
  const rec = createEmotionRecord(ecfg, 1000);
  rec.chatStreak = 4;
  rec.lastInteractionAt = 1000;
  // elapsed 需 >=1000 才会进入衰减逻辑
  decayEmotionRecord(rec, ecfg, 1000 + CB.livelyWindowMs + 5000);
  assert.strictEqual(rec.chatStreak, 0);
});
check('互动仍在窗口内 → 连击不清零', () => {
  const rec = createEmotionRecord(ecfg, 1000);
  rec.chatStreak = 3;
  rec.lastInteractionAt = 1000;
  decayEmotionRecord(rec, ecfg, 1000 + Math.floor(CB.livelyWindowMs / 2));
  assert.strictEqual(rec.chatStreak, 3);
});

console.log('\n【4】peopleEmotion 集成');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatboost-'));
const dbPath = path.join(dir, 'emotion.db');
const quiet = () => {};
const T0 = new Date(2026, 9, 30, 14, 0, 0).getTime(); // 下午，非睡眠时段

check('连发互动把困倦压到下限附近、整体心情同步漏出', () => {
  const pe = createPeopleEmotion({ dbPath, log: quiet });
  for (let i = 0; i < 3; i++) {
    pe.recordInbound({ qq: '30001', name: '朋友', conv: 'private:30001', text: '在吗在吗在吗', at: T0 });
  }
  const snap = pe.snapshot({ qq: '30001', at: T0 + 10 });
  assert.ok(snap.feeling.fatigue < ecfg.baseline.fatigue - 5, `私聊 fatigue 应明显低于基线 ${ecfg.baseline.fatigue} → ${snap.feeling.fatigue}`);
  assert.ok(snap.feeling.joy > ecfg.baseline.joy, `joy 应高于基线 → ${snap.feeling.joy}`);
  // 连击确实累加并落库
  const db = createEmotionDb(dbPath, { log: quiet });
  const mood = db.loadMoodRecord();
  // 2026-12-15：2026-12-04 起对外 `snap.mood.fatigue` 不再是主观困倦，而是
  // effectiveFatigueOf() 的合成值（主观 + 聊天累积的客观疲劳负担）。聊天本身就在加 fatigueLoad，
  // 所以拿对外值去比 baseline 永远红（实测主观 20.5 / 对外 45.2）。漏出要看主观层：
  assert.ok(mood.emotions.fatigue < ecfg.baseline.fatigue, `整体心情主观 fatigue 也应被带低 → ${mood.emotions.fatigue}`);
  // 合成口径也要自洽：对外值不得低于主观值（否则等于把客观负担丢了）。
  assert.ok(snap.mood.fatigue >= mood.emotions.fatigue, `对外 fatigue 是合成值，不该低于主观值 → 对外 ${snap.mood.fatigue} / 主观 ${mood.emotions.fatigue}`);
  assert.strictEqual(mood.chatStreak, 3, `连击应累加到 3，实为 ${mood.chatStreak}`);
  pe.close();
});

check('被骂的人再聊也不「嗨」：负情绪抑制', () => {
  const db2 = path.join(dir, 'emotion2.db');
  const pe = createPeopleEmotion({ dbPath: db2, log: quiet });
  // 对照：中性人第一条消息的降幅
  const neutral = createPeopleEmotion({ dbPath: path.join(dir, 'emotionN.db'), log: quiet });
  neutral.recordInbound({ qq: '40001', name: '友', conv: 'private:40001', text: '哈哈哈哈', at: T0 });
  const nFatigue = neutral.snapshot({ qq: '40001', at: T0 + 10 }).feeling.fatigue;
  const neutralDrop = ecfg.baseline.fatigue - nFatigue;
  // 被骂两次再聊
  pe.recordInbound({ qq: '40002', name: '敌', conv: 'private:40002', text: '你真垃圾滚吧', isGroup: false, directedAtSelf: true, at: T0 });
  pe.recordInbound({ qq: '40002', name: '敌', conv: 'private:40002', text: '废物一个', isGroup: false, directedAtSelf: true, at: T0 });
  const beforeAngry = pe.snapshot({ qq: '40002', at: T0 + 10 }).feeling.anger;
  pe.recordInbound({ qq: '40002', name: '敌', conv: 'private:40002', text: '在吗', at: T0 });
  const aFatigue = pe.snapshot({ qq: '40002', at: T0 + 10 }).feeling.fatigue;
  const angryDrop = ecfg.baseline.fatigue - aFatigue;
  assert.ok(beforeAngry > 30, `被骂后怒气应明显升高，实为 ${beforeAngry}`);
  assert.ok(angryDrop < neutralDrop, `负情绪下降幅应更小：${angryDrop} < ${neutralDrop}`);
  neutral.close(); pe.close();
});

check('沉默超窗口后再次互动 → 连击重置为 1', () => {
  const db3 = path.join(dir, 'emotion3.db');
  const pe = createPeopleEmotion({ dbPath: db3, log: quiet });
  for (let i = 0; i < 2; i++) pe.recordInbound({ qq: '50001', conv: 'private:50001', text: '在', at: T0 });
  const db = createEmotionDb(db3, { log: quiet });
  assert.strictEqual(db.loadMoodRecord().chatStreak, 2, '先累加到 2');
  // 远超窗口后再来一条
  pe.recordInbound({ qq: '50001', conv: 'private:50001', text: '在', at: T0 + CB.livelyWindowMs + 10000 });
  assert.strictEqual(db.loadMoodRecord().chatStreak, 1, '沉默后重置为 1');
  pe.close();
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
