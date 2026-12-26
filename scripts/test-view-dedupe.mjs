#!/usr/bin/env node
// test-view-dedupe.mjs — 控制台投影去重判据（TDD 先红）。
// 根因：
//   ① memory 的 dedupeMemory 只按 normText 全等去重，漏掉「短文本是长文本子串」的语义重复
//      （如「感受是连着的，甜和疼都得收…」整条躺在「会哭会笑是一套的…感受是连着的…」里）。
//   ② timeline 的 dedupe key 含 target，12 次 DECIDE reason 完全相同、只是笔记名不同 → 全留。
// 修法：子串包含去重（带最小长度门槛防误吞）+ 时间线按 reason 合并并带真实 occurrences 计数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const V = await import(pathToFileURL(path.join(ROOT, 'src', 'autonomous', 'autonomous-view-lib.js')).href);
const { buildTimeline, buildMemoryWall } = V;
let pass = 0, fail = 0;
const test = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ok ${name}`); }
  catch (e) { fail += 1; console.log(`  not ok ${name}\n      ${e?.message ?? e}`); }
};
const STATE = path.join(ROOT, 'state');

// ── memory 子串去重 ────────────────────────────────────────────────
function memFixture(dir) {
  const sleep = path.join(dir, 'sleep');
  fs.mkdirSync(sleep, { recursive: true });
  fs.writeFileSync(path.join(sleep, 'learned-context.json'), JSON.stringify({
    insights: [
      { id: 'long', text: '会哭会笑是一套的，真感受就得连难受一起收。感受是连着的，甜和疼都得收，不能只挑好的留。', kind: 'perspective', at: '2026-12-06T00:00:00.000Z', history: [{ reason: '改过一次', at: '2026-12-05T00:00:00.000Z' }] },
      { id: 'short', text: '感受是连着的，甜和疼都得收，不能只挑好的留。', kind: 'perspective', at: '2026-12-06T01:00:00.000Z', evidence: '原话证据' },
      { id: 'other', text: '今天把碗洗了，顺手擦了灶台。', kind: 'habit', at: '2026-12-06T02:00:00.000Z' }
    ]
  }));
  return dir;
}
function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vd-'));
}

console.log('\n── memory 子串去重 ──');
test('M① 短文本是长文本子串 → 合并成 1 条', () => {
  const d = memFixture(tmp());
  const cards = buildMemoryWall(d);
  assert.equal(cards.length, 2, `应合并成 2 条（长的 + other），实得 ${cards.length}`);
  assert.ok(cards.some((c) => c.id === 'long'), '保留信息更全的长条');
});
test('M② 合并保留 evidence，不丢修正 history', () => {
  const d = memFixture(tmp());
  const card = buildMemoryWall(d).find((c) => c.id === 'long');
  assert.ok(card, '长条应保留');
  assert.equal(card.evidence, '原话证据', '被丢条的 evidence 应并进来');
  assert.ok((card.history || []).some((h) => h.reason === '改过一次'), 'history 不能丢');
});
test('M③ 短文本不被误吞（<12 字独立经历保留）', () => {
  const d = tmp();
  const sleep = path.join(d, 'sleep');
  fs.mkdirSync(sleep, { recursive: true });
  fs.writeFileSync(path.join(sleep, 'learned-context.json'), JSON.stringify({
    insights: [
      { id: 'tiny', text: '我愣了一下。', at: '2026-12-06T00:00:00.000Z' },
      { id: 'long', text: '我愣了一下，然后他把清单递过来，说这是唯一真源。', at: '2026-12-06T01:00:00.000Z' }
    ]
  }));
  const cards = buildMemoryWall(d);
  assert.equal(cards.length, 2, `短条(<12字)不应被吞，实得 ${cards.length}`);
});
test('M④ 完全无关的条目都保留', () => {
  const d = memFixture(tmp());
  const cards = buildMemoryWall(d);
  assert.ok(cards.some((c) => c.text.includes('碗洗了')), '无关条目保留');
});
test('M⑤ 语义近似（同一件事的 insight+episode 措辞不同）合并', () => {
  const d = tmp();
  const sleep = path.join(d, 'sleep');
  fs.mkdirSync(sleep, { recursive: true });
  fs.writeFileSync(path.join(sleep, 'learned-context.json'), JSON.stringify({
    insights: [
      { id: 'ins', text: '我不再靠感觉说应该是这儿，拿证据说话，有点上瘾。今天头一回拿证据说话，有点上瘾。', at: '2026-12-06T00:00:00.000Z' }
    ]
  }));
  fs.mkdirSync(path.join(d, 'life-line'), { recursive: true });
  fs.writeFileSync(path.join(d, 'life-line', 'store.json'), JSON.stringify({
    episodes: [
      { id: 'ep', what: '以前老靠感觉说应该是这儿，今天头一回拿证据说话，有点上瘾。', when: '2026-12-06T01:00:00.000Z' }
    ]
  }));
  const cards = buildMemoryWall(d);
  assert.equal(cards.length, 1, `语义近似应合并成 1 条，实得 ${cards.length}`);
});

// ── timeline 按 reason 合并 ────────────────────────────────────────
const row = (seq, event, reason, target, ts) => ({
  seq, event, module: event === 'DECIDE' ? 'intent' : 'exec',
  ts: ts ?? new Date(1796000000000 + seq * 1000).toISOString(),
  detail: { reason, target }
});
console.log('\n── timeline 合并 ──');
test('T① 同 reason 不同 target 的 3 次 DECIDE 合并成 1 条带 occurrences=3', () => {
  const rows = [1, 2, 3].map((i) => row(i, 'DECIDE', '空闲且过冷却，做一件白名单内的小事', `note-${i}.md`));
  const tl = buildTimeline(rows);
  assert.equal(tl.length, 1, `应合并成 1 条，实得 ${tl.length}`);
  assert.equal(tl[0].occurrences, 3, '真实出现次数 3');
});
test('T② 不同 reason 不合并', () => {
  const tl = buildTimeline([row(1, 'DECIDE', '甲', 'a.md'), row(2, 'DECIDE', '乙', 'b.md')]);
  assert.equal(tl.length, 2);
});
test('T③ HOMECOMING 无 reason 不受影响', () => {
  const tl = buildTimeline([row(1, 'HOMECOMING', '', '')]);
  assert.equal(tl.length, 1);
  assert.equal(tl[0].event, 'HOMECOMING');
});
test('T④ 12 次重复的 DECIDE/EXECUTE 合并后压到 3 项', () => {
  // 固定夹具，不依赖当前投影文件（投影会被刷新，判据必须稳定）。
  const rows = [];
  for (let i = 0; i < 12; i++) {
    rows.push(row(i * 3, 'DECIDE', '空闲且过冷却，做一件白名单内的小事', `note-${i}.md`));
    rows.push(row(i * 3 + 1, 'EXECUTE', '空闲且过冷却，做一件白名单内的小事', `note-${i}.md`));
    rows.push(row(i * 3 + 2, 'HOMECOMING', '', ''));
  }
  const before = rows.length;
  const after = buildTimeline(rows);
  assert.equal(before, 36);
  assert.equal(after.length, 3, `36 项重复时间线应压到 3 项，实得 ${after.length}`);
  assert.equal(after.find((x) => x.event === 'DECIDE').occurrences, 12);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
