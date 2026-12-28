#!/usr/bin/env node
// test-streak-decay.mjs — 健康层「连败数随窗口衰减」回归（2026-11-08）
// 背景：streakBad 原来是全生命周期累计值，events 却按 windowMs 裁剪，
// 重启恢复时也只搬窗口内事件，导致 11 小时前的失败至今多扣 18 分。
// 【2026-12-19】拆分后健康层已散进 src/bridge-smart-regulate-cfg.js / bridge-record-tier-outcome.js /
// bridge-state.js 等 5 个模块，原先「从 bridge.js 切一段源码塞进 new Function」的做法不再成立
// （切片边界跨文件，拼进去的片段还会带别的模块的 export）。改为直接装配线上同一批工厂，
// 断言一条不改 —— 测的仍是生产实现，只是入口从「切片」换成「真导出」。
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { SMART_REGULATE_DEFAULTS } from '../src/bridge-pure.js';
import { streaksFromEvents } from '../src/bridge-pure-utils-more.js';
import { tierHealth } from '../src/bridge-state.js';
import { tierHealthScore } from '../src/bridge-islands-peel-1.js';
import { createSmartRegulateCfg } from '../src/bridge-smart-regulate-cfg.js';
import { createRecordTierOutcome } from '../src/bridge-record-tier-outcome.js';
import { readBridgeSource } from './lib/bridge-source.mjs';

const _ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 下面三条「源码不变量」仍要读原文，但函数已分散在多个模块 → 用读写适配层，别再硬编码 bridge.js。
const SRC = readBridgeSource();
function blockAfter(startSig, endSig, max = 0) {
  const i = SRC.indexOf(startSig);
  if (i < 0) return '';
  const sep = SRC.indexOf('\n// ══ ', i);
  const cands = [endSig ? SRC.indexOf(endSig, i) : -1, sep].filter((v) => v > i);
  let j = cands.length ? Math.min(...cands) : SRC.length;
  if (max) j = Math.min(j, i + max);
  return SRC.slice(i, j);
}


let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

function harness(config) {
  const cfg = { dsh: config === undefined ? {} : { smartRegulate: config } };
  // 【2026-12-19】装配线上同一批工厂：smartRegulateCfg 读 cfg，recordTierOutcome 写真实 tierHealth。
  const smartRegulateCfg = createSmartRegulateCfg({ cfg, SMART_REGULATE_DEFAULTS });
  // 工厂直接返回函数本身（不是 { recordTierOutcome }），与 stage 里的解构口径一致。
  const recordTierOutcome = createRecordTierOutcome({
    tierHealth,
    streaksFromEvents,
    smartRegulateCfg,
    scheduleTierHealthSave: () => {}, // 本用例只验内存里的衰减口径，不落盘
  });
  return { smartRegulateCfg, tierHealth, recordTierOutcome, tierHealthScore, streaksFromEvents };
}
const baseCfg = {
  enabled: true, mode: 'apply', minDwellMs: 120000,
  hysteresis: 15, avoidBelow: 60, recoverAbove: 75,
  neverPaid: true, respectProtected: true, windowMs: 3600000, logWindowMs: 600000,
};
const now = Date.now();
const ev = (t, kind) => ({ t, kind, ms: 0 });

console.log('\n── 纯函数：连成/连败由窗口内事件派生 ──');
check('空数组 / 非数组 → 0/0', () => {
  const h = harness(baseCfg);
  assert.deepStrictEqual(h.streaksFromEvents([]), { streakOk: 0, streakBad: 0 });
  assert.deepStrictEqual(h.streaksFromEvents(null), { streakOk: 0, streakBad: 0 });
});
check('尾部连续成功 → streakOk 计数、streakBad=0', () => {
  const h = harness(baseCfg);
  assert.deepStrictEqual(h.streaksFromEvents([ev(now - 3000, 'ok'), ev(now - 2000, 'ok'), ev(now - 1000, 'ok')]), { streakOk: 3, streakBad: 0 });
});
check('成功后再失败 → 只数尾部连续失败', () => {
  const h = harness(baseCfg);
  const r = h.streaksFromEvents([ev(now - 4000, 'ok'), ev(now - 3000, 'ok'), ev(now - 2000, 'quota'), ev(now - 1000, 'other')]);
  assert.deepStrictEqual(r, { streakOk: 0, streakBad: 2 });
});
check('失败后恢复成功 → 只数尾部连续成功', () => {
  const h = harness(baseCfg);
  const r = h.streaksFromEvents([ev(now - 3000, 'hard'), ev(now - 2000, 'ok'), ev(now - 1000, 'ok')]);
  assert.deepStrictEqual(r, { streakOk: 2, streakBad: 0 });
});
check('事件乱序落盘 → 按 t 排序后判定，不被数组顺序骗过', () => {
  const h = harness(baseCfg);
  const ordered = [ev(now - 3000, 'ok'), ev(now - 2000, 'throttle'), ev(now - 1000, 'quota')];
  const shuffled = [ordered[2], ordered[0], ordered[1]];
  assert.deepStrictEqual(h.streaksFromEvents(shuffled), h.streaksFromEvents(ordered));
  assert.deepStrictEqual(h.streaksFromEvents(shuffled), { streakOk: 0, streakBad: 2 });
});
check('单条失败 → streakBad=1（不做 +1 累计）', () => {
  const h = harness(baseCfg);
  assert.deepStrictEqual(h.streaksFromEvents([ev(now, 'hard')]), { streakOk: 0, streakBad: 1 });
});

console.log('\n── 打点路径：窗口裁剪后 streak 必须自洽 ──');
check('旧事件被裁掉 + 新成功 → streakBad 归零，不再背着历史惩罚', () => {
  const h = harness(baseCfg);
  h.tierHealth.set('p/old', {
    events: Array.from({ length: 5 }, (_, i) => ev(now - 7200000 + i, 'quota')),
    streakOk: 0, streakBad: 5, lastAt: now - 7200000, lastOkAt: 0, ewmaMs: 0,
  });
  const s = h.recordTierOutcome('p/old', 'ok', 500);
  assert.strictEqual(s.events.length, 1);
  assert.strictEqual(s.streakBad, 0);
  assert.strictEqual(s.streakOk, 1);
  assert.ok(s.lastOkAt > 0);
});
check('窗口内连续 3 次失败 → streakBad=3 且等于 events 条数', () => {
  const h = harness(baseCfg);
  h.recordTierOutcome('p/bad', 'quota');
  h.recordTierOutcome('p/bad', 'throttle');
  const s = h.recordTierOutcome('p/bad', 'other');
  assert.strictEqual(s.streakBad, 3);
  assert.strictEqual(s.streakBad, s.events.length);
  assert.strictEqual(s.streakOk, 0);
});
check('失败后一次成功 → streakBad=0 / streakOk=1', () => {
  const h = harness(baseCfg);
  h.recordTierOutcome('p/mix', 'hard');
  const s = h.recordTierOutcome('p/mix', 'ok');
  assert.strictEqual(s.streakBad, 0);
  assert.strictEqual(s.streakOk, 1);
});

console.log('\n── 评分路径：不信任落盘的旧 streak ──');
check('脏快照（1 条近期失败 + streakBad=5）与干净快照同分', () => {
  const h = harness(baseCfg);
  const events = [ev(now - 1000, 'throttle')];
  const dirty = h.tierHealthScore({ events, streakOk: 0, streakBad: 5, lastOkAt: 0 }, now);
  const clean = h.tierHealthScore({ events, streakOk: 0, streakBad: 1, lastOkAt: 0 }, now);
  assert.strictEqual(dirty, clean, '落盘的累计 streakBad 不得再影响评分');
});
check('窗口外旧失败 + streakBad=5 → 中性 70，不被历史污染', () => {
  const h = harness(baseCfg);
  const score = h.tierHealthScore({ events: [ev(now - 7200000, 'quota')], streakBad: 5, lastOkAt: 0 }, now, { windowMs: 3600000 });
  assert.strictEqual(score, 70);
});
check('连败惩罚仍然生效：3 条近期失败比 1 条分更低', () => {
  const h = harness(baseCfg);
  const one = h.tierHealthScore({ events: [ev(now, 'hard')], streakBad: 1 }, now);
  const three = h.tierHealthScore({ events: [ev(now - 3000, 'hard'), ev(now - 2000, 'hard'), ev(now - 1000, 'hard')], streakBad: 3 }, now);
  assert.ok(three < one, `期望 ${three} < ${one}`);
});

console.log('\n── 源码不变量：三条路径都走派生函数 ──');
check('recordTierOutcome 调用 streaksFromEvents', () => {
  const block = blockAfter('function recordTierOutcome(', 'function tierHealthScore(');
  assert.ok(block.length > 0, '找不到 recordTierOutcome 源码');
  // 2026-11-16：断言从字面量 streaksFromEvents(s.events) 放宽为 streaksFromEvents(solid。
  // 原因：recordTierOutcome 现在先 solid = s.events.filter((e) => (e?.w ?? 1) >= 1) 再派生 ——
  // 探针的弱信号（w<1）不得伪造连击/连败。语义仍是「按本档事件派生」，只是先剔掉弱信号，
  // 原断言钉精确字面量等于把一次正当的收紧判成红。
  assert.ok(block.includes('streaksFromEvents(solid'),
    'recordTierOutcome 必须按 solid（强信号）派生 streak');
  // 同时守住「solid 从哪来」：必须是由 s.events 按权过滤，不能偷偷换成落盘 streak 或全量账本。
  assert.ok(/const\s+solid\s*=\s*s\.events\.filter\(/.test(block),
    'solid 必须由 s.events 过滤得到');
  assert.ok(/Number\(e\?\.w\s*\?\?\s*1\)\s*>=\s*1/.test(block),
    'solid 的过滤条件必须是 w >= 1，否则探针弱信号会伪造连击');
});
check('tierHealthScore 调用 streaksFromEvents(recent)', () => {
  const block = blockAfter('function tierHealthScore(', 'function providerFromErrorType(');
  assert.ok(block.length > 0, '找不到 tierHealthScore 源码');
  // 2026-11-16：断言从「字面量 streaksFromEvents(recent)」放宽为「前缀 recent」。
  // 原因：tierHealthScore 现在传的是 recent.filter((e) => Number(e?.w ?? 1) >= 1)，
  // 目的是「探针弱信号（w<1）不制造假连击」—— 语义仍是「按窗口内事件派生」，
  // 只是先剔掉弱信号。原断言钉的是精确字面量，等于把一次正当的行为收紧判成红。
  // 放宽后仍然守住真正的不变量：必须走这个纯函数、且入参必须来自 recent 而非全量 events。
  assert.ok(block.includes('streaksFromEvents(recent'),
    'tierHealthScore 必须用窗口内 recent 派生 streak，不能拿全量 events 或落盘 streak 直接用');
});
check('重启恢复：先按窗口 filter，再用保留事件重算 streak', () => {
  // 【2026-12-19】loadModelChainState 已搬进 src/bridge-model-chain-state.js，取到模块边界或 7000 字符为止。
  const block = blockAfter('function loadModelChainState(', null, 7000);
  assert.ok(block.length > 0, '找不到 loadModelChainState 源码');
  assert.ok(block.includes('.filter((e) => e && Date.now() - Number(e.t || 0) < win)'));
  assert.ok(block.includes('const streaks = streaksFromEvents(events);'));
  assert.ok(block.includes('streakBad: streaks.streakBad'));
});

console.log(`\n健康层连败衰减回归：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
