// P0 陈旧事实主动失效判据（2026-12-08）
// 借鉴 MOMENTO 2606.00832（agent 把历史当可靠代理、不重新验证当前状态）
//      Memora 2604.20006（FAMA 惩罚用失效记忆）
// 核心：venue 事实带 at 时间戳，超时没新证据就必须降时态——
//       不删事实（不丢信息），但不许再说「我现在在 QQ」，改成「我刚才在 QQ」。
//       QQ 每 20 秒一条事件，阈值短；home/playground 久无活动正常，阈值长。
// 被测模块可通过 IDENTITY_FACTS_MODULE / IDENTITY_ANCHOR_MODULE 覆盖（仅供反向验证）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FACTS_URL = process.env.IDENTITY_FACTS_MODULE
  ? pathToFileURL(path.resolve(process.env.IDENTITY_FACTS_MODULE)).href
  : pathToFileURL(path.resolve('src/identity/identity-facts.mjs')).href;
const ANCHOR_URL = process.env.IDENTITY_ANCHOR_MODULE
  ? pathToFileURL(path.resolve(process.env.IDENTITY_ANCHOR_MODULE)).href
  : pathToFileURL(path.resolve('src/identity/identity-anchor.mjs')).href;
const facts = await import(FACTS_URL);
const anchor = await import(ANCHOR_URL);

const { buildIdentityFacts, identityFactsToState, queryIdentityFacts, VENUE_STALE_MS } = facts;

// 造事件日志夹具：now 固定，避免判据依赖真实时钟。
function makeEvents(events) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-stale-'));
  const file = path.join(dir, 'runtime-events.jsonl');
  fs.writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { dir, file };
}
const evt = (venue, at, extra = {}) => ({ type: 'venue-enter', venue, at, status: 'observed', source_ref: 'qq-message', ...extra });
const T = 1_700_000_000_000; // 固定基准 now

test('D1 新鲜 QQ 事件：事实不 stale，锚点说「我现在在 QQ」', () => {
  const { dir, file } = makeEvents([evt('qq', T - 1000)]);
  try {
    const list = buildIdentityFacts(file, { now: T });
    const v = list.find((f) => f.predicate === '此刻在');
    assert.ok(v, '必须有 venue 事实');
    assert.equal(v.venue, 'qq');
    assert.notEqual(v.stale, true, '1 秒前的事件不算 stale');
    const line = anchor.renderIdentityAnchor(identityFactsToState(list));
    assert.match(line, /我现在在 QQ/, '新鲜时说「我现在在 QQ」');
    assert.doesNotMatch(line, /我刚才在/, '新鲜时不说「刚才」');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D2 陈旧 QQ 事件：事实标 stale，锚点降时态为「我刚才在 QQ」', () => {
  const { dir, file } = makeEvents([evt('qq', T - (VENUE_STALE_MS.qq + 60_000))]);
  try {
    const list = buildIdentityFacts(file, { now: T });
    const v = list.find((f) => f.predicate === '此刻在');
    assert.ok(v, 'stale 也必须保留事实，不许删');
    assert.equal(v.object, 'QQ', 'stale 保留场所文案，不丢信息');
    assert.equal(v.stale, true, '超时事件必须标 stale');
    const state = identityFactsToState(list);
    assert.equal(state.venueStale, true, 'state 必须带上 stale 标记供锚点消费');
    const line = anchor.renderIdentityAnchor(state);
    assert.doesNotMatch(line, /我现在在 QQ/, '陈旧时禁止再说「我现在在 QQ」');
    assert.match(line, /我刚才在 QQ/, '陈旧时必须降时态为「刚才」');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D3 补一条新事件后立刻恢复「我现在在 QQ」（不是永久降级）', () => {
  const old = T - (VENUE_STALE_MS.qq + 60_000);
  const { dir, file } = makeEvents([evt('qq', old), evt('qq', T - 1000)]);
  try {
    const list = buildIdentityFacts(file, { now: T });
    const v = list.find((f) => f.predicate === '此刻在');
    assert.equal(v.stale, false, '最后一条是新的，整体不 stale');
    assert.equal(v.at, T - 1000, 'venue 取最后一条事件的时间');
    assert.match(anchor.renderIdentityAnchor(identityFactsToState(list)), /我现在在 QQ/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D4 分场所阈值：家 30 分钟不算 stale、QQ 30 分钟算 stale', () => {
  const age = 30 * 60 * 1000;
  const { dir, file } = makeEvents([evt('home', T - age)]);
  try {
    const v = buildIdentityFacts(file, { now: T }).find((f) => f.predicate === '此刻在');
    assert.notEqual(v.stale, true, '家久无活动正常，30 分钟不能算 stale');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  const d2 = makeEvents([evt('qq', T - age)]);
  try {
    const v = buildIdentityFacts(d2.file, { now: T }).find((f) => f.predicate === '此刻在');
    assert.equal(v.stale, true, 'QQ 30 分钟没消息算 stale');
  } finally { fs.rmSync(d2.dir, { recursive: true, force: true }); }
});

test('D5 不传 now 时保持 S3 确定性：两次投影逐字一致、不标 stale', () => {
  const { dir, file } = makeEvents([evt('qq', T - 10 * 86_400_000)]);
  try {
    const a = buildIdentityFacts(file);
    const b = buildIdentityFacts(file);
    assert.deepEqual(a, b, '同日志两次投影必须逐字一致（红线：不掺 Date.now()）');
    assert.notEqual(a.find((f) => f.predicate === '此刻在').stale, true, '无 now 时不判 stale');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D6 检索不丢 stale 事实（降时态 ≠ 删事实）', () => {
  const { dir, file } = makeEvents([evt('qq', T - (VENUE_STALE_MS.qq + 60_000))]);
  try {
    const list = buildIdentityFacts(file, { now: T });
    const got = queryIdentityFacts(list, '你现在在哪');
    assert.equal(got.length, 1, '问「在哪」必须仍能检索到 stale 的 venue 事实');
    assert.equal(got[0].stale, true, '检索结果必须保留 stale 标记');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
