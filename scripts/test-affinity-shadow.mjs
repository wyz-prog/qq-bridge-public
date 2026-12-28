#!/usr/bin/env node
// test-affinity-shadow.mjs — 影子判定模块的回归测试（2026-11-26）
//
// 说明：Case 2/3 会**真的调百炼**（embeddings + 可能 LLM），需要网络与凭据；
// 没凭据时该用例会跳过（记 SKIP 而不是 FAIL），其余用例仍能跑。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAffinityShadow } from '../src/affinity/affinity-shadow.js';
import { readBailianKey } from '../src/bailian-api.js';

let pass = 0, skip = 0;
function ok(name, fn) {
  try { fn(); pass += 1; console.log('  PASS ' + name); }
  catch (e) { console.error('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; }
}
function skipCase(name, why) { skip += 1; console.log('  SKIP ' + name + '（' + why + '）'); }

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/(\w:)/, '$1'), '..');
const ROWS = 'affinity-semantic-shadow.jsonl';
const STATE = 'affinity-shadow-state.json';

function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aff-shadow-'));
  fs.mkdirSync(path.join(dir, 'data', 'affinity-eval'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data', 'affinity-eval', 'sample-index.json'),
    path.join(dir, 'data', 'affinity-eval', 'sample-index.json'));
  return dir;
}

console.log('好感度·影子模式');

ok('默认关闭：不写任何影子流水', async () => {
  const dir = tempRoot();
  const sh = createAffinityShadow({ root: dir, config: {}, log: () => {} });
  await sh.judgeMessage('group:t', '甲', '呵呵，你真胖');
  assert.equal(fs.existsSync(path.join(dir, 'state', ROWS)), false, '关闭时不该产生流水');
  assert.equal(sh.config.enabled, false);
});

ok('关闭时 stats() 返回安全空值', () => {
  const dir = tempRoot();
  const sh = createAffinityShadow({ root: dir, config: {}, log: () => {} });
  const s = sh.stats();
  assert.equal(s.enabled, false);
  assert.equal(s.used, 0);
  assert.ok(s.labels && typeof s.labels === 'object');
});

const hasKey = !!readBailianKey();
if (!hasKey) {
  skipCase('开启时写影子流水并给出标签', '没有 BAILIAN_API_KEY 凭据');
  skipCase('预算用尽后跳过并计数', '没有 BAILIAN_API_KEY 凭据');
} else {
  ok('开启时写影子流水并给出标签', async () => {
    const dir = tempRoot();
    const sh = createAffinityShadow({ root: dir, config: { socialV2: { affinityShadow: { enabled: true, dailyBudget: 5 } } }, log: () => {} });
    await sh.judgeMessage('group:t', '甲', '呵呵，水里的是鳄鱼的主场，你进去是加餐', { prev: [{ text: '刚那条报错又来了' }] });
    const file = path.join(dir, 'state', ROWS);
    assert.ok(fs.existsSync(file), '应写出影子流水');
    const row = JSON.parse(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)[0]);
    assert.equal(row.sender, '甲');
    assert.ok('label' in row, '要有 label 字段');
    assert.ok('method' in row, '要有 method 字段（向量还是 LLM 判的）');
    assert.ok(row.word && typeof row.word.attack === 'boolean', '要记词表判定以便比对');
    assert.ok(typeof row.disagree === 'boolean', '要记是否分歧');
    const s = sh.stats();
    assert.ok(s.used >= 1, '预算计数要增加');
  });

  ok('预算用尽后跳过并计数', async () => {
    const dir = tempRoot();
    const sh = createAffinityShadow({ root: dir, config: { socialV2: { affinityShadow: { enabled: true, dailyBudget: 1 } } }, log: () => {} });
    await sh.judgeMessage('group:t', '甲', '第一条', {});
    await sh.judgeMessage('group:t', '乙', '第二条', {});
    const s = sh.stats();
    assert.ok(s.skipped >= 1, '超预算应记 skipped');
    const lines = fs.readFileSync(path.join(dir, 'state', ROWS), 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 1, '超预算不应再写流水');
  });
}

console.log('');
console.log('结果：' + pass + ' PASS / ' + skip + ' SKIP' + (process.exitCode ? '（有 FAIL）' : ''));
