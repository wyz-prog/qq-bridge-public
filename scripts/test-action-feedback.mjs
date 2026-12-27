// 动作失败回执（action-failed）验收：她说了话没送出去，自己要能知道，且只在短保鲜期内提。
// 2026-12-16。隔离运行：事件写临时目录，跑完删，不碰真事件流。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { buildIdentityFacts, identityFactsToState, ACTION_FAIL_FRESH_MS } from '../src/identity/identity-facts.mjs';
import { renderIdentityAnchor } from '../src/identity/identity-anchor.mjs';
import { appendRuntimeEvent, readRuntimeEvents } from '../src/runtime/runtime-event-log.mjs';
import { noteActionFailed, resetForTest, ACTION_FAIL_COALESCE_MS } from '../src/action-feedback.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-action-'));
const evt = path.join(dir, 'runtime-events.jsonl');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e?.message}`); }
}
const now = Date.now();

t('action-failed 事件能落盘并被读回', () => {
  const r = appendRuntimeEvent(evt, {
    type: 'action-failed', status: 'observed', at: now - 30_000,
    action: '发消息', detail: '超时 15s', channel: 'group:123456', source_ref: 'test'
  }, now - 30_000);
  assert.equal(r.ok, true);
  const evs = readRuntimeEvents(evt);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'action-failed');
  assert.equal(evs[0].action, '发消息');
  assert.equal(evs[0].channel, 'group:123456');
});

t('缺 action 的 action-failed 被拒（不写空事实）', () => {
  const r = appendRuntimeEvent(evt, { type: 'action-failed', status: 'observed', at: now }, now);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid');
});

t('noteActionFailed 真的写事件（指定文件）', () => {
  resetForTest();
  const before = readRuntimeEvents(evt).length;
  const r = noteActionFailed({ action: '发消息', detail: 'fetch failed', channel: 'private:138', key: 'private:138', at: now + 1000, eventsFile: evt });
  assert.equal(r.ok, true);
  assert.equal(readRuntimeEvents(evt).length, before + 1);
});

t(`${ACTION_FAIL_COALESCE_MS / 1000} 秒内同会话只记一条（反复断开不刷屏）`, () => {
  resetForTest();
  const before = readRuntimeEvents(evt).length;
  const base = now + 10 * 60_000;
  const a = noteActionFailed({ action: '发消息', detail: 'x', channel: 'group:9', key: 'group:9', at: base, eventsFile: evt });
  const b = noteActionFailed({ action: '发消息', detail: 'y', channel: 'group:9', key: 'group:9', at: base + 5_000, eventsFile: evt });
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.equal(b.coalesced, true);
  assert.equal(readRuntimeEvents(evt).length, before + 1);
});

t('身份事实投影出「刚没做成」', () => {
  const facts = buildIdentityFacts(evt, { now: now + 20_000 });
  const f = facts.find((x) => x.predicate === '刚没做成');
  assert.ok(f, '缺动作失败事实');
  assert.equal(f.object, '发消息');
  assert.equal(f.fresh, true);
  const st = identityFactsToState(facts);
  assert.equal(st.actionFailure.action, '发消息');
});

t('锚点在保鲜期内说出「刚才那句没发出去」', () => {
  const facts = buildIdentityFacts(evt, { now: now + 20_000 });
  const line = renderIdentityAnchor(identityFactsToState(facts));
  assert.match(line, /刚才那句没发出去（发消息没成/);
  assert.match(line, /^我是小吉，/);
});

t(`过期（>${ACTION_FAIL_FRESH_MS / 60_000} 分钟）不再提`, () => {
  // 注意事件流里有两条：一条在 now-30s，一条在 now+10min（合并测试写的）。
  // 要两条都过期，now 必须超过「最晚那条 + 保鲜期」，所以取 3 倍。
  const facts = buildIdentityFacts(evt, { now: now + 3 * ACTION_FAIL_FRESH_MS });
  const st = identityFactsToState(facts);
  assert.equal(st.actionFailure, undefined);
  assert.doesNotMatch(renderIdentityAnchor(st), /没发出去/);
});

t('没有失败时锚点不编', () => {
  resetForTest();
  const clean = path.join(dir, 'clean.jsonl');
  appendRuntimeEvent(clean, { type: 'venue-enter', status: 'observed', at: now, venue: 'home', source_ref: 'test' }, now);
  const facts = buildIdentityFacts(clean, { now });
  assert.equal(facts.find((f) => f.kind === 'action'), undefined);
  assert.equal(renderIdentityAnchor(identityFactsToState(facts)), '我是小吉，我现在在家。');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '✅' : '❌'} 动作失败回执验收：pass ${pass} / fail ${fail}（临时目录已删）`);
process.exit(fail === 0 ? 0 : 1);
