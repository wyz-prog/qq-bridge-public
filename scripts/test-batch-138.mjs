// 第 138 批直测：handleIncoming（343 行）
//
// 这条是 QQ → 桥接的总入口，343 行里全是分支（管理命令/审批/媒体/唤醒判定/排队）。
// 体是逐字搬的，不测体；测接线：140 个 deps 键一个不缺、5 个 let 状态不许退回按值、
// 会话代次的自增必须走 setter（直接写 sessionEpoch 在模块里是 ReferenceError）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHandleIncoming } from '../src/bridge-incoming-handler.js';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();
const modSrc = fs.readFileSync(path.join(ROOT, 'src/bridge-incoming-handler.js'), 'utf8');

let pass = 0;
function ok(name, fn) {
  fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

function moduleDeps(src) {
  return [...src.matchAll(/^\s*const\s+[\w$]+\s*=\s*deps\.([\w$]+);/gm)].map((m) => m[1]);
}
function proxyKeys(factory) {
  const m = bridgeSrc.match(new RegExp(`${factory}\\(\\{([\\s\\S]*?)\\n?\\s*\\}\\);`));
  assert.ok(m, `${factory} 的代理对象没找到`);
  const keys = new Set();
  for (const item of m[1].split(',')) {
    const t = item.trim();
    if (!t) continue;
    const kv = t.match(/^([\w$]+)\s*:/);
    keys.add(kv ? kv[1] : t);
  }
  return keys;
}

ok('140 个 deps 键在代理里一个不缺', () => {
  const need = moduleDeps(modSrc);
  const have = proxyKeys('createHandleIncoming');
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `代理缺键：${missing.join(', ')}`);
  assert.ok(need.length >= 135, `deps 键只有 ${need.length} 个，疑似漏搬`);
});

ok('四个会在 main 里被整体重赋值的状态走 getter', () => {
  for (const [k, g] of [['pending', 'getPending'], ['currentMode', 'getCurrentMode'], ['dshReady', 'getDshReady'], ['state', 'getState']]) {
    assert.ok(!modSrc.includes(`= deps.${k};`), `${k} 又变回按值注入了`);
    assert.ok(modSrc.includes(`const ${g} = deps.${g};`), `${g} 注入丢了`);
  }
  const have = proxyKeys('createHandleIncoming');
  for (const g of ['getPending', 'getCurrentMode', 'getDshReady', 'getState']) assert.ok(have.has(g), `代理里 ${g} 丢了`);
});

ok('会话代次自增走 get/set，模块里不许直接写 sessionEpoch', () => {
  assert.ok(!/sessionEpoch\s*\+=/.test(modSrc), '模块里又出现 sessionEpoch +=（这是 ReferenceError）');
  assert.ok(modSrc.includes('const getSessionEpoch = deps.getSessionEpoch;'));
  assert.ok(modSrc.includes('const setSessionEpoch = deps.setSessionEpoch;'));
  assert.ok(modSrc.includes('setSessionEpoch(getSessionEpoch() + 1)'), '自增回调被改坏了');
  const have = proxyKeys('createHandleIncoming');
  assert.ok(have.has('getSessionEpoch') && have.has('setSessionEpoch'), '代理里代次 get/set 丢了');
});

ok('被 getter 化顶掉的对象简写已还原成 名字: getter()', () => {
  assert.ok(modSrc.includes('state: getState(),'), 'createOwnerCommands 的 state 简写没还原');
  assert.ok(modSrc.includes('pending: getPending(),'), 'createOwnerCommands 的 pending 简写没还原');
  assert.ok(!/^\s+getState\(\),$/m.test(modSrc) && !/^\s+getPending\(\),$/m.test(modSrc), '还留着裸 getter() 当键');
});

ok('工厂拿 Proxy stub 也能构建（纯接线，不跑体）', () => {
  const stub = new Proxy({}, { get: (t, p) => (p in t ? t[p] : () => undefined) });
  assert.equal(typeof createHandleIncoming(stub), 'function');
});

console.log(`\n${pass} 组断言全绿`);