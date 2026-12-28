// src/runtime/stream-guards.js 的直测（2026-12-28 从 bridge.js 搬出时补）
//
// 为什么补：这段兜底是「EPIPE 不崩进程」的唯一实现，但它的正确性只体现在
// "读者消失时不抛异常" 这种离线无法自然复现的场景。用 EventEmitter 造假流直测两条边：
//   ① EPIPE / 流已销毁 → 静默吞掉，不留痕（这是常态）；
//   ② 其余真实故障 → 不杀进程、但要往留痕文件写一行（避免掩盖真问题）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { installStreamGuards } from '../src/runtime/stream-guards.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stream-guards-')), 'err.log');

test('EPIPE / 流已销毁：静默吞掉，不写留痕', () => {
  const logFile = tmpFile();
  const stream = new EventEmitter();
  installStreamGuards({ streams: [stream], logFile });
  for (const code of ['EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END']) {
    assert.doesNotThrow(() => stream.emit('error', Object.assign(new Error(code), { code })));
  }
  assert.equal(fs.existsSync(logFile), false, '常态不该留痕');
});

test('其余真实故障：不抛异常，但必须写一行留痕', () => {
  const logFile = tmpFile();
  const stream = new EventEmitter();
  installStreamGuards({ streams: [stream], logFile });
  const err = Object.assign(new Error('磁盘满'), { code: 'ENOSPC' });
  assert.doesNotThrow(() => stream.emit('error', err));
  const text = fs.readFileSync(logFile, 'utf8');
  assert.ok(text.includes('[stderr]'), '要标出是哪个流出的错');
  assert.ok(text.includes('磁盘满'), '错误正文要留下来，否则查不出根因');
});

test('没有监听能力的目标（null / 无 on）不炸', () => {
  assert.doesNotThrow(() => installStreamGuards({ streams: [null, {}, undefined], logFile: tmpFile() }));
});
