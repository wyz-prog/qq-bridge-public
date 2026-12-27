// 判据：主动社交 outbox（P1）+ 创作回路（P2）的纯函数行为。
// 不依赖 bridge harness——直接 import 真实 lib，用内存 fs 注入，零真实写盘。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as outbox from '../src/autonomous/autonomous-outbox-lib.js';
import * as creative from '../src/autonomous/autonomous-creative-lib.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.log('  ✗ ' + name + '\n      ' + String(e?.message ?? e)); }
}
async function checkAsync(name, fn) {
  try { await fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.log('  ✗ ' + name + '\n      ' + String(e?.message ?? e)); }
}

// 内存文件系统：满足 mkdirSync/writeFileSync/renameSync/readFileSync
function memFs() {
  const m = new Map();
  return {
    _m: m,
    mkdirSync() {},
    writeFileSync(p, d) { m.set(path.normalize(p), String(d)); },
    renameSync(a, b) { m.set(path.normalize(b), m.get(path.normalize(a))); m.delete(path.normalize(a)); },
    readFileSync(p) {
      const v = m.get(path.normalize(p));
      if (v === undefined) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
      return v;
    }
  };
}
const ON = { autonomous: { outbox: { enabled: true, sandbox: false, allowedTargets: ['group:<group-id>'], maxPerDay: 2, minGapMs: 0, dedupeWindowMs: 0, quietFromHour: 0, quietToHour: 0 } } };
const OFF = { autonomous: {} };

console.log('\n[P1 outbox]');
check('默认关闭：drainGate=disabled', () => {
  assert.equal(outbox.drainGate({ cfg: OFF, fsImpl: memFs() }).reason, 'disabled');
});
check('总闸开但沙箱未关：sandbox 拦截', () => {
  const c = { autonomous: { outbox: { enabled: true, allowedTargets: ['group:1'] } } };
  assert.equal(outbox.drainGate({ cfg: c, fsImpl: memFs() }).reason, 'sandbox');
});
check('事件白名单：非法 kind 被拒', () => {
  const r = outbox.enqueue({ cfg: OFF, event: { kind: 'hack', reason: 'x' }, fsImpl: memFs() });
  assert.equal(r.ok, false);
  assert.match(r.reason, /kind-not-allowed/);
});
check('enqueue 写入合法事件 + 去重', () => {
  const f = memFs();
  const a = outbox.enqueue({ cfg: ON, event: { kind: 'experience', reason: 'r1', text: '画画', target: 'group:<group-id>' }, at: 1000, fsImpl: f });
  assert.equal(a.ok, true);
  assert.equal(a.item.status, 'pending');
  const b = outbox.enqueue({ cfg: ON, event: { kind: 'experience', reason: 'r1', text: '画画' }, at: 2000, fsImpl: f });
  // dedupeWindowMs=0 时不去重，验证窗口内判重另设
  assert.equal(b.ok, true);
  const DED = { autonomous: { outbox: { ...ON.autonomous.outbox, dedupeWindowMs: 999999 } } };
  const c = outbox.enqueue({ cfg: DED, event: { kind: 'experience', reason: 'r1', text: 'x' }, at: 3000, fsImpl: f });
  assert.equal(c.reason, 'duplicate');
});
check('目标白名单：未列目标被 dropped', () => {
  const r = outbox.enqueue({ cfg: ON, event: { kind: 'message', reason: 'r2', target: 'group:999' }, at: 1000, fsImpl: memFs() });
  assert.equal(r.item.status, 'dropped');
});
check('免打扰跨午夜区间正确', () => {
  const Q = { autonomous: { outbox: { quietFromHour: 23, quietToHour: 7 } } };
  assert.equal(outbox.isQuietHour(23, Q), true);
  assert.equal(outbox.isQuietHour(3, Q), true);
  assert.equal(outbox.isQuietHour(12, Q), false);
  assert.equal(outbox.isQuietHour(23, ON), false); // 0-0 = 不设免打扰
});
check('pickDue 返回最早 pending + markSent 标 sent', () => {
  const f = memFs();
  outbox.enqueue({ cfg: ON, event: { kind: 'experience', reason: 'a', text: 'A', target: 'group:<group-id>' }, at: 1000, fsImpl: f });
  outbox.enqueue({ cfg: ON, event: { kind: 'audit', reason: 'b', text: 'B', target: 'group:<group-id>' }, at: 2000, fsImpl: f });
  const due = outbox.pickDue({ cfg: ON, at: 3000, fsImpl: f });
  assert.equal(due.ok, true);
  assert.equal(due.item.text, 'A');
  const m = outbox.markSent({ cfg: ON, ids: [due.item.id], outcome: 'ok', at: 3000, fsImpl: f });
  assert.equal(m.changed, 1);
});

console.log('\n[P2 creative]');
check('默认关闭：无创作动作、gate=disabled', () => {
  assert.deepEqual(creative.creativeActions(OFF), []);
  assert.equal(creative.creativeGate({ cfg: OFF, fsImpl: memFs() }).reason, 'disabled');
});
check('显式开后动作列出 draw/sing', () => {
  const c = { autonomous: { creative: { enabled: true, draw: { enabled: true }, sing: { enabled: true } } } };
  assert.deepEqual(creative.creativeActions(c), ['draw', 'sing']);
});
check('主题无源不编造：creativeTheme 返回 null', () => {
  const t = creative.creativeTheme({ root: '/nonexistent', cfg: OFF, fsImpl: memFs() });
  assert.equal(t, null);
});
check('creativeTheme 复用 pickTheme 真实源', () => {
  const f = memFs();
  const seedPath = path.normalize('/r/state/interest-seeds.json');
  f.writeFileSync(seedPath, JSON.stringify({ _derivedAt: Date.now(), _ranking: [{ seed: '画画', hits: 5 }] }));
  const cfg = { autonomous: { interest: { seedsFile: 'state/interest-seeds.json', weightDriven: false } } };
  const t = creative.creativeTheme({ root: '/r', cfg, fsImpl: f, at: Date.now() });
  assert.ok(t && t.text === '画画', '应拿到真实主题');
});
check('planCreative 目标落 playground 内 + prompt 带主题（Agnes POST 锚点不编码 prompt）', () => {
  const c = { autonomous: { creative: { enabled: true, draw: { enabled: true }, dryRun: true } } };
  const p = creative.planCreative({ action: 'draw', theme: { text: '画一只小鲸' }, cfg: c, root: '/r', at: 1234, fsImpl: memFs() });
  assert.equal(p.ok, true);
  assert.ok(p.target.split(/[\\/]/).includes('playground'), p.target);
  assert.match(p.target, /draw-1234\.png$/);
  // 2026-12-10：切到 Agnes 后 requestUrl 是端点锚点，prompt 走 POST body，不进 URL。
  assert.equal(p.prompt, '画一只小鲸');
  assert.equal(p.requestUrl, 'https://api.agnes-ai.cn/v1');
  assert.ok(!/%/.test(p.requestUrl), 'Agnes 锚点不该带 URL 编码的 prompt');
});
check('sing 歌库为空不编造曲目', () => {
  const c = { autonomous: { creative: { enabled: true, sing: { enabled: true, library: '/no/songs.json' } } } };
  const p = creative.planCreative({ action: 'sing', cfg: c, root: '/r', at: 1234, fsImpl: memFs() });
  assert.equal(p.song, null);
});
check('renderCreativeOrder 无主题写诚实留空', () => {
  const s = creative.renderCreativeOrder({ action: 'draw', theme: null, dryRun: true }, { at: 1000 });
  assert.match(s, /无兴趣源/);
});
await checkAsync('executors draw dryRun 写委托单、不联网', async () => {
  const c = { autonomous: { creative: { enabled: true, draw: { enabled: true }, dryRun: true } } };
  const f = memFs();
  const ex = creative.createCreativeExecutors({ cfg: c, root: '/r', fsImpl: f, fetchImpl: () => { throw new Error('不应联网'); } });
  const r = await ex.draw({ intent: { content: '小鲸', target: '/r/playground/draw-x.png' }, at: 1000 });
  assert.equal(r.meta.dryRun, true);
  assert.match(r.target, /\.md$/);
});
await checkAsync('executors draw 非 dryRun 用注入 fetch 写图', async () => {
  const c = { autonomous: { creative: { enabled: true, draw: { enabled: true }, dryRun: false } } };
  const f = memFs();
  const fakeFetch = async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
  const ex = creative.createCreativeExecutors({ cfg: c, root: '/r', fsImpl: f, fetchImpl: fakeFetch });
  const r = await ex.draw({ intent: { content: '小鲸', target: '/r/playground/draw-y.png' }, at: 1000 });
  assert.equal(r.meta.dryRun, false);
  assert.match(r.target, /\.png$/);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
