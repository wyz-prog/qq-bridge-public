// 她手上动作没做完时，自主巡检这一轮不开口（2026-12-25）
// 跑法：node scripts/test-focus-busy-gate.mjs
// 覆盖：plan-shadow.focusBusyAt 六种边界 + proactive-check 的 focus 闸（忙时不发、闲着照发、定时器照续）。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { focusBusyAt } from '../src/plan/plan-shadow.js';
import { createScheduleProactiveCheckV2 } from '../src/bridge-proactive-check.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};

// ── 一、focusBusyAt ─────────────────────────────────────────────
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-busy-'));
fs.mkdirSync(path.join(dir, 'autonomous'), { recursive: true });
const writeFocus = (o) => fs.writeFileSync(path.join(dir, 'autonomous', 'focus.json'), JSON.stringify(o), 'utf8');
const now = Date.now();

ok('无文件 → 不忙（fail-open）', focusBusyAt(dir, now).busy === false);

writeFocus({ activity: 'draw', startedAt: now - 60_000, expectedMs: 8 * 60_000 });
ok('inside（还剩 7 分钟）→ 忙', focusBusyAt(dir, now).busy === true && focusBusyAt(dir, now).remainingMs > 0);

writeFocus({ activity: 'draw', startedAt: now - 13 * 60_000, expectedMs: 8 * 60_000 });
ok('超点 5 分钟（≤失效线 10）→ 忙', focusBusyAt(dir, now).busy === true);

writeFocus({ activity: 'draw', startedAt: now - 40 * 60_000, expectedMs: 8 * 60_000 });
ok('超点 32 分钟（>失效线）→ 不忙', focusBusyAt(dir, now).busy === false);

writeFocus({ activity: 'draw', startedAt: now - 60_000, expectedMs: 8 * 60_000, endedAt: now - 1000 });
ok('已结账（endedAt）→ 不忙', focusBusyAt(dir, now).busy === false);

writeFocus({ activity: 'draw', startedAt: now - 60_000 });
ok('没定预计终点 → 不忙', focusBusyAt(dir, now).busy === false);

// 线上真实形态（2026-12-25 23:5x state/autonomous/focus.json 原文）：
// title 是空串、带 cost/costSource/updatedAt、没有 endedAt。
// 老坑：readFocus 曾经把 title 当"有没有在做事"的判据，她开画图那类动作常常不给 title，
// 结果整条判成 no-focus（3 天 150 次里大半是这么来的）。这里钉住"title 空不影响判定"。
const liveShape = {
  activity: 'screenshot', title: '', cost: 0.3, costSource: 'her',
  startedAt: now - 60_000, expectedMs: 15 * 60_000, updatedAt: now - 60_000
};
writeFocus(liveShape);
ok('线上真实形态（title 空串 + cost 字段）→ 照常判忙', focusBusyAt(dir, now).busy === true);
ok('线上真实形态 → 剩余时间算对（14 分钟）', Math.abs(focusBusyAt(dir, now).remainingMs - 14 * 60_000) < 1000);

writeFocus({ ...liveShape, startedAt: now - 40 * 60_000 });
ok('线上真实形态但超点 25 分钟 → 不忙（过失效线）', focusBusyAt(dir, now).busy === false);

// ── 二、巡检闸：忙时不开口 ──────────────────────────────────────
// 工厂给最小巡检间隔设了 60 秒下限，真实等不动；这里把 setTimeout 换成"立刻排队"，
// 每个用例限 3 次，防止 scheduleProactiveCheckV2 自排导致无限递归。
const realRandom = Math.random;
const realSetTimeout = globalThis.setTimeout;
Math.random = () => 0; // 让概率闸必过，只测 focus 闸
let budget = 0;
globalThis.setTimeout = (fn) => {
  if (budget-- > 0) queueMicrotask(() => { try { fn(); } catch (e) { console.log('timer 内异常:', e?.message); } });
  return { unref() {} };
};

const build = (focusBusy, notes = []) => {
  budget = 3;
  const st = { lastIncomingAt: 0, proactiveTimer: null, recentMessages: [], wakeConfig: {} };
  const calls = [];
  const factory = createScheduleProactiveCheckV2({
    isDeepSleep: () => false,
    lastPeerMessageAtV2: () => Date.now(),
    log: () => {},
    logThrottled: (k, ttl, msg) => { if (msg) notes.push(String(msg)); },
    wakeThrottle: () => ({ proactiveFactor: 1 }),
    resolveAffinityConfig: () => ({}),
    proactiveHasReasonV2: () => '',
    isSessionAllowedInCurrentMode: () => true,
    getSocialV2State: () => st,
    ensureWakeableV2: () => {},
    groupBudgetOf: () => ({ tier: 'ok' }),
    harvestIntoStateV2: () => {},
    smoothIntimacyV2: () => {},
    intimacyDetailOfV2: () => ({ score: 0 }),
    isConversationBusyV2: () => false,
    emotionProactiveFactorV2: () => ({ factor: 1, fatigue: 0, anger: 0, sadness: 0 }),
    kickMindWebSearch: () => null,
    sendWakePromptV2: (k, r) => { calls.push(r); return Promise.resolve(); },
    cfg: { socialV2: { proactive: { enabled: true, checkIntervalMinMs: 60000, checkIntervalMaxMs: 60001, idleThresholdMs: 1000, probability: 1, studyProbability: 0 } } },
    socialV2: { paused: false },
    currentMode: 'reserved2',
    affinityStore: { settleAll: () => {} },
    focusBusyOf: focusBusy
  });
  budget = 3;
  factory('group:test');
  return { st, calls };
};

const a = build(() => ({ busy: true, remainingMs: 5 * 60_000, activity: 'draw' }));
const b = build(() => ({ busy: false, remainingMs: 0, activity: '' }));
await new Promise((r) => realSetTimeout(r, 50));

ok('她在忙 → 不发自主唤醒', a.calls.length === 0, `实际 ${a.calls.length} 次`);
ok('她闲着 → 照常发', b.calls.length >= 1, `实际 ${b.calls.length} 次`);
ok('忙时仍续了下一轮巡检（没把定时器丢掉）', !!a.st.proactiveTimer);

// ── 三、注入断了要说出来，不许静默失效 ─────────────────────────
const notes = [];
const c = build(null, notes); // 不传 focusBusyOf
await new Promise((r) => realSetTimeout(r, 50));
Math.random = realRandom;
globalThis.setTimeout = realSetTimeout;
ok('没注入 → 照常发（不因此停摆）', c.calls.length >= 1, `实际 ${c.calls.length} 次`);
ok('没注入 → 打一条缺失告警', notes.some((n) => n.includes('focusBusyOf 缺失')), JSON.stringify(notes));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
