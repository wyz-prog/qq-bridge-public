// 情绪→休息倾向判据（2026-12-08）。
// 目标：①mood 不再纯哈希，读真情绪库；②读不到/配置关时逐位回退旧哈希，绝不抛错；
//      ③情绪→mood 单调、可 clamp；④生气到阈值能否决越界动作。
// 全部用临时目录里的临时库，绝不碰真实 state。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as lib from '../src/autonomous/autonomous-mood-lib.js';
import { createEmotionDb } from '../src/emotion/emotion-db.js';
import { resolveEmotionConfig } from '../src/emotion/emotion-lib.js';

const { MOOD_DEFAULTS, resolveMoodConfig, hashMood, readMoodEmotions, emotionToMood, moodVeto, resolveMood } = lib;

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `qq-${tag}-`));
}

const dirs = [];
function makeRoot(tag) {
  const d = tmpRoot(tag);
  dirs.push(d);
  return d;
}
test.after(() => {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响判据 */ }
  }
});

// 与 scripts/autonomous-scheduler.mjs 的 moodFor 逐位相同的参考实现（旧行为基线）
function moodForRef(at) {
  let h = (Number(at) ^ 0x51ed270b) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------- M① 旧哈希保留且可复现 ----------
test('M① hashMood 与旧 moodFor 逐位相同、稳定、落在 [0,1)', () => {
  for (const at of [0, 1_700_000_000_000, 1_700_000_123_456, 1_796_000_000_000, 42]) {
    assert.equal(hashMood(at), moodForRef(at), `at=${at} 必须与旧实现完全一致`);
    assert.equal(hashMood(at), hashMood(at), '同 at 两次调用稳定');
    const v = hashMood(at);
    assert.ok(v >= 0 && v < 1, `mood 落在 [0,1)，实际 ${v}`);
  }
});

// ---------- M② 配置解析与夹取 ----------
test('M② resolveMoodConfig 默认值 + 数值 clamp', () => {
  const d = resolveMoodConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.dbFile, 'state/emotion.db');
  assert.equal(d.floor, MOOD_DEFAULTS.floor);
  assert.equal(d.ceiling, MOOD_DEFAULTS.ceiling);
  assert.ok(Array.isArray(d.vetoActions) && d.vetoActions.includes('dm'));

  const c = resolveMoodConfig({
    autonomous: { mood: { floor: 2, ceiling: -1, weight: 9, vetoAnger: 200, vetoIrritated: -5, vetoActions: 'dm' } }
  });
  assert.ok(c.floor >= 0 && c.floor <= 1, `floor 夹到 0~1，实际 ${c.floor}`);
  assert.ok(c.ceiling >= 0 && c.ceiling <= 1, `ceiling 夹到 0~1，实际 ${c.ceiling}`);
  assert.ok(c.floor <= c.ceiling, 'floor 不得高于 ceiling');
  assert.equal(c.weight, 3, 'weight 上限 3');
  assert.equal(c.vetoAnger, 100, 'veto 阈值上限 100');
  assert.equal(c.vetoIrritated, 0, 'veto 阈值下限 0');
  assert.deepEqual(c.vetoActions, [...MOOD_DEFAULTS.vetoActions], '非数组 vetoActions 回落默认');

  const off = resolveMoodConfig({ autonomous: { mood: false } });
  assert.equal(off.enabled, false, 'mood:false 可整段关闭（回退哈希）');
});

// ---------- M③ 情绪→mood 单调、相对基线、可 clamp ----------
test('M③ emotionToMood 相对基线且单调：高困 > 基线 > 高开心', () => {
  const baseline = resolveEmotionConfig({}).baseline;
  const atBaseline = { ...baseline };
  const tired = { ...baseline, fatigue: 95 };
  const happy = { ...baseline, joy: 95, content: 95 };

  const mBase = emotionToMood(atBaseline, { baseline });
  const mTired = emotionToMood(tired, { baseline });
  const mHappy = emotionToMood(happy, { baseline });

  // 关键：基线本身（joy 45 / content 50 的绝对值并不低）必须算「中性 0.5」，
  // 否则她平静时永远被判成「很兴奋、不想歇」。
  assert.equal(mBase, 0.5, '全维度都在基线 → 0.5');
  assert.ok(mTired > mBase, `高困应更想歇：${mTired} > ${mBase}`);
  assert.ok(mBase > mHappy, `高开心应更不想歇：${mBase} > ${mHappy}`);

  // clamp：极端困倦顶到 ceiling，极端开心压到 floor。
  const worst = emotionToMood({ ...baseline, fatigue: 100, anger: 100, sadness: 100, anxiety: 100 }, { baseline, weight: 3 });
  assert.ok(worst <= MOOD_DEFAULTS.ceiling + 1e-9, `ceiling 生效，实际 ${worst}`);
  const best = emotionToMood({ ...baseline, joy: 100, content: 100, affection: 100, playfulness: 100 }, { baseline, weight: 3 });
  assert.ok(best >= MOOD_DEFAULTS.floor - 1e-9, `floor 生效，实际 ${best}`);
  assert.ok(best >= 0 && best <= 1, '结果始终在 0~1');
});

test('M④ 空/坏 emotions 一律 0.5，不抛错', () => {
  for (const bad of [null, undefined, {}, { joy: 'abc' }, 'nope']) {
    const v = emotionToMood(bad, {});
    assert.ok(Number.isFinite(v), `坏输入也要给数值，实际 ${v}`);
    assert.equal(v, 0.5, `坏输入按中位 0.5，实际 ${v}`);
  }
});

// ---------- M⑤ 写临时库后能读到真情绪 ----------
test('M⑤ readMoodEmotions 读到 writeMood 写进去的情绪', () => {
  const root = makeRoot('mood-read');
  const abs = path.join(root, 'state', 'emotion.db');
  const w = createEmotionDb(abs, { log: () => {} });
  assert.equal(w.available, true, '写模式建库可用');
  w.writeMood({ fatigue: 90, anger: 70, joy: 20 });
  w.close();

  const row = readMoodEmotions({ root, cfg: {} });
  assert.ok(row, '真实库必须读得到');
  assert.equal(Math.round(row.emotions.fatigue), 90, 'fatigue 读到 90');
  assert.equal(Math.round(row.emotions.anger), 70, 'anger 读到 70');
  assert.ok(row.updatedAt > 0, '带写回时间戳');

  // 库不存在 → null（不抛错、不编造）
  const none = readMoodEmotions({ root: makeRoot('mood-none'), cfg: {} });
  assert.equal(none, null, '库不存在返回 null');
});

// ---------- M⑥ 情绪否决 ----------
test('M⑥ moodVeto 生气到阈值时否决越界动作，安静动作与低分不否决', () => {
  const cfgMood = resolveMoodConfig({});
  const hot = { anger: 70, irritated: 10 };

  const v1 = moodVeto(hot, cfgMood, 'dm');
  assert.equal(v1.veto, true, 'anger 70 ≥ 65 → 否决 dm');
  assert.match(v1.reason, /70/, '理由里写清维度分数');
  assert.match(v1.reason, /生气/, '理由里说清是哪个维度');

  assert.equal(moodVeto(hot, cfgMood, 'read_file').veto, false, '不在否决名单内的动作不拦');
  assert.equal(moodVeto({ anger: 60, irritated: 10 }, cfgMood, 'dm').veto, false, '未到阈值不否决');
  assert.equal(moodVeto({ anger: 10, irritated: 75 }, cfgMood, 'comment').veto, true, 'irritated 75 ≥ 70 → 否决');
  assert.equal(moodVeto(hot, cfgMood, '').veto, false, '不给动作时不做判断');
  assert.equal(moodVeto(null, cfgMood, 'dm').veto, false, '无情绪数据不否决');
});

// ---------- M⑦ 编排入口永不抛错 ----------
test('M⑦ resolveMood：有库走 emotion，无库/关闭走 hash，均不抛错', () => {
  const root = makeRoot('mood-resolve');
  const at = 1_700_000_000_000;

  const noDb = resolveMood({ root, cfg: {}, at });
  assert.equal(noDb.source, 'hash', '库不存在 → hash');
  assert.equal(noDb.mood, hashMood(at), '回退值与旧哈希逐位相同');
  assert.equal(noDb.emotions, null);
  assert.equal(noDb.veto.veto, false);

  const w = createEmotionDb(path.join(root, 'state', 'emotion.db'), { log: () => {} });
  w.writeMood({ fatigue: 90, anger: 70 });
  w.close();

  const hit = resolveMood({ root, cfg: {}, at, action: 'dm' });
  assert.equal(hit.source, 'emotion', '有真实情绪 → emotion');
  assert.ok(Number.isFinite(hit.mood) && hit.mood > 0.5, `高困倦 → 更想歇，实际 ${hit.mood}`);
  assert.ok(hit.updatedAt > 0);
  assert.equal(hit.veto.veto, true, 'anger 70 时 dm 被否决');

  const off = resolveMood({ root, cfg: { autonomous: { mood: { enabled: false } } }, at });
  assert.equal(off.source, 'hash', '配置关闭 → hash');
  assert.equal(off.mood, hashMood(at));

  // 坏 at 不得把 mood 退化成恒定值（NaN 哈希恒为 0 → 每轮都想歇）
  const bad = resolveMood({ root, cfg: {}, at: 'not-a-time' });
  assert.ok(Number.isFinite(bad.mood) && bad.mood >= 0 && bad.mood <= 1, '坏 at 自动取当前时刻');
});
