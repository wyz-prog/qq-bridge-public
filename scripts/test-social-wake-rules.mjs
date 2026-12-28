#!/usr/bin/env node
// test-social-wake-rules：钉住「她什么时候该睡」的纯规则（第七刀）。
// 这一族错的形态是两种静默事故：
//   · 「她永远不说话」——预算判定写反，canClose 永远 false 或永远 true；
//   · 「她赖着不走」——热聊豁免套到群聊，热群回合永不结束、任务堆积。
// 另外钉一条 2026-12-13 修的真 bug：preSleepRemainingMs 的运算符优先级让它永远返回原值。
import assert from 'node:assert/strict';
import {
  isSleepingConfigV2, formatRemainingMs, preSleepRemainingMs, normalizeSpeakerIdsV2,
  hasExplicitEndV2, preSleepWaitMs, computeWakeSafetyV2, computeResidentBudget,
  isPreSleepWaitBlockedByState,
} from '../src/social/social-wake-rules.js';

let pass = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const NOW = 1_700_000_000_000;

// ── isSleepingConfigV2 ────────────────────────────────────────────────
t('没有 wakeConfig → 不算沉睡（null 不能当 diving 拦人）', () => {
  assert.equal(isSleepingConfigV2(null), false);
  assert.equal(isSleepingConfigV2(undefined), false);
});
t('active 模式 → 不睡', () => {
  assert.equal(isSleepingConfigV2({ mode: 'active' }), false);
});
t('triggers.anyMessage 打开 → 不睡（任何消息都能叫醒）', () => {
  assert.equal(isSleepingConfigV2({ mode: 'diving', triggers: { anyMessage: true } }), false);
});
t('diving 且不是 anyMessage → 睡', () => {
  assert.equal(isSleepingConfigV2({ mode: 'diving', triggers: {} }), true);
  assert.equal(isSleepingConfigV2({ mode: 'diving' }), true);
});

// ── formatRemainingMs ────────────────────────────────────────────────
t('不足 1 秒 → 不到 1 秒', () => {
  assert.equal(formatRemainingMs(0), '不到 1 秒');
  assert.equal(formatRemainingMs(999), '不到 1 秒');
  assert.equal(formatRemainingMs(-5), '不到 1 秒');
  assert.equal(formatRemainingMs(null), '不到 1 秒');
});
t('5 秒不能说成 1 分钟（2026-10-29 那个 bug 的原形）', () => {
  assert.equal(formatRemainingMs(5000), '约 5 秒');
  assert.equal(formatRemainingMs(1000), '约 1 秒');
});
t('超过 1 分钟给「X 分 Y 秒」，整分钟不带秒', () => {
  assert.equal(formatRemainingMs(90000), '约 1 分 30 秒');
  assert.equal(formatRemainingMs(600000), '约 10 分钟');
});

// ── preSleepRemainingMs（含 2026-12-13 的优先级修复）────────────────────
t('没有锚点 → 返回完整窗口（不能凭空空扣时间）', () => {
  assert.equal(preSleepRemainingMs({}, 90000, NOW), 90000);
  assert.equal(preSleepRemainingMs({ lastIncomingAt: 0 }, 90000, NOW), 90000);
});
t('锚点 30 秒前、窗口 90 秒 → 剩 60 秒（旧式子永远返回 90 秒，这条会红）', () => {
  const st = { lastIncomingAt: NOW - 30000 };
  assert.equal(preSleepRemainingMs(st, 90000, NOW), 60000);
});
t('自己最后一次发言更晚时取较新锚点', () => {
  const st = { lastIncomingAt: NOW - 80000, sendTimes: [NOW - 10000] };
  assert.equal(preSleepRemainingMs(st, 90000, NOW), 80000);
});
t('已经等过头 → 0，不返回负数', () => {
  const st = { lastIncomingAt: NOW - 200000 };
  assert.equal(preSleepRemainingMs(st, 90000, NOW), 0);
});
t('窗口配 0 → 恒为 0（显式关掉观察）', () => {
  assert.equal(preSleepRemainingMs({ lastIncomingAt: NOW - 1000 }, 0, NOW), 0);
});

// ── normalizeSpeakerIdsV2 ────────────────────────────────────────────
t('null / undefined / 空 → 空数组（不启用）', () => {
  assert.deepEqual(normalizeSpeakerIdsV2(null), []);
  assert.deepEqual(normalizeSpeakerIdsV2(undefined), []);
  assert.deepEqual(normalizeSpeakerIdsV2(''), []);
});
t('中英文逗号与空格都能拆，脏值丢掉，重复去掉', () => {
  assert.deepEqual(normalizeSpeakerIdsV2('123，456 789'), ['123', '456', '789']);
  assert.deepEqual(normalizeSpeakerIdsV2(['123', '123', '0', '-1', 'null', 456]), ['123', '456']);
});
t('上限 20 个（名单不许无限膨胀）', () => {
  const many = Array.from({ length: 30 }, (_, i) => String(100 + i));
  assert.equal(normalizeSpeakerIdsV2(many).length, 20);
});

// ── hasExplicitEndV2 ────────────────────────────────────────────────
t('最后一条入站是「晚安 / 去忙」→ 有明确道别', () => {
  assert.equal(hasExplicitEndV2({ recentMessages: [{ text: 'hi' }, { text: '晚安啦' }] }), true);
  assert.equal(hasExplicitEndV2({ recentMessages: [{ text: '去吃饭了' }] }), true);
});
t('自己的消息不算道别；没有入站 → false', () => {
  assert.equal(hasExplicitEndV2({ recentMessages: [{ text: '晚安', isSelf: true }] }), false);
  assert.equal(hasExplicitEndV2({ recentMessages: [] }), false);
  assert.equal(hasExplicitEndV2({}), false);
});
t('普通聊天 → false（不能把「你好」当道别）', () => {
  assert.equal(hasExplicitEndV2({ recentMessages: [{ text: '今天吃什么' }] }), false);
});

// ── preSleepWaitMs ──────────────────────────────────────────────────
t('缺省 180 秒；配 0 也回落到缺省（0 不是合法窗口）', () => {
  assert.equal(preSleepWaitMs('group:1', {}), 180000);
  assert.equal(preSleepWaitMs('group:1', { preSleepWaitMs: 0 }), 180000);
  assert.equal(preSleepWaitMs('group:1', { preSleepWaitMs: 60000 }), 60000);
});
t('私聊可单独放宽，但不能比群聊短', () => {
  assert.equal(preSleepWaitMs('private:1', { preSleepWaitMs: 60000, privatePreSleepWaitMs: 300000 }), 300000);
  assert.equal(preSleepWaitMs('private:1', { preSleepWaitMs: 60000, privatePreSleepWaitMs: 10000 }), 60000);
  assert.equal(preSleepWaitMs('group:1', { preSleepWaitMs: 60000, privatePreSleepWaitMs: 300000 }), 60000);
});
t('未知前缀 key 按群聊基线，不采纳私聊窗口（venueOf 等价口径）', () => {
  assert.equal(preSleepWaitMs('unknown-xyz', { preSleepWaitMs: 60000, privatePreSleepWaitMs: 300000 }), 60000);
});

// ── computeWakeSafetyV2 ─────────────────────────────────────────────
t('active / anyMessage / @ / 关键词 / 指定发言人都算 hard', () => {
  assert.equal(computeWakeSafetyV2({ mode: 'active' }, NOW).hard, true);
  assert.equal(computeWakeSafetyV2({ triggers: { anyMessage: true } }, NOW).hard, true);
  assert.equal(computeWakeSafetyV2({ triggers: { atMention: true } }, NOW).hard, true);
  assert.equal(computeWakeSafetyV2({ triggers: { keywords: ['在吗'] } }, NOW).hard, true);
  assert.equal(computeWakeSafetyV2({ triggers: { speakerIds: ['123'] } }, NOW).hard, true);
});
t('空关键词数组不算 hard（不能凭「配了空数组」骗过防永眠）', () => {
  assert.equal(computeWakeSafetyV2({ triggers: { keywords: [] } }, NOW).hard, false);
});
t('有限潜水且 sleepUntil 在未来 → timed；已过期 → 不算', () => {
  assert.equal(computeWakeSafetyV2({ infinite: false, sleepUntil: new Date(NOW + 60000).toISOString() }, NOW).timed, true);
  assert.equal(computeWakeSafetyV2({ infinite: false, sleepUntil: new Date(NOW - 60000).toISOString() }, NOW).timed, false);
  assert.equal(computeWakeSafetyV2({ infinite: true, sleepUntil: new Date(NOW + 60000).toISOString() }, NOW).timed, false);
});
t('probability > 0 算 soft；guaranteed 取三者或', () => {
  const r = computeWakeSafetyV2({ triggers: { probability: 0.3 } }, NOW);
  assert.equal(r.soft, true);
  assert.equal(r.guaranteed, true);
  assert.equal(computeWakeSafetyV2({ triggers: { probability: 0 } }, NOW).guaranteed, false);
});
t('confirmedAt 缺失或超过 24 小时 → stale', () => {
  assert.equal(computeWakeSafetyV2({}, NOW).stale, true);
  assert.equal(computeWakeSafetyV2({ confirmedAt: NOW - 25 * 3600e3 }, NOW).stale, true);
  assert.equal(computeWakeSafetyV2({ confirmedAt: NOW - 3600e3 }, NOW).stale, false);
});
t('恰好 24 小时算「还没过期」（边界是 >，不是 >=）', () => {
  assert.equal(computeWakeSafetyV2({ confirmedAt: NOW - 24 * 3600e3 }, NOW).stale, false);
});

// ── computeResidentBudget ───────────────────────────────────────────
const wake = (resident) => ({ resident });
t('enabled=false → 直接可收尾（关掉驻留预算就别拦人）', () => {
  assert.equal(computeResidentBudget({}, 'group:1', wake({ enabled: false }), NOW).canClose, true);
});
t('没人说话满 idleMs → canClose（这是最常用的一条）', () => {
  const st = { lastIncomingAt: NOW - 60000 };
  const r = computeResidentBudget(st, 'group:1', wake({ idleMs: 45000 }), NOW);
  assert.equal(r.idleHit, true);
  assert.equal(r.canClose, true);
});
t('安静不够 idleMs → 不收尾', () => {
  const r = computeResidentBudget({ lastIncomingAt: NOW - 5000 }, 'group:1', wake({ idleMs: 45000 }), NOW);
  assert.equal(r.idleHit, false);
  assert.equal(r.canClose, false);
});
t('回满 maxSent → 收尾；配 0 表示不限，永远不回满', () => {
  const st = { wakeTurn: { sent: 30, at: NOW } };
  assert.equal(computeResidentBudget(st, 'group:1', wake({ maxSent: 30 }), NOW).canClose, true);
  assert.equal(computeResidentBudget(st, 'group:1', wake({ maxSent: 0 }), NOW).sentHit, false);
});
t('收满 maxIncoming → 收尾；配负数也算不限', () => {
  const st = { wakeTurn: { incoming: 300, at: NOW } };
  assert.equal(computeResidentBudget(st, 'group:1', wake({ maxIncoming: 300 }), NOW).canClose, true);
  assert.equal(computeResidentBudget(st, 'group:1', wake({ maxIncoming: -1 }), NOW).quotaHit, false);
});
t('null 的 hardMaxMs 退回默认 40 分钟：不许漏到 Number(null)=0 被当成「配 0 = 不限」', () => {
  // 空串 '' 杀不掉这个变异：三个条件里 v === '' 那一路没被替换，仍会提前 return；
  // null 才是唯一能区分的输入 —— 漏下去会被 Number(null) 转成 0，再走「<=0 即不限」变成 Infinity。
  assert.equal(computeResidentBudget({}, 'group:1', wake({ hardMaxMs: null }), NOW).hardMaxMs, 40 * 60 * 1000);
  assert.equal(computeResidentBudget({}, 'group:1', wake({ hardMaxMs: '' }), NOW).hardMaxMs, 40 * 60 * 1000);
});
t('私聊热聊豁免：对方刚说话时到量不算收尾', () => {
  const st = { lastIncomingAt: NOW - 5000, wakeTurn: { sent: 99, incoming: 999, at: NOW } };
  const r = computeResidentBudget(st, 'private:1', wake({ maxSent: 30, maxIncoming: 300, idleMs: 45000 }), NOW);
  assert.equal(r.sentHit, false);
  assert.equal(r.quotaHit, false);
  assert.equal(r.canClose, false);
});
t('同一组数字在群里必须收尾（豁免只给私聊，否则热群永不结束）', () => {
  const st = { lastIncomingAt: NOW - 5000, wakeTurn: { sent: 99, incoming: 999, at: NOW } };
  const r = computeResidentBudget(st, 'group:1', wake({ maxSent: 30, maxIncoming: 300, idleMs: 45000 }), NOW);
  assert.equal(r.sentHit, true);
  assert.equal(r.canClose, true);
});
t('hardMaxMs 配空串 → 回落到 40 分钟，不能变成「不限」', () => {
  const r = computeResidentBudget({}, 'group:1', wake({ hardMaxMs: '' }), NOW);
  assert.equal(r.hardMaxMs, 40 * 60 * 1000);
  const hit = computeResidentBudget({ wakeTurn: { at: NOW - 41 * 60 * 1000 } }, 'group:1', wake({ hardMaxMs: '' }), NOW);
  assert.equal(hit.hardHit, true);
});
t('持续时长恰好等于 maxMs → 算到量（边界是 >=）', () => {
  const st = { lastIncomingAt: NOW - 1000, wakeTurn: { at: NOW - 25 * 60 * 1000 } };
  const r = computeResidentBudget(st, 'group:1', wake({ maxMs: 25 * 60 * 1000, idleMs: 45000 }), NOW);
  assert.equal(r.timeHit, true);
  assert.equal(r.canClose, true);
});
t('只有 timeHit 一条成立时也必须收尾（其余三条都为空）', () => {
  const st = { lastIncomingAt: NOW - 1000, wakeTurn: { at: NOW - 30 * 60 * 1000, sent: 0, incoming: 0 } };
  const r = computeResidentBudget(st, 'group:1', wake({ maxMs: 25 * 60 * 1000, idleMs: 45000 }), NOW);
  assert.equal(r.timeHit, true);
  assert.equal(r.idleHit, false);
  assert.equal(r.quotaHit, false);
  assert.equal(r.sentHit, false);
  assert.equal(r.hardHit, false);
  assert.equal(r.canClose, true);
});
t('hardMaxMs 兜底不受热聊豁免影响（防孤儿回合）', () => {
  const st = { lastIncomingAt: NOW - 1000, wakeTurn: { at: NOW - 50 * 60 * 1000 } };
  const r = computeResidentBudget(st, 'private:1', wake({ idleMs: 45000 }), NOW);
  assert.equal(r.hardHit, true);
  assert.equal(r.canClose, true);
});
t('私聊有独立的更紧预算（resident.private 覆盖顶层）', () => {
  const w = { resident: { maxSent: 30, private: { maxSent: 5 } } };
  const st = { wakeTurn: { sent: 5, at: NOW } };
  assert.equal(computeResidentBudget(st, 'private:1', w, NOW).maxSent, 5);
  assert.equal(computeResidentBudget(st, 'group:1', w, NOW).maxSent, 30);
  assert.equal(computeResidentBudget(st, 'unknown-xyz', w, NOW).maxSent, 30);
});
t('unlimited 只看 incoming/maxMs（maxSent 单独看，混进来会误判「全不限」）', () => {
  const r = computeResidentBudget({}, 'group:1', wake({ maxSent: 3 }), NOW);
  assert.equal(r.maxSent, 3);
  assert.equal(r.unlimited, true, '只配了 maxSent 时，条数/时长仍是不限');
});
t('observeMs 不能比 idleMs 短（刚安静 45 秒就睡等于没观察）', () => {
  const r = computeResidentBudget({}, 'group:1', { resident: { idleMs: 90000 }, preSleepWaitMs: 30000 }, NOW);
  assert.equal(r.observeMs, 90000);
});

// ── isPreSleepWaitBlockedByState ────────────────────────────────────
t('预算已经能收尾 → 观察闸直接放行', () => {
  const st = { lastIncomingAt: NOW - 600000 };
  assert.equal(isPreSleepWaitBlockedByState({ st, key: 'group:1', wakeCfg: wake({}), now: NOW }), false);
});
t('刚说完话、预算没到量 → 观察闸拦下', () => {
  const st = { lastIncomingAt: NOW - 1000, sendTimes: [NOW - 1000], preSleepWaitSatisfiedAt: 0 };
  assert.equal(isPreSleepWaitBlockedByState({ st, key: 'group:1', wakeCfg: wake({}), now: NOW }), true);
});
t('没有状态 → 不拦（不能把 null 当「该睡」）', () => {
  assert.equal(isPreSleepWaitBlockedByState({ st: null, key: 'group:1', wakeCfg: {}, now: NOW }), false);
});
t('preSleepWaitEnabled=false → 不拦（显式关掉观察闸）', () => {
  const st = { lastIncomingAt: NOW - 1000, sendTimes: [NOW - 1000] };
  const cfg = { preSleepWaitEnabled: false, resident: {} };
  assert.equal(isPreSleepWaitBlockedByState({ st, key: 'group:1', wakeCfg: cfg, now: NOW }), false);
});
t('最后一条入站是道别 → 不拦（人家说晚安了就别再等窗口）', () => {
  const st = { lastIncomingAt: NOW - 1000, sendTimes: [NOW - 1000], recentMessages: [{ text: '晚安' }] };
  assert.equal(isPreSleepWaitBlockedByState({ st, key: 'group:1', wakeCfg: wake({}), now: NOW }), false);
});

for (const [name, fn] of tests) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}
console.log(`\n${process.exitCode ? '❌' : '✅'} ${pass}/${tests.length} 条断言${process.exitCode ? '' : '通过'}`);