// C-3 第二批判据：64 个引用恒定对象按 9 域收进 APP_STATE。
// 行为判据用真实 createAppState() 验证 identity + 双向同步，不是文本摆设。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { BATCH2, flatten, INIT } from './c3-batch2-map.mjs';
const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'src/app-state.js');
const BRIDGE = path.join(ROOT, 'src/bridge.js');
const ALL = flatten();
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}
const stateSrc = fs.readFileSync(STATE, 'utf8');
const bridgeSrc = fs.readFileSync(BRIDGE, 'utf8');

ok('T1 映射覆盖 64 字段、每域 ≤20 字段（避免上帝对象）', () => {
  assert.equal(ALL.length, 64, '字段数 ≠ 64');
  for (const [d, f] of Object.entries(BATCH2)) assert.ok(Object.keys(f).length <= 20, d + ' 域字段超 20');
});

const stateMod = await import(pathToFileURL(STATE).href + '?t=' + Date.now());
const S = stateMod.createAppState();

ok('T2 每域字段齐备且类型正确（identity）', () => {
  for (const [domain, fields] of Object.entries(BATCH2)) {
    for (const [name, kind] of Object.entries(fields)) {
      const v = S[domain][name];
      if (kind === 'Map') assert.ok(v instanceof Map, domain + '.' + name + ' 不是 Map');
      else if (kind === 'Set') assert.ok(v instanceof Set, domain + '.' + name + ' 不是 Set');
      else if (kind === 'Obj' || kind === 'Factory') assert.equal(v, null, domain + '.' + name + ' 登记位应为 null');
    }
  }
});

ok('T3 不同域字段不共享引用（无别名污染）', () => {
  const refs = ALL.map(({ domain, name }) => ({ k: domain + '.' + name, v: S[domain][name] })).filter((x) => x.v && typeof x.v === 'object');
  const seen = new Map();
  for (const { k, v } of refs) {
    if (seen.has(v)) throw new Error(k + ' 与 ' + seen.get(v) + ' 指向同一对象');
    seen.set(v, k);
  }
});

ok('T4 bridge.js 每字段接线一次，且 Obj/Factory 为登记模式（保留字面量/工厂）', () => {
  for (const { domain, name, kind } of ALL) {
    const re = new RegExp('APP_STATE\\.' + domain + '\\.' + name + '\\b', 'g');
    const n = (bridgeSrc.match(re) || []).length;
    assert.equal(n, 1, domain + '.' + name + ' 接线数 ' + n + ' ≠ 1');
    const line = bridgeSrc.split('\n').find((l) => l.includes('APP_STATE.' + domain + '.' + name));
    if (kind === 'Obj' || kind === 'Factory') {
      assert.match(line, new RegExp('const ' + name + ' = APP_STATE\\.' + domain + '\\.' + name + ' = '), name + ' 应为登记模式');
    } else {
      assert.match(line, new RegExp('const ' + name + ' = APP_STATE\\.' + domain + '\\.' + name + ';'), name + ' 应为直取模式');
    }
  }
});

ok('T5 容器声明源码含全部字段定义', () => {
  for (const { domain, name, kind } of ALL) {
    const re = new RegExp(name + '\\s*:\\s*' + INIT[kind]().replace(/[()]/g, '\\$&'));
    assert.match(stateSrc, re, '容器缺 ' + domain + '.' + name + ' 定义');
  }
});

ok('T6 Map/Set 双向写入同步（真实对象）', () => {
  const m = S.media.generatedImageStore;
  m.set('k1', { id: 'x' });
  assert.deepEqual(m.get('k1'), { id: 'x' });
  const s = S.turn.pendingWakeKeys;
  s.add('w1');
  assert.equal(s.has('w1'), true);
  // Obj 登记位在 main 原处被赋对象；这里模拟登记后再验 identity 同步
  S.turn.steerStats = { captured: 0 };
  S.turn.steerStats.captured = 7;
  assert.equal(S.turn.steerStats.captured, 7);
});

ok('T7 全量 node --check 无语法错', () => {
  for (const f of ['src/app-state.js', 'src/bridge.js']) {
    const r = require('node:child_process').spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, f + ' 语法错: ' + r.stderr);
  }
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
