#!/usr/bin/env node
// 凭据读取的回归：YAML 折叠块不能把标记当值（2026-12-28）。
//
// 【为什么要有它】凭据文件里的长 key 被写成折叠块
//     refs:
//       BAILIAN_API_KEY: >-
//         sk-xxxx
// 桥接里 5 处手写正则取到的是 `>-` 本身，拿它当 key 发出去 → 阿里 401，
// 表现为「语音识别/文生图/性情沉淀静默失效」，日志只说 key 不对，
// 很容易误判成 key 过期去换号。这个用例锁死三件事：
//   1) 折叠块要取到缩进下面那行；2) 标记本身永远不当值；3) refs 布局要认。
//
// 用法：node scripts/test-credentials-read.mjs   （exit 0 = 全过）

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { readCredentialFromText, readCredential } from '../src/lib/credentials.js';

const KEY = 'BAILIAN_API_KEY';

test('折叠块 >- 取到下一行，不取标记本身', () => {
  const txt = ['refs:', `  ${KEY}: >-`, '    sk-folded-value', "  ZHIPU_API_KEY: 'zp-literal'"].join('\n');
  assert.equal(readCredentialFromText(txt, KEY), 'sk-folded-value');
  assert.notEqual(readCredentialFromText(txt, KEY), '>-');
});

test('折叠块多行按 YAML 语义拼（换行变空格）', () => {
  const txt = ['refs:', `  ${KEY}: >-`, '    sk-part-a', '    sk-part-b'].join('\n');
  assert.equal(readCredentialFromText(txt, KEY), 'sk-part-a sk-part-b');
});

test('| 块标量也认', () => {
  const txt = ['refs:', `  ${KEY}: |`, '    sk-pipe-value'].join('\n');
  assert.equal(readCredentialFromText(txt, KEY), 'sk-pipe-value');
});

test('单行值原样取到', () => {
  assert.equal(readCredentialFromText([`${KEY}: sk-inline`].join('\n'), KEY), 'sk-inline');
});

test('带引号的单行值去掉引号', () => {
  assert.equal(readCredentialFromText([`${KEY}: "sk-quoted"`].join('\n'), KEY), 'sk-quoted');
});

test('顶层平铺（老布局）也认', () => {
  assert.equal(readCredentialFromText([`${KEY}: sk-flat`].join('\n'), KEY), 'sk-flat');
});

test('只有标记没有任何值 → 视为没读到', () => {
  assert.equal(readCredentialFromText(['refs:', `  ${KEY}: >-`].join('\n'), KEY), '');
});

test('键不存在 → 空串，不抛', () => {
  assert.equal(readCredentialFromText('refs:\n  OTHER: x', KEY), '');
});

test('YAML 坏掉 → 空串，不抛', () => {
  assert.equal(readCredentialFromText('refs: [unclosed', KEY), '');
});

test('环境变量优先', () => {
  const out = readCredential(KEY, { env: { [KEY]: 'sk-from-env' }, fs: { readFileSync() { throw new Error('不该读文件'); } } });
  assert.equal(out, 'sk-from-env');
});

test('读不到文件 → 空串，不抛', () => {
  assert.equal(readCredential(KEY, { env: {}, fs: { readFileSync() { throw new Error('ENOENT'); } } }), '');
});

const realFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');
test('真实凭据文件里的百炼 key 能被读到（防复发）', { skip: !fs.existsSync(realFile) ? '本机没有 ~/.dsh/.credentials.yaml' : false }, () => {
  const value = readCredential(KEY, { env: {} });
  const cleaned = value.trim();
  assert.ok(cleaned.length > 0, '百炼 key 读不到 —— 折叠块/refs 布局又没认出来');
  assert.ok(!/^[>|][+-]?$/.test(cleaned), '读到的还是 YAML 块标记本身，等于没读到');
});
