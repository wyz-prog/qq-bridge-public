// 在家日记那一行：只念最近一篇第一段、今明两天、场合边界（2026-12-20）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDiaryLine } from '../src/wake/wake-diary.js';

const NOW = Date.parse('2026-12-20T00:12:00+08:00');
const dir = mkdtempSync(join(tmpdir(), 'diary-'));
const write = (name, body) => writeFileSync(join(dir, name), body, 'utf8');

test('私聊（owner）念最近一篇第一段，180 字封顶', () => {
  write('2026-12-19.md', '# 标题\n今天把房间收拾了，心情松快了一点。\n\n第二段不该被念到。\n');
  const line = buildDiaryLine({ diaryDir: dir, now: NOW, owner: true });
  assert.match(line, /^【我在家写的日记】12-19：今天把房间收拾了/);
  assert.doesNotMatch(line, /第二段不该被念到/);
});

test('超过两天的旧日记不念，返回空串', () => {
  rmSync(join(dir, '2026-12-19.md'), { force: true });
  write('2026-12-17.md', '这是三天前的旧事，不能冒充昨天。\n');
  assert.equal(buildDiaryLine({ diaryDir: dir, now: NOW, owner: true }), '');
});

test('非私聊场合只承认写过，不摊开内容', () => {
  rmSync(join(dir, '2026-12-17.md'), { force: true });
  write('2026-12-19.md', '私密的日记内容，群里不该看见。\n');
  const line = buildDiaryLine({ diaryDir: dir, now: NOW });
  assert.match(line, /【我在家写的日记】12-19 写了/);
  assert.doesNotMatch(line, /私密的日记内容/);
});

test('空目录 / 读不到一律返回空串，不添乱', () => {
  const empty = mkdtempSync(join(tmpdir(), 'diary-empty-'));
  assert.equal(buildDiaryLine({ diaryDir: empty, now: NOW, owner: true }), '');
  assert.equal(buildDiaryLine({ now: NOW, owner: true }), '');
});
