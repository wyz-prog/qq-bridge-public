// auditWakeBlocks（src/wake/wake-blocks-audit.js）的行为钉子。
// 为什么需要：这段 2026-12-28 从 bridge-wake-prompt.js 搬出来，搬错的表现是「唤醒审计悄悄不写了」——
// 现场看不出来（异常被吞），只有对账时才发现 wake-blocks.jsonl 断了。所以锁三件事：
// ① 正常情况能写出行、字段齐全；② 按【小节】切分并降序截 14 条；③ stateDir 不可写时不抛异常（吞掉）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { auditWakeBlocks } from '../src/wake/wake-blocks-audit.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-blocks-'));
let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`PASS ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`FAIL ${name} → ${e.message}`);
  }
}

const base = '【身份】我是小吉。【时间感】现在是晚上。【规则】不许外发。';

t('写出一行，字段齐全', () => {
  const sections = auditWakeBlocks({ stateDir: dir, key: 'qq:1', reason: 'private_msg', base });
  assert.ok(Array.isArray(sections) && sections.length === 3, '应量出 3 个小节');
  const raw = fs.readFileSync(path.join(dir, 'wake-blocks.jsonl'), 'utf8').trim();
  const row = JSON.parse(raw);
  assert.equal(row.key, 'qq:1');
  assert.equal(row.reason, 'private_msg');
  assert.equal(row.baseLen, base.length);
  assert.ok(typeof row.at === 'string' && row.at.includes('T'), 'at 应是 ISO 时间');
  assert.equal(row.sections.length, 3);
});

t('小节按长度降序，label 取【】内文字', () => {
  const raw = fs.readFileSync(path.join(dir, 'wake-blocks.jsonl'), 'utf8').trim().split('\n').pop();
  const row = JSON.parse(raw);
  const chars = row.sections.map((s) => s.chars);
  assert.deepEqual(chars, [...chars].sort((a, b) => b - a), '应按 chars 降序');
  assert.deepEqual(row.sections.map((s) => s.label).sort(), ['身份', '规则', '时间感'].sort());
});

t('超过 14 个小节只留最长的 14 条', () => {
  const many = Array.from({ length: 20 }, (_, i) => `【段${i}】${'x'.repeat(i + 1)}`).join('');
  const sections = auditWakeBlocks({ stateDir: dir, key: 'qq:2', reason: 'wake', base: many });
  assert.equal(sections.length, 14);
  assert.equal(sections[0].chars >= sections[13].chars, true);
});

t('stateDir 不可写时不抛异常（审计失败不影响唤醒）', () => {
  const bad = path.join(dir, 'nope', 'deeper');
  const sections = auditWakeBlocks({ stateDir: bad, key: 'qq:3', reason: 'wake', base });
  assert.equal(sections, null);
});

t('base 为空也照写一行（baseLen 0、sections 空）', () => {
  auditWakeBlocks({ stateDir: dir, key: 'qq:4', reason: 'wake', base: '' });
  const raw = fs.readFileSync(path.join(dir, 'wake-blocks.jsonl'), 'utf8').trim().split('\n').pop();
  const row = JSON.parse(raw);
  assert.equal(row.baseLen, 0);
  assert.deepEqual(row.sections, []);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? 'ALL PASS' : 'HAS FAILURE'}（${pass} 过 / ${fail} 挂）`);
process.exit(fail === 0 ? 0 : 1);
