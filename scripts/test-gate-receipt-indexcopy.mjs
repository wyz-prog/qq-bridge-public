#!/usr/bin/env node
/**
 * gate-receipt 索引副本算 tree 的直测（2026-12-21）
 *
 * 为什么要有：142eadb 修「落票从来就没成功过」时把 write-tree 改成在索引副本上算，
 * 新加的几行没人测，CI 覆盖率棘轮立刻报 gate-receipt.mjs 100% → 98.91%。
 * 这个文件把那几行钉住——两条路都要走一遍：
 *   ① 有 GIT_INDEX_FILE：复制副本 → 在副本上 write-tree → 删副本，tree 与真索引一致；
 *   ② 拿不到索引 / write-tree 失败：必须把 git 的原文抛出来，不许再吞 stderr。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';
import { writeTreeOfIndex } from './gate-receipt.mjs';

const GIT = gitBin();
const run = (cwd, args) => spawnSync(GIT, args, { cwd, encoding: 'utf8', windowsHide: true });

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-receipt-'));
  run(dir, ['init', '-q']);
  run(dir, ['config', 'user.email', 't@example.invalid']);
  run(dir, ['config', 'user.name', 'gate-receipt-test']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  run(dir, ['add', 'a.txt']);
  return dir;
}

/** 改 GIT_INDEX_FILE 一定要还原：同一个进程里别的用例还要用真索引。 */
function withIndexEnv(value, fn) {
  const saved = process.env.GIT_INDEX_FILE;
  if (value === null) delete process.env.GIT_INDEX_FILE;
  else process.env.GIT_INDEX_FILE = value;
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = saved;
  }
}

test('索引副本算 tree：与真索引一致，且不留下 .stamp- 临时文件', () => {
  const dir = makeRepo();
  const realTree = run(dir, ['write-tree']).stdout.trim();
  const idxCopy = path.join(dir, '.git', 'probe.index');
  fs.copyFileSync(path.join(dir, '.git', 'index'), idxCopy);

  const tree = withIndexEnv(idxCopy, () => writeTreeOfIndex(dir));
  assert.match(tree, /^[0-9a-f]{40}$/);
  assert.equal(tree, realTree, '副本上算出的 tree 必须与真索引一致');
  const leftovers = fs.readdirSync(path.join(dir, '.git')).filter((n) => n.includes('.stamp-'));
  assert.deepEqual(leftovers, [], '临时副本要删干净');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('没有 GIT_INDEX_FILE 时自己 rev-parse 找索引，结果同样对', () => {
  const dir = makeRepo();
  const realTree = run(dir, ['write-tree']).stdout.trim();
  const tree = withIndexEnv(null, () => writeTreeOfIndex(dir));
  assert.equal(tree, realTree);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('GIT_INDEX_FILE 指向不存在文件：退回默认索引，不抛 ENOENT', () => {
  const dir = makeRepo();
  const missing = path.join(dir, '.git', 'nonexistent.index');
  const realTree = run(dir, ['write-tree']).stdout.trim();
  const tree = withIndexEnv(missing, () => writeTreeOfIndex(dir));
  assert.match(tree, /^[0-9a-f]{40}$/);
  assert.equal(tree, realTree, '索引缺失时应退回默认索引算出同一 tree');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('write-tree 失败时把 git 原文抛出来，不再静默', () => {
  const repo = makeRepo();
  const noRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-norepo-'));
  const stray = path.join(noRepo, 'x.index');
  fs.copyFileSync(path.join(repo, '.git', 'index'), stray);

  withIndexEnv(stray, () => {
    assert.throws(() => writeTreeOfIndex(noRepo), /write-tree 失败|not a git repository/i);
  });

  // 连索引路径都拿不到：退回老路子，让 git 自己报错（这里必然失败），不许返回假 tree
  withIndexEnv(null, () => {
    assert.throws(() => writeTreeOfIndex(noRepo));
  });

  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(noRepo, { recursive: true, force: true });
});
