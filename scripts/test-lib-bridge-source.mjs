#!/usr/bin/env node
/**
 * test-lib-bridge-source.mjs — 源码定位器（scripts/lib/bridge-source.mjs）直测。
 *
 * 这个文件是拆分后所有「断言实现存在 / 函数体长什么样」测试的统一读码入口。
 * 此前定位器只被各接线测试顺带触到，覆盖率棘轮里几个导出函数（listSourceFiles /
 * cutFunction）一直没被门禁批次真跑过，新增 readMainOnly / readRouteTable 后函数
 * 分母被稀释、棘轮假跌。这里把五个导出各自走到一遍，守住读码契约。
 *
 * 纯本地：只读 src/ 目录，不连网、不起服务、不写库。
 * verify: node scripts/test-lib-bridge-source.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listSourceFiles,
  readBridgeSource,
  readMainOnly,
  readRouteTable,
  cutFunction,
} from './lib/bridge-source.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src');

test('listSourceFiles 只收 src 下 js/mjs，且 bridge.js 排在最前', () => {
  const files = listSourceFiles();
  assert.ok(files.length > 0, 'src 下应该至少有一个源码文件');
  for (const f of files) assert.ok(path.relative(SRC, f).match(/\.m?js$/), `后缀应是 js/mjs：${f}`);
  assert.equal(path.basename(files[0]), 'bridge.js', 'bridge.js 必须排首位');
  const sorted = files.slice(1).map((f) => path.basename(f)).sort();
  assert.deepEqual(files.slice(1).map((f) => path.basename(f)), sorted, '其余按文件名排序');
});

test('readBridgeSource 拼接全量源码且带分节注释，重复调用命中缓存仍一致', () => {
  const once = readBridgeSource();
  assert.ok(once.includes('src/bridge.js'), '拼接结果应带 bridge.js 分节');
  assert.ok(once.includes('console-route-table.js'), '拼接结果应含调用表模块');
  assert.equal(readBridgeSource(), once, '缓存复用两次结果必须一致');
});

test('readMainOnly 只读 bridge.js 本体，不含其他模块', () => {
  const main = readMainOnly();
  assert.ok(main.length > 0);
  assert.ok(fs.readFileSync(path.join(SRC, 'bridge.js'), 'utf8') === main);
  assert.ok(!main.includes('console-route-table.js'), '主文件本体不该拼进别的模块源码');
});

test('readRouteTable 只读调用表单文件，可被整文件解析', () => {
  const table = readRouteTable();
  assert.ok(table.length > 0);
  assert.equal(table, fs.readFileSync(path.join(SRC, 'console-routes/console-route-table.js'), 'utf8'));
  // 单文件作用域自洽：它依赖的外部符号都从 ctx 解构（第 5 行），自身不挂裸 import，
  // 所以喂 acorn 整文件 parse 不会和其他模块的重复 import 撞顶层声明。
  assert.ok(/const \{ SECURITY_HEADERS, readBody, req, res, sendJson, url \} = ctx;/.test(table), '调用表应从 ctx 解构依赖');
});

test('cutFunction 抠出普通函数与箭头函数体，找不到返回 null', () => {
  const sample = [
    'function greet(name) { return `hi ${name}`; }',
    'const add = (a, b) => { return a + b; };',
  ].join('\n');

  const plain = cutFunction(sample, 'greet');
  assert.ok(plain && plain.includes('function greet'), '应抠出普通函数声明');
  assert.ok(plain.includes('return `hi ${name}`;'), '函数体要完整到大括号配对结束');

  const arrow = cutFunction(sample, 'add', 'arrow');
  assert.ok(arrow && arrow.includes('const add = (a, b)'), 'arrow 模式应抠出箭头函数');

  assert.equal(cutFunction(sample, 'noSuchFn'), null, '不存在的函数返回 null');
});
