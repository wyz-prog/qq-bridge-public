/**
 * 判据：共享日记的作用域显式映射 + 审计视图（对齐 mem0 的 user/agent/run 三分）。
 * 门禁要求：记忆类改动必须有反向用例（旧条目缺字段回退、脏数据不崩、不改流水/dedup/渲染）。
 */
import assert from 'node:assert/strict';
import {
  memScopeOf, scopeOverview, dedupKey, contentHash, renderJournalSection,
} from './shared-journal.mjs';

let pass = 0;
const t = (name, fn) => {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + ' :: ' + e.message); process.exitCode = 1; }
};

const T = Date.UTC(2026, 11, 10, 12, 0, 0);

// ---- 正向：三分映射 ----
t('partner → user（跟人走，老大亲口说的）', () => {
  assert.equal(memScopeOf({ who: 'partner', source: 'qq' }).actor, 'user');
  assert.equal(memScopeOf({ who: 'partner', source: 'home' }).id, 'user:home');
});

t('self → agent（跟本体走，我方说过的）', () => {
  assert.equal(memScopeOf({ who: 'self', source: 'autonomous' }).actor, 'agent');
  assert.equal(memScopeOf({ who: 'self', source: 'wechat' }).id, 'agent:wechat');
});

t('source 保留为 run 维（窗口来源不丢）', () => {
  for (const s of ['qq', 'home', 'wechat', 'autonomous']) {
    assert.equal(memScopeOf({ who: 'self', source: s }).channel, s);
  }
});

// ---- 反向用例 1：旧条目缺字段回退，不抛错（append-only 兼容）----
t('反向：旧条目无 who/source → unknown，不崩', () => {
  assert.deepEqual(memScopeOf({ text: '老条目' }), { actor: 'unknown', channel: 'unknown', id: 'unknown:unknown' });
  assert.deepEqual(memScopeOf({}), { actor: 'unknown', channel: 'unknown', id: 'unknown:unknown' });
  assert.equal(memScopeOf(null).actor, 'unknown');
  assert.equal(memScopeOf(undefined).actor, 'unknown');
});

t('反向：脏 who 值不误判成 user/agent', () => {
  for (const w of ['other', '', 'PARTNER', null, 0, {}]) {
    assert.equal(memScopeOf({ who: w, source: 'qq' }).actor, 'unknown', `who=${String(w)}`);
  }
});

// ---- 审计视图 ----
t('审计：三维分布计数正确', () => {
  const rows = [
    { who: 'partner', source: 'qq', ts: T },
    { who: 'self', source: 'qq', ts: T },
    { who: 'partner', source: 'home', ts: T },
    { who: 'self', source: 'autonomous', ts: T },
  ];
  const ov = scopeOverview(rows, T);
  assert.equal(ov.total, 4);
  assert.equal(ov.byActor.user, 2);
  assert.equal(ov.byActor.agent, 2);
  assert.equal(ov.byActor.unknown, 0);
  assert.deepEqual(ov.byChannel, { qq: 2, home: 1, autonomous: 1 });
});

t('审计：陈旧度边界（正好 24h 不算旧，超 1ms 才算）', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(scopeOverview([{ who: 'self', ts: T - day }], T).stale, 0);
  assert.equal(scopeOverview([{ who: 'self', ts: T - day - 1 }], T).stale, 1);
});

// ---- 反向用例 2：脏数据不污染审计 ----
t('反向：脏 ts / null 条目不崩、不计陈旧', () => {
  const rows = [
    { who: 'self', ts: 'bad' },
    { who: 'partner', ts: NaN },
    null,
    undefined,
    { who: 'self', ts: -5 },
    { who: 'self', ts: T },
  ];
  const ov = scopeOverview(rows, T);
  assert.equal(ov.total, 6, '条目总数照计（含脏行，反映流水真实规模）');
  assert.equal(ov.stale, 0, '脏 ts 一律不计陈旧');
  assert.equal(ov.oldestTs, T, '最早有效 ts 取干净值');
});

t('反向：scopeOverview 非数组入参返回空视图', () => {
  const ov = scopeOverview(null, T);
  assert.equal(ov.total, 0);
  assert.deepEqual(ov.byActor, { agent: 0, user: 0, unknown: 0 });
  assert.deepEqual(ov.byChannel, {});
  assert.equal(ov.stale, 0);
});

// ---- 反向用例 3：不破坏既有机制（dedup / 渲染文本）----
t('不破坏：dedupKey 与 contentHash 行为不变', () => {
  const e = { source: 'qq', scope: 'owner-private', who: 'partner', text: '今晚给你修通道', ts: T };
  assert.equal(contentHash('今晚给你修通道'), contentHash('今晚给你修通道'));
  assert.notEqual(contentHash('今晚给你修通道'), contentHash('今晚给你修别的'));
  assert.equal(dedupKey(e), ['qq', 'owner-private', 'partner', contentHash(e.text), Math.floor(T / (5 * 60 * 1000))].join('|'));
});

t('不破坏：渲染仍带来源身份标签且不含作用域字段', () => {
  const rows = [
    { who: 'partner', source: 'qq', scope: 'owner-private', text: '今晚给你修通道', ts: T },
    { who: 'self', source: 'home', scope: 'home-private', text: '两只手都在', ts: T + 1 },
  ];
  const s = renderJournalSection(rows, T);
  assert.ok(s.includes('[QQ·'), '来源标签保留');
  assert.ok(s.includes('[家·'), '来源标签保留');
  assert.ok(!s.includes('actor='), '不把内部作用域字段泄进人格文本');
  assert.ok(!s.includes('memScope'), '内部标签不进人格文本');
});

console.log(`\n结果 ${pass}/${pass + (process.exitCode ? 1 : 0)} 通过`);
