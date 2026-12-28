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
import { createRequire } from 'node:module';

// acorn 用来真解析一次 readRouteChain 的产物（仓库已依赖它，测试里别再写正则糊过去）。
const requireFromRepo = createRequire(new URL('../package.json', import.meta.url));
import {
  listSourceFiles,
  readBridgeSource,
  readMainOnly,
  readRouteTable,
  readRouteChain,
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

test('readRouteTable 只读调用表单文件', () => {
  const table = readRouteTable();
  assert.ok(table.length > 0);
  assert.equal(table, fs.readFileSync(path.join(SRC, 'console-routes/console-route-table.js'), 'utf8'));
  assert.ok(/handleConsoleRouteChain/.test(table), '调用表应导出 handleConsoleRouteChain');
});

// 2026-12-27：785 行派发壳切成 17 段、落到 console-route-dispatch-{static,admin,social,tail}.js 之后，
// 调用表本身只剩 import + 派发循环，不能再断言它内部有 ctx 解构。改由 readRouteChain 拼整条派发链，
// 「接线」类断言（各工厂有没有接上、实参键名对不对）一律读 readRouteChain()。
test('readRouteChain 拼出调用表与四个派发模块，且剥掉 import 后可整文件解析', () => {
  const chain = readRouteChain();
  assert.ok(chain.includes('handleConsoleRouteChain'), '应含调用表');
  for (const name of ['guardAgentTokenAndStores', 'dispatchButlerRoutes',
    'dispatchSocialMediaAndSendOperator', 'dispatchAuthorizeAndTail']) {
    assert.ok(chain.includes(name), `应含派发段：${name}`);
  }
  assert.ok(!/^\s*import\s/m.test(chain), '必须剥掉 import 行，否则多份 import 撞顶层声明');
  assert.ok(/const \{ SECURITY_HEADERS/.test(chain), '段函数应从 ctx 解构依赖');
  // 四个前缀逐个断言，别用一条 (static|admin|social|tail) 正则——漏掉一个也会全绿。
  for (const key of ['static', 'admin', 'social', 'tail']) {
    assert.ok(chain.includes(`export const ${key}Dispatchers`), `应含 ${key}Dispatchers 导出`);
  }
  // 「可整文件解析」这条要真解析一次，只有正则等于没验。
  const acorn = requireFromRepo('acorn');
  const ast = acorn.parse(chain, { ecmaVersion: 'latest', sourceType: 'module' });
  assert.ok(ast.body.length > 0, '整链应能解析出顶层语句');
});

test('readRouteChain 缺文件直接抛，不静默少拼一段', () => {
  // 这条守的是「缺文件改 throw」本身：以前静默跳过 → 少一段派发链也全绿。
  assert.throws(() => readRouteChain(['console-route-table.js', 'no-such-dispatch.js']),
    /readRouteChain 缺文件：.*no-such-dispatch\.js/);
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
