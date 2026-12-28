// 家里今天摘要那一行：最近一条当天摘要、要点截断、场合边界（2026-12-20）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync as _rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHomeDigestLine } from '../src/wake/wake-home-digest.js';

const NOW = Date.parse('2026-12-20T00:12:00+08:00');
const dir = mkdtempSync(join(tmpdir(), 'digest-'));
const fileOf = (name, lines) => { const p = join(dir, name); writeFileSync(p, lines.join('\n'), 'utf8'); return p; };

test('私聊念最近一条当天摘要的前三条要点', () => {
  const p = fileOf('digest.jsonl', [
    JSON.stringify({ turnId: 'day:2026-12-19', text: '· 聊了明天的安排\n· 定了早点睡\n· 记了三件待办\n· 第四条不该出现' }),
    JSON.stringify({ turnId: 'day:2026-12-20', text: '· 今天把账对了\n· 约了傍晚散步' }),
  ]);
  const line = buildHomeDigestLine({ digestFile: p, now: NOW, owner: true });
  assert.match(line, /^【家里今天】12-20：今天把账对了；约了傍晚散步/);
  assert.doesNotMatch(line, /第四条不该出现/);
});

test('超过两天的旧摘要不念，返回空串', () => {
  const p = fileOf('old.jsonl', [JSON.stringify({ turnId: 'day:2026-12-17', text: '三天前的旧事。' })]);
  assert.equal(buildHomeDigestLine({ digestFile: p, now: NOW, owner: true }), '');
});

test('非私聊场合不念内容，返回空串', () => {
  const p = fileOf('group.jsonl', [JSON.stringify({ turnId: 'day:2026-12-20', text: '家里的话。' })]);
  assert.equal(buildHomeDigestLine({ digestFile: p, now: NOW }), '');
});

test('读不到 / 空文件返回空串', () => {
  const empty = mkdtempSync(join(tmpdir(), 'digest-empty-'));
  assert.equal(buildHomeDigestLine({ digestFile: join(empty, 'nope.jsonl'), now: NOW, owner: true }), '');
  assert.equal(buildHomeDigestLine({ now: NOW, owner: true }), '');
});
