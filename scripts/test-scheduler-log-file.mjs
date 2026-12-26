// 判据（2026-12-06）：常驻调度器的日志必须由进程自己落盘，不靠启动方重定向。
// 症状：15:05 起的调度器 stdout 被启动方接管，logs/autonomous-scheduler-loop.log 停在 12:39，
//       进程明明在跑（scheduler-claims.json owner=scheduler-48096、16:16 还在派活），
//       排障时看起来像「调度器死了」。修法：日志自己 append，换启动方式也留痕。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLoopLogger } from '../src/autonomous/autonomous-scheduler-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-log-'));

test('L1 日志同时写 stdout 与文件：两行都落盘', () => {
  const out = [];
  const file = path.join(TMP, 'a.log');
  const lg = createLoopLogger({ file, write: (s) => out.push(s) });
  assert.equal(lg.ok, true);
  lg.line('心跳 A');
  lg.line('决策 B');
  assert.deepEqual(out, ['心跳 A', '决策 B']);
  assert.equal(fs.readFileSync(file, 'utf8'), '心跳 A\n决策 B\n');
});

test('L2 append 语义：已有历史不被覆盖', () => {
  const file = path.join(TMP, 'b.log');
  fs.writeFileSync(file, '旧行\n', 'utf8');
  const lg = createLoopLogger({ file, write: () => {} });
  lg.line('新行');
  assert.equal(fs.readFileSync(file, 'utf8'), '旧行\n新行\n');
});

test('L3 文件不可写时降级为只写 stdout，不抛错', () => {
  const blocker = path.join(TMP, 'blocker');
  fs.writeFileSync(blocker, 'x', 'utf8');
  const file = path.join(blocker, 'sub', 'c.log'); // 父路径是文件 → mkdir 必失败
  const out = [];
  const lg = createLoopLogger({ file, write: (s) => out.push(s) });
  assert.equal(lg.ok, false);
  assert.doesNotThrow(() => lg.line('仍然要能打屏'));
  assert.deepEqual(out, ['仍然要能打屏']);
});

test('L4 常驻分支真的调 createLoopLogger 并接线（line = logger.line），指向 logs 下的循环日志', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');
  assert.match(src, /createLoopLogger/);
  assert.match(src, /autonomous-scheduler-loop\.log/);
  assert.match(src, /if \(loop\)[\s\S]{0,500}line\s*=\s*logger\.line/);
});

test('L5 落盘失败后不再反复尝试写（ok 转 false 后只打屏）', () => {
  const out = [];
  const blocker = path.join(TMP, 'blocker2');
  fs.writeFileSync(blocker, 'x', 'utf8');
  const lg = createLoopLogger({ file: path.join(blocker, 'e.log'), write: (s) => out.push(s) });
  assert.equal(lg.ok, false);
  lg.line('一');
  lg.line('二');
  assert.deepEqual(out, ['一', '二']);
});
