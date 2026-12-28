// 断档事实（outage）验收：她要能说出「我刚回来，之前不在多久」，且只在保鲜期内说。
// 2026-12-16。隔离运行：所有事件写进临时目录，跑完删，不碰真事件流。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { buildIdentityFacts, identityFactsToState, humanDuration, OUTAGE_FRESH_MS } from '../src/identity/identity-facts.mjs';
import { renderIdentityAnchor } from '../src/identity/identity-anchor.mjs';
import { appendRuntimeEvent, readRuntimeEvents } from '../src/runtime/runtime-event-log.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-outage-'));
const evt = path.join(dir, 'runtime-events.jsonl');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e?.message}`); }
}
const now = Date.now();

t('humanDuration 分档', () => {
  assert.equal(humanDuration(30_000), '不到一分钟');
  assert.equal(humanDuration(12 * 60_000), '12 分钟');
  assert.equal(humanDuration((7 * 60 + 11) * 60_000), '7 小时 11 分钟');
  assert.equal(humanDuration(2 * 24 * 60 * 60_000), '2 天');
});

t('outage 事件能落盘并被读回', () => {
  const r = appendRuntimeEvent(evt, {
    type: 'outage', status: 'observed', at: now - 60_000,
    from: now - 60_000 - 26 * 60_000, to: now - 60_000,
    source_ref: 'test', dedupeKey: 'outage:test-1', reason: '启动失败'
  }, now - 60_000);
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  const evs = readRuntimeEvents(evt);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'outage');
  assert.equal(evs[0].ms, 26 * 60_000);
});

t('同 dedupeKey 不重复写', () => {
  const r = appendRuntimeEvent(evt, {
    type: 'outage', status: 'observed', at: now, from: now - 26 * 60_000, to: now,
    source_ref: 'test', dedupeKey: 'outage:test-1'
  }, now);
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(readRuntimeEvents(evt).length, 1);
});

t('非法 outage（to<=from）被拒', () => {
  const r = appendRuntimeEvent(evt, { type: 'outage', status: 'observed', at: now, from: now, to: now - 1 }, now);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid');
});

t('身份事实投影出「刚离开过」', () => {
  appendRuntimeEvent(evt, { type: 'venue-enter', status: 'observed', at: now - 30_000, venue: 'qq', source_ref: 'test' }, now - 30_000);
  const facts = buildIdentityFacts(evt, { now });
  const o = facts.find((f) => f.predicate === '刚离开过');
  assert.ok(o, '缺 outage 事实');
  assert.equal(o.object, '26 分钟');
  assert.equal(o.fresh, true);
  const st = identityFactsToState(facts);
  assert.equal(st.outage.ms, 26 * 60_000);
});

t('锚点在保鲜期内说出断档', () => {
  const facts = buildIdentityFacts(evt, { now });
  const line = renderIdentityAnchor(identityFactsToState(facts));
  assert.match(line, /^我是小吉，我现在在 QQ。我刚回来，之前不在 26 分钟。$/);
});

t('过期断档不再提（>6 小时）', () => {
  const facts = buildIdentityFacts(evt, { now: now + OUTAGE_FRESH_MS + 60_000 });
  const st = identityFactsToState(facts);
  assert.equal(st.outage, undefined);
  const line = renderIdentityAnchor(st);
  // 场所事实到这里也已经过期（QQ 5 分钟阈值），时态降级是预期行为；
  // 本条只验「断档不再被提起」。
  assert.doesNotMatch(line, /刚回来|之前不在/);
  assert.match(line, /我是小吉，我(现在|刚才)在 QQ。/);
});

t('没有断档时锚点不编', () => {
  const clean = path.join(dir, 'clean.jsonl');
  appendRuntimeEvent(clean, { type: 'venue-enter', status: 'observed', at: now, venue: 'home', source_ref: 'test' }, now);
  const facts = buildIdentityFacts(clean, { now });
  assert.equal(facts.find((f) => f.kind === 'outage'), undefined);
  assert.equal(renderIdentityAnchor(identityFactsToState(facts)), '我是小吉，我现在在家。');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '✅' : '❌'} outage 验收：pass ${pass} / fail ${fail}（临时目录已删）`);
process.exit(fail === 0 ? 0 : 1);
