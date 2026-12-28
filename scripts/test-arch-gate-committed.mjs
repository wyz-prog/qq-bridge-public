#!/usr/bin/env node
/**
 * test-arch-gate-committed.mjs — 锁住 arch-gate 的 `--committed` 语义（ADR-0008）。
 *
 * 为什么值得一条用例：这个开关的全部作用就是「别看工作树，看 HEAD」。一旦哪天有人把
 * headBridge() 的退路写成「取不到就报 0 行」或者忘了传 OPT，它会静默退化成工作树模式，
 * 于是别人未提交的改动又开始打断我的校验——而症状（棘轮莫名变红）看起来完全像别的问题。
 *
 * 只跑两种断言：
 *   1. bridgeFrom === 'HEAD'，且行数等于 `git show HEAD:src/bridge.js` 的真实行数；
 *   2. 与工作树模式对比：两种模式读到的行数差 = 工作树里未提交的增删量（无未提交改动时两者相等）。
 */
import { test } from 'node:test';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMainOnly } from './lib/bridge-source.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const GATE = path.join(HERE, 'arch-gate.mjs');

const git = (args) => spawnSync(GIT_BIN, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
const gate = (...args) => {
  // 用 --jsonl（单行 JSON）：--json 是多行缩进输出，按行取尾部会拿到裸花括号。
  const r = spawnSync(process.execPath, [GATE, '--jsonl', ...args], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const line = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}';
  let json = null;
  try { json = JSON.parse(line); } catch { /* 解析失败在下面断言里报 */ }
  return { status: r.status, json, raw: (r.stdout || '') + (r.stderr || '') };
};

const hasGit = git(['rev-parse', '--verify', 'HEAD']).status === 0;

test('--committed 读的是 HEAD，不是工作树', { skip: hasGit ? false : '当前目录没有 HEAD（新仓库/未提交）' }, () => {
  const head = git(['show', 'HEAD:src/bridge.js']);
  assert.equal(head.status, 0, 'git show HEAD:src/bridge.js 应该成功');
  const headLines = head.stdout.split('\n').length;

  const r = gate('--committed');
  assert.ok(r.json, `arch-gate 没吐出 JSON：${r.raw.slice(0, 300)}`);
  assert.equal(r.json.bridgeFrom, 'HEAD', 'bridgeFrom 必须是 HEAD，退化成工作树说明开关没生效');
  assert.equal(r.json.bridgeLines, headLines, '行数必须等于 HEAD 里的真实行数');
});

test('工作树模式与 committed 模式的差值 = 未提交增删量', { skip: hasGit ? false : '当前目录没有 HEAD' }, () => {
  const wt = gate();
  const cm = gate('--committed');
  assert.ok(wt.json && cm.json, '两种模式都要吐出 JSON');
  assert.equal(wt.json.bridgeFrom, 'worktree', '不带 --committed 时必须读工作树');

  const wtLines = readMainOnly().split('\n').length;
  assert.equal(wt.json.bridgeLines, wtLines, '工作树模式行数必须等于磁盘上的行数');

  // --committed 自己报的"工作树另有 N 行"必须和实测差值一致，否则这句提示会骗人。
  assert.equal(
    cm.json.bridgeLines + cm.json.worktreeExtra,
    wtLines,
    'committed 行数 + worktreeExtra 必须还原成工作树行数',
  );
});