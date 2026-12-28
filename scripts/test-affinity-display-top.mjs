#!/usr/bin/env node
// test-affinity-display-top.mjs — 好感度「只显示前十、账本全量」（2026-11-27 老大拍板）
//
// 守三条：
//   1. 展示层排序：好感分 desc → 最近说话时间 desc。
//   2. 只截**展示**：rankAffinityRows 返回前十，但账本里的人一个都不少。
//   3. markSeen 只更新已有记录的 lastSeen，不新建记录（不把路过的群友填进账本）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rankAffinityRows, createAffinityStore, resolveAffinityConfig } from '../src/affinity/affinity-lib.js';

let pass = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; }
}

const NOW = Date.now();

console.log('好感度·只显示前十（账本全量）');

ok('排序：好感分高的在前', () => {
  const rows = [{ sender: 'a', score: 60, lastSeen: NOW }, { sender: 'b', score: 90, lastSeen: 1 }];
  const { top } = rankAffinityRows(rows, 10);
  assert.equal(top[0].sender, 'b');
});

ok('同分时最近说话的在前', () => {
  const rows = [{ sender: 'a', score: 60, lastSeen: 1 }, { sender: 'b', score: 60, lastSeen: NOW }];
  const { top } = rankAffinityRows(rows, 10);
  assert.equal(top[0].sender, 'b');
});

ok('只截展示：top 是十条，total 是全量', () => {
  const rows = Array.from({ length: 17 }, (_, i) => ({ sender: '人' + i, score: 60, lastSeen: NOW - i }));
  const { top, total } = rankAffinityRows(rows, 10);
  assert.equal(top.length, 10);
  assert.equal(total, 17, '总数必须是全量，不能被截掉');
});

ok('账本里的人一个不少（展示不删数据）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-full-'));
  const store = createAffinityStore(path.join(dir, 'affinity.json'), { log: () => {} });
  const acfg = resolveAffinityConfig({ socialV2: { affinity: {} } });
  for (let i = 0; i < 12; i += 1) {
    store.recordKindness('group:g', '人' + i, acfg, NOW + i * 1000, { reason: '夸', snippet: 'x' });
  }
  const snap = store.snapshot();
  assert.equal(Object.keys(snap.people).length, 12, '账本应仍是 12 人');
  const rows = Object.entries(snap.people).map(([id, rec]) => ({ id, score: rec.score, lastSeen: rec.lastSeen }));
  assert.equal(rankAffinityRows(rows, 10).top.length, 10);
  assert.equal(rankAffinityRows(rows, 10).total, 12);
});

ok('markSeen 只更新已有记录，不新建', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-seen-'));
  const store = createAffinityStore(path.join(dir, 'affinity.json'), { log: () => {} });
  const acfg = resolveAffinityConfig({ socialV2: { affinity: {} } });
  assert.equal(store.markSeen('group:g', '路人', NOW), false, '没有账目的人不该新建记录');
  store.recordKindness('group:g', '熟人', acfg, NOW, { reason: '夸', snippet: 'x' });
  assert.equal(store.markSeen('group:g', '熟人', NOW + 1000), true);
  assert.equal(Object.keys(store.snapshot().people).length, 1);
});

console.log('\n合计 ' + pass + ' PASS');
if (process.exitCode) console.error('有失败用例');
