// GET /api/diary 的功能校验（第十一刀）。
//
// 压的是「读者看到的到底是哪一天、哪段正文」：日期格式校验、空日记的 404、
// 以及 mtime 拿不到时不能把正文一起丢掉（老前端靠 mtime 判断有没有更新）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDiaryRoutes } from '../src/console-routes/console-routes-diary.js';

function makeDeps(over = {}) {
  const spy = { json: [] };
  const worldRoot = over.worldRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), 'diary-test-'));
  const deps = {
    sendJson: (obj, status = 200) => { spy.json.push({ obj, status }); },
    listSceneDays: () => over.days ?? ['2026-12-01', '2026-12-02'],
    readSceneDay: (_scene, date) => {
      if (over.readErr) throw over.readErr;
      return 'content' in over ? over.content : `# ${date}\n\n今天过得不错。`;
    },
    worldDir: () => worldRoot,
  };
  return { deps: { ...deps, ...(over.deps || {}) }, spy, worldRoot };
}

const call = (deps, method, pathname) =>
  createDiaryRoutes(deps)({ req: { method, headers: {} }, url: new URL(`http://127.0.0.1${pathname}`) });

test('别的路径不认，交回下游', () => {
  const { deps, spy } = makeDeps();
  assert.equal(call(deps, 'GET', '/api/diary-other'), false);
  assert.equal(spy.json.length, 0);
});

test('同路径但非 GET 也不认', () => {
  const { deps, spy } = makeDeps();
  assert.equal(call(deps, 'POST', '/api/diary'), false);
  assert.equal(spy.json.length, 0);
});

test('不带 date 返日期清单', () => {
  const { deps, spy } = makeDeps();
  assert.equal(call(deps, 'GET', '/api/diary'), true);
  assert.equal(spy.json.length, 1);
  const { obj, status } = spy.json[0];
  assert.equal(status, 200);
  assert.equal(obj.ok, true);
  assert.equal(obj.scene, 'home');
  assert.deepEqual(obj.dates, ['2026-12-01', '2026-12-02']);
});

test('带 date 但格式不对 → 400，且不读文件', () => {
  let read = 0;
  const { deps, spy } = makeDeps({ deps: { readSceneDay: () => { read += 1; return 'x'; } } });
  assert.equal(call(deps, 'GET', '/api/diary?date=2026-12-1'), true);
  assert.equal(read, 0);
  assert.equal(spy.json[0].status, 400);
  assert.match(spy.json[0].obj.error, /YYYY-MM-DD/);
});

test('那一天还没写 → 404', () => {
  const { deps, spy } = makeDeps({ content: '' });
  assert.equal(call(deps, 'GET', '/api/diary?date=2026-12-09'), true);
  assert.equal(spy.json[0].status, 404);
  assert.match(spy.json[0].obj.error, /还没有写/);
});

test('正常读到 → 200 + 正文 + 日期', () => {
  const { deps, spy } = makeDeps({ content: '正文在此' });
  assert.equal(call(deps, 'GET', '/api/diary?date=2026-12-01'), true);
  const { obj, status } = spy.json[0];
  assert.equal(status, 200);
  assert.equal(obj.ok, true);
  assert.equal(obj.date, '2026-12-01');
  assert.equal(obj.content, '正文在此');
});

test('磁盘上有这一天 → mtime 是真值', () => {
  const { deps, spy, worldRoot } = makeDeps({ content: 'x' });
  const dir = path.join(worldRoot, 'diary');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '2026-12-01.md');
  fs.writeFileSync(file, 'x', 'utf8');
  const want = fs.statSync(file).mtimeMs;
  assert.equal(call(deps, 'GET', '/api/diary?date=2026-12-01'), true);
  assert.equal(spy.json[0].obj.mtime, want);
});

test('磁盘上没有文件 → mtime 回落 0，正文照给', () => {
  const { deps, spy } = makeDeps({ content: '正文还在' });
  assert.equal(call(deps, 'GET', '/api/diary?date=2026-03-04'), true);
  const { obj, status } = spy.json[0];
  assert.equal(status, 200);
  assert.equal(obj.mtime, 0);
  assert.equal(obj.content, '正文还在');
});

test('读日记抛错 → 500，文案带原文', () => {
  const { deps, spy } = makeDeps({ readErr: new Error('磁盘只读') });
  assert.equal(call(deps, 'GET', '/api/diary?date=2026-12-01'), true);
  assert.equal(spy.json[0].status, 500);
  assert.match(spy.json[0].obj.error, /日记读取失败/);
  assert.match(spy.json[0].obj.error, /磁盘只读/);
});