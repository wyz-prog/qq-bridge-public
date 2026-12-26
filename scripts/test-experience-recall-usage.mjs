// 召回后用上了（experience-recall-usage）单测。
// 判据只认「事件」：open 记给过哪些 id，used 记哪条后来被印证；配对要过 ttl + sid 两道闸。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recallUsePath, recordRecallOpen, markRecallUsed, recallUsageStats, RECALL_USE_DEFAULTS } from '../src/experience/experience-recall-usage.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'recall-use-'));
let pass = 0; const fails = [];
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push([name, e.message]); } };

const HOUR = 60 * 60 * 1000;

t('open 写进 experience/recall-use.jsonl', () => {
  const d = tmp();
  assert.equal(recordRecallOpen(d, { ids: ['a', 'b'], query: '私聊发不出去' }), true);
  const rows = fs.readFileSync(recallUsePath(d), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].k, 'open');
  assert.deepEqual(rows[0].ids, ['a', 'b']);
  assert.equal(rows[0].qlen, 6);
});

t('ids 去重、去空、超上限截断', () => {
  const d = tmp();
  const many = Array.from({ length: 40 }, (_, i) => `id-${i}`);
  recordRecallOpen(d, { ids: ['a', 'a', '', null, ...many] });
  const rows = fs.readFileSync(recallUsePath(d), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].ids.length, RECALL_USE_DEFAULTS.maxIds);
  assert.equal(rows[0].ids.filter((x) => x === 'a').length, 1);
});

t('空手召回也记（空手率本身是信息）', () => {
  const d = tmp();
  recordRecallOpen(d, { ids: [], query: '没这个词' });
  const s = recallUsageStats(d);
  assert.equal(s.opened, 1);
  assert.equal(s.empty, 1);
  assert.equal(s.batchRate, null);
});

t('markRecallUsed 命中 ttl 内的 open', () => {
  const d = tmp();
  const at = Date.now();
  recordRecallOpen(d, { ids: ['a', 'b'], at });
  assert.equal(markRecallUsed(d, { ids: ['b'], why: 'reinforce', at: at + 1000 }), 1);
  const s = recallUsageStats(d);
  assert.equal(s.batchesUsed, 1);
  assert.equal(s.itemUsed, 1);
});

t('超出 ttl 不算', () => {
  const d = tmp();
  const at = Date.now();
  recordRecallOpen(d, { ids: ['a'], at });
  assert.equal(markRecallUsed(d, { ids: ['a'], at: at + RECALL_USE_DEFAULTS.ttlMs + HOUR }), 0);
  assert.equal(recallUsageStats(d).batchesUsed, 0);
});

t('sid 不同不算（别人通道查回来的不能算她用上）', () => {
  const d = tmp();
  const at = Date.now();
  recordRecallOpen(d, { ids: ['a'], sid: 'qq:111', at });
  assert.equal(markRecallUsed(d, { ids: ['a'], sid: 'qq:222', at: at + 100 }), 0);
  assert.equal(markRecallUsed(d, { ids: ['a'], sid: 'qq:111', at: at + 200 }), 1);
});

t('任一方无 sid 时放行（老数据不炸）', () => {
  const d = tmp();
  const at = Date.now();
  recordRecallOpen(d, { ids: ['a'], sid: '', at });
  assert.equal(markRecallUsed(d, { ids: ['a'], sid: 'qq:1', at: at + 100 }), 1);
});

t('没有对应 open 时 markRecallUsed 返回 0，不补记', () => {
  const d = tmp();
  const before = (() => { try { return fs.readFileSync(recallUsePath(d), 'utf8'); } catch { return ''; } })();
  assert.equal(markRecallUsed(d, { ids: ['zzz'] }), 0);
  const after = (() => { try { return fs.readFileSync(recallUsePath(d), 'utf8'); } catch { return ''; } })();
  assert.equal(after, before);
});

t('ids 为空直接返回 0', () => {
  const d = tmp();
  recordRecallOpen(d, { ids: ['a'] });
  assert.equal(markRecallUsed(d, { ids: [] }), 0);
});

t('同一批里多条被用上，批次只算 1', () => {
  const d = tmp();
  const at = Date.now();
  recordRecallOpen(d, { ids: ['a', 'b', 'c'], at });
  markRecallUsed(d, { ids: ['a'], at: at + 10 });
  markRecallUsed(d, { ids: ['b'], at: at + 20 });
  const s = recallUsageStats(d);
  assert.equal(s.batchesUsed, 1);
  assert.equal(s.itemUsed, 2);
  assert.equal(s.itemTotal, 3);
});

t('批次数与条目数分别算，rate 截到 3 位', () => {
  const d = tmp();
  const at = Date.now();
  recordRecallOpen(d, { ids: ['a'], at });
  recordRecallOpen(d, { ids: ['b'], at: at + 10 });
  recordRecallOpen(d, { ids: ['c'], at: at + 20 });
  markRecallUsed(d, { ids: ['a'], at: at + 30 });
  const s = recallUsageStats(d);
  assert.equal(s.opened, 3);
  assert.equal(s.withIds, 3);
  assert.equal(s.batchesUsed, 1);
  assert.equal(s.batchRate, 0.333);
  assert.equal(s.itemRate, 0.333);
});

t('坏行跳过，不影响统计', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'experience'), { recursive: true });
  fs.writeFileSync(recallUsePath(d), 'not json\n{"k":"open","at":1,"ids":["a"]}\n\n');
  const s = recallUsageStats(d);
  assert.equal(s.opened, 1);
});

t('账本超过 keep 行滚成 .1，不无限涨', () => {
  const d = tmp();
  for (let i = 0; i < 6; i++) recordRecallOpen(d, { ids: [`i${i}`] }, { keep: 5 });
  assert.equal(fs.existsSync(`${recallUsePath(d)}.1`), true);
  const lines = fs.readFileSync(recallUsePath(d), 'utf8').trim().split('\n').filter(Boolean).length;
  assert.ok(lines <= 5, `滚动后应 ≤5 行，实际 ${lines}`);
});

t('目录不存在也能写（自动建）', () => {
  const d = path.join(tmp(), 'deep', 'state');
  assert.equal(recordRecallOpen(d, { ids: ['a'] }), true);
});

t('stateDir 不可写时返回 false，不抛', () => {
  const d = tmp();
  const file = path.join(d, 'blocked');
  fs.writeFileSync(file, 'x');
  assert.equal(recordRecallOpen(path.join(file, 'sub'), { ids: ['a'] }), false);
});

t('统计在空账本上是零值且 rate 为 null', () => {
  const s = recallUsageStats(tmp());
  assert.equal(s.opened, 0);
  assert.equal(s.batchRate, null);
  assert.equal(s.itemRate, null);
  assert.equal(s.total, 0);
});

t('配对不上的 used 行不算进条目录（否则率会虚高过 1）', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'experience'), { recursive: true });
  fs.writeFileSync(recallUsePath(d), '{"k":"used","at":1,"ids":["x"],"why":"manual"}\n');
  const s = recallUsageStats(d);
  assert.equal(s.itemUsed, 0);
  assert.equal(s.batchesUsed, 0);
});

if (fails.length) {
  console.log(`\n召回用上率：${pass} 通过 / ${fails.length} 失败`);
  for (const [n, m] of fails) console.log(`  ✗ ${n}\n    ${m}`);
  process.exit(1);
}
console.log(`\n召回用上率：${pass} 通过 / 0 失败`);