#!/usr/bin/env node
// test-doubao-visit-budget.mjs — 豆包签到「按号每日访问次数 + 拦截不计失败」判据。
// 社区口径（Doubao Dock 官方）：每个账号当天最多自动尝试 3 次；临时错误至少间隔 1 小时重试。
// 从真模块 import + 真脚本/bridge.js 切段真跑，不手抄实现。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 日期必须跟运行时 bjDate() 同源动态取，写死日期会在跨天后误报（2026-12-05 → 12-06 的教训）。
const TODAY = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const MOD = await import(pathToFileURL(path.join(ROOT, 'src', 'doubao-checkin-schedule.mjs')).href);
const WEB = fs.readFileSync(path.join(ROOT, 'scripts', 'doubao-web-checkin.mjs'), 'utf8');
const BRIDGE = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
// 2026-12-15：签到执行体已搬到 checkin-domains.js（bridge.js 只剩 scheduleDoubaoAutoCheckin 一行转发）
const CHECKIN = fs.readFileSync(path.join(ROOT, 'src', 'checkin-domains.js'), 'utf8');
const WEB_LINES = WEB.split(/\r?\n/);
let pass = 0, fail = 0;
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};
function slice(lines, startPred, endPred) {
  const a = lines.findIndex(startPred);
  const b = lines.findIndex(endPred, a + 1);
  assert.ok(a >= 0 && b > a, '找不到切段边界：脚本结构变了要同步改用例');
  return lines.slice(a, b).join('\n');
}

console.log('\n── 模块层：按号次数 + 冷却解耦 ──');

await check('每号每日访问上限 = 3（社区口径）', () => {
  assert.equal(MOD.MAX_VISITS_PER_ACCOUNT_PER_DAY, 3);
});

await check('跨轮瞬错冷却 1h，脚本内单次 retry 仍 60s（两者解耦）', () => {
  assert.equal(MOD.COOLDOWN_MS.transient, 3600_000, '跨轮 transient 要 1h');
  assert.equal(MOD.RETRY_SLEEP_MS, 60_000, '脚本内 retry 不能被拉到 1h（会挂住进程）');
  const f = MOD.classifyFailure([{ status: 'error', reason: '网络错' }]);
  assert.equal(f.kind, 'transient');
  assert.equal(f.cooldownMs, 3600_000, 'classifyFailure 返回的跨轮冷却应是 1h');
  const rot = MOD.decideRotation({ status: 'error', reason: '网络错' });
  assert.equal(rot.action, 'retry');
  assert.equal(rot.cooldownMs, 60_000, 'decideRotation 的 retry 应沿用短避让');
});

await check('visitsExhausted / bumpVisit 真跑：按号独立、到顶拦截、跨天归零', () => {
  let v = {};
  assert.equal(MOD.visitsExhausted(v, 'p1', '2026-12-05'), false);
  for (let i = 0; i < 3; i++) v = MOD.bumpVisit(v, 'p1', '2026-12-05');
  assert.equal(v['2026-12-05'].p1, 3);
  assert.equal(MOD.visitsExhausted(v, 'p1', '2026-12-05'), true, '3 次后该号应拦截');
  assert.equal(MOD.visitsExhausted(v, 'p2', '2026-12-05'), false, '按号独立');
  assert.equal(MOD.visitsExhausted(v, 'p1', '2026-12-06'), false, '跨天归零');
  v = MOD.bumpVisit(v, 'p2', '2026-12-06');
  assert.equal(v['2026-12-06'].p2, 1);
  assert.equal(v['2026-12-05'].p1, 3, 'bump 不能改别天别的号的计数');
});

await check('isVisitBlocked 真跑：控频/并发/浏览器拦截都识别', () => {
  assert.equal(MOD.isVisitBlocked({ result: 'TOO_SOON' }), true);
  assert.equal(MOD.isVisitBlocked({ result: 'LOCKED' }), true);
  assert.equal(MOD.isVisitBlocked({ result: 'BROWSER' }), true);
  assert.equal(MOD.isVisitBlocked({ result: 'success' }), false);
  assert.equal(MOD.isVisitBlocked(null), false);
});

console.log('\n── 脚本层：signOne 真跑（次数到顶不访问活动页）──');

// 切 signOne 真函数段，注入 stub 依赖；page.goto 计数代替真网络。
const SEG = slice(WEB_LINES,
  (l) => l.startsWith('async function signOne('),
  (l) => l.startsWith('(async () => {')
);

function makeSignOne(initialVisits = {}) {
  const state = { visits: initialVisits, gotos: 0, saved: [] };
  const fakePage = {
    setDefaultTimeout() {},
    async goto() { state.gotos += 1; },
  };
  const fakeCtx = {
    async addCookies() {},
    async newPage() { return fakePage; },
    async close() {},
  };
  const fakeBrowser = { async newContext() { return fakeCtx; } };
  const saveVisits = (v) => { state.visits = v; state.saved.push(v); };
  const factory = new Function(
    'MAX_VISITS_PER_ACCOUNT_PER_DAY', 'VISIT_FILE', 'watchCheckinResp', 'sleep',
    'pageText', 'judge', 'findButton', 'humanClick', 'RISK_CODES', 'saveGuard',
    'SHOT_DIR', 'fs', 'path', 'log', 'CLIENT_UA', 'ACTIVITY_URL',
    'visits', 'saveVisits', 'visitsExhausted', 'bumpVisit', 'bjDate',
    `${SEG}\nreturn signOne;`
  );
  const signOne = factory(
    MOD.MAX_VISITS_PER_ACCOUNT_PER_DAY, '/s/state/visits.json',
    () => ({ code: null, message: null, status: null }),
    async () => {},
    async () => '扫码登录 登录态失效', // goto 后立刻判未登录，安全退出，不影响计数验证
    () => 'unknown', async () => null, async () => {},
    [], () => {}, '/s/data/shots',
    { mkdirSync() {} }, path, () => {}, 'UA', 'https://www.doubao.com/pc/agent-explore',
    state.visits, saveVisits, MOD.visitsExhausted, MOD.bumpVisit,
    (at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10)
  );
  return { signOne, fakeBrowser, state };
}

await check('次数未满 → 计数 +1 后访问活动页', async () => {
  const { signOne, fakeBrowser, state } = makeSignOne({});
  const r = await signOne({ profile: 'p1', label: '号1', logged: true, cookies: [] }, {}, fakeBrowser, false);
  assert.equal(state.gotos, 1, '该访问活动页');
  assert.equal(state.visits[TODAY].p1, 1, '访问前应计数');
  assert.equal(state.saved.length, 1, '计数应原子落盘');
});

await check('次数到顶 3 → 返回 budget，不访问活动页（零网络）', async () => {
  const visits = { [TODAY]: { p1: 3 } };
  const { signOne, fakeBrowser, state } = makeSignOne(visits);
  const r = await signOne({ profile: 'p1', label: '号1', logged: true, cookies: [] }, {}, fakeBrowser, false);
  assert.equal(r.status, 'budget', `到顶应返回 budget，实得 ${r.status}`);
  assert.equal(state.gotos, 0, '到顶仍访问了活动页');
  assert.equal(state.saved.length, 0, '到顶不该重复写计数');
});

await check('guard 今日已签 → 幂等回查不计次数、不访问', async () => {
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const guard = { p1: { submitted: { date: today, status: 'success' } } };
  const { signOne, fakeBrowser, state } = makeSignOne({});
  const r = await signOne({ profile: 'p1', label: '号1', logged: true, cookies: [] }, guard, fakeBrowser, false);
  assert.equal(r.status, 'success');
  assert.equal(state.gotos, 0, '已签号不该访问活动页');
  assert.equal(state.saved.length, 0, '已签号不该消耗次数');
});

console.log('\n── 接线防退化 ──');

await check('脚本：次数闸在 page.goto 之前，且预算计数原子写', () => {
  const budget = WEB.indexOf('visitsExhausted(');
  const goto = WEB.indexOf('page.goto(ACTIVITY_URL');
  assert.ok(budget > 0, '缺按号次数闸调用');
  assert.ok(budget < goto, `次数闸(${budget}) 必须在访问活动页(${goto}) 前`);
  assert.ok(WEB.includes('saveVisits('), '预算计数未落盘');
  assert.ok(WEB.includes('budget'), '脚本未处理到顶结果');
});

await check('桥接：控频/并发拦截不计失败、不封顶', () => {
  // 2026-12-15：执行体在 checkin-domains.js 的 runDoubao 里，bridge.js 已无该函数名。
  const lines = CHECKIN.split(/\r?\n/);
  const a = lines.findIndex((l) => l.includes('if (doubaoIsVisitBlocked(st))'));
  assert.ok(a > 0, 'checkin-domains.js 里找不到 doubaoIsVisitBlocked 拦截分支');
  const b = lines.findIndex((l, k) => k > a && l.includes('nextFails'));
  assert.ok(b > a, '拦截分支之后找不到失败累加（nextFails）');
  const seg = lines.slice(a, b).join('\n');
  assert.ok(/不计入失败|被控频/.test(seg), '拦截未留痕');
  assert.ok(/doubaoIsVisitBlocked\(/.test(seg), '切片里没有拦截判定');
  assert.ok(/\breturn\s+st\b/.test(seg), '拦截分支没有 return st，会落到失败累加');
  assert.ok(lines[b].includes('nextFails'), '终点行不是失败累加');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
