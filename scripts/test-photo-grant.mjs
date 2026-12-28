// src/photo-grant.js 的直测（2026-12-28 接线时补）
//
// 为什么补：这份名单是 her-world 判「能不能看相册」的唯一外部数据源
// （her-world/lib/life/runtime.js:50-68 每 2 秒读 state/photo-sessions.json）。
// 它的正确性只体现在三件离线可验的事上：① 只认 session- 前缀、去重排序；
// ② 内容没变必须**不碰磁盘**（saveState 每轮都调它，写盘就变成热写）；
// ③ 写盘必须是原子替换，读方永远看不到半个 JSON。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createPhotoGrant } from '../src/photo-grant.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'photo-grant-'));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('只收 session- 前缀、去重、排序，写出的结构带 updatedAt', () => {
  const dir = tmpDir();
  const g = createPhotoGrant(dir);
  const ok = g.sync({ a: 'session-b', b: 'session-a', c: 'session-a', d: 'not-a-session', e: 123 });
  assert.equal(ok, true);
  const data = readJson(g.file);
  assert.deepEqual(data.sessions, ['session-a', 'session-b']);
  assert.equal(typeof data.updatedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(data.updatedAt)), 'updatedAt 要能被 Date.parse 认');
});

test('内容没变时不写盘：返回 false，且 mtime 不变', async () => {
  const dir = tmpDir();
  const g = createPhotoGrant(dir);
  const sessions = { a: 'session-1' };
  assert.equal(g.sync(sessions), true);
  const first = fs.statSync(g.file).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(g.sync(sessions), false, '同一份映射第二次必须不写');
  assert.equal(fs.statSync(g.file).mtimeMs, first, 'mtime 不能变，否则就是热写');
});

test('映射变了才写盘，且不留 .tmp 残留', () => {
  const dir = tmpDir();
  const g = createPhotoGrant(dir);
  g.sync({ a: 'session-1' });
  const ok = g.sync({ a: 'session-2' });
  assert.equal(ok, true);
  assert.deepEqual(readJson(g.file).sessions, ['session-2']);
  assert.equal(fs.existsSync(`${g.file}.tmp`), false, '原子替换后不许留 tmp');
});

test('stateDir 不存在时自建目录', () => {
  const base = tmpDir();
  const nested = path.join(base, 'not', 'yet');
  const g = createPhotoGrant(nested);
  assert.equal(g.sync({ a: 'session-1' }), true);
  assert.ok(fs.existsSync(g.file));
});

test('空映射也写出 sessions: []（消费方按 Array.isArray 判，不能是 undefined）', () => {
  const dir = tmpDir();
  const g = createPhotoGrant(dir);
  assert.equal(g.sync(undefined), true);
  const data = readJson(g.file);
  assert.deepEqual(data.sessions, []);
  assert.equal(g.sync(null), false, '空映射重复同步同样不写');
});

test('写盘失败不抛异常，返回 false 并走 log', () => {
  const dir = tmpDir();
  const logs = [];
  const g = createPhotoGrant(dir, { log: (m) => logs.push(m) });
  // 把 file 指向一个已被占用的路径：用同名目录顶掉文件位置，让 writeFileSync/rename 失败
  fs.mkdirSync(path.join(dir, 'photo-sessions.json'), { recursive: true });
  assert.equal(g.sync({ a: 'session-1' }), false);
  assert.equal(logs.some((m) => m.includes('写入失败')), true);
});
