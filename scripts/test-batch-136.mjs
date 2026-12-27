// 第 136 批直测：buildWakePromptV2（890 行）/ retireSession（102 行）
//
// 这两个函数体是逐字搬的，体本身不测（890 行里全是 prompt 拼装与分支，
// 单测复刻只会变成"把实现抄一遍"）。真正会静默坏掉的是接线：
//   1. 模块要的 156 / 39 个 deps 键，代理里少给一个 → 运行时 undefined 才炸；
//   2. 该走 getter 的又退回按值 → 外部重赋值后函数看到旧值（本仓踩过多次）。
// 所以这里钉两件事：键覆盖 + getter 形态不许回退。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBuildWakePromptV2 } from '../src/bridge-wake-prompt.js';
import { createRetireSession } from '../src/bridge-session-retire.js';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();
const wakeSrc = fs.readFileSync(path.join(ROOT, 'src/bridge-wake-prompt.js'), 'utf8');
const retireSrc = fs.readFileSync(path.join(ROOT, 'src/bridge-session-retire.js'), 'utf8');

let pass = 0;
function ok(name, fn) {
  fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

// 模块里所有 `const X = deps.X;` 的键
function moduleDeps(src) {
  return [...src.matchAll(/^\s*const\s+[\w$]+\s*=\s*deps\.([\w$]+);/gm)].map((m) => m[1]);
}
// bridge.js 里某个工厂调用的代理对象键
function proxyKeys(factory) {
  const m = bridgeSrc.match(new RegExp(`${factory}\\(\\{([\\s\\S]*?)\\n?\\s*\\}\\);`));
  assert.ok(m, `${factory} 的代理对象没找到`);
  const body = m[1];
  const keys = new Set();
  for (const item of body.split(',')) {
    const t = item.trim();
    if (!t) continue;
    const kv = t.match(/^([\w$]+)\s*:/);
    if (kv) keys.add(kv[1]);
    else keys.add(t);
  }
  return keys;
}

console.log('createBuildWakePromptV2');
ok('模块 156 个 deps 键在代理里一个不缺', () => {
  const need = moduleDeps(wakeSrc);
  const have = proxyKeys('createBuildWakePromptV2');
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `代理缺键：${missing.join(', ')}`);
  // 2026-12-19：搬家后不少依赖改成模块内显式 import，`const X = deps.X;` 从 156 降到 106
  // （已核：搬迁前的工作树就是 106，不是这次抽文案抽掉的）。取回退下限，不再钉 150。
  assert.ok(need.length >= 106, `deps 键只有 ${need.length} 个，疑似漏搬`);
});
ok('三个 let 状态走 getter，不许回退成按值', () => {
  for (const [k, g] of [['stickerEntries', 'getStickerEntries'], ['selfDisplayName', 'getSelfDisplayName'], ['selfNickname', 'getSelfNickname']]) {
    assert.ok(!wakeSrc.includes(`= deps.${k};`), `${k} 又变回按值注入了`);
    assert.ok(wakeSrc.includes(`const ${g} = deps.${g};`), `${g} 注入丢了`);
  }
  assert.ok(wakeSrc.includes('buildStickerContext(getStickerEntries()'), 'stickerEntries 用点没走 getter');
  assert.ok(wakeSrc.includes('getSelfDisplayName()') && wakeSrc.includes('getSelfNickname()'), '昵称比较没走 getter');
});
ok('两个整体重赋值的状态成对走 get/set', () => {
  // 2026-12-19：自省扫那对（getLastSelfSweepAt / setLastSelfSweepAt）连同节流逻辑
  // 已搬到 src/wake/wake-prompt-self.js（见该文件 L16-17、L38-39），本文件不再持有这两个注入，
  // 所以这里只钉还留在这里的 lastWakeBlocks，另外去新家确认那对没丢。
  assert.ok(!wakeSrc.includes('= deps.lastWakeBlocks;'));
  assert.ok(wakeSrc.includes('const setLastWakeBlocks = deps.setLastWakeBlocks;'));
  assert.ok(wakeSrc.includes('setLastWakeBlocks('), '上一轮注入块指纹的写回点丢了');
  const selfSrc = fs.readFileSync(path.join(ROOT, 'src/wake/wake-prompt-self.js'), 'utf8');
  assert.ok(selfSrc.includes('const setLastSelfSweepAt = deps.setLastSelfSweepAt;'), '自省扫写回注入丢了');
  assert.ok(selfSrc.includes('setLastSelfSweepAt(Date.now())'), '自省扫写回点丢了');
});

console.log('createRetireSession');
ok('39 个 deps 键在代理里一个不缺', () => {
  const need = moduleDeps(retireSrc);
  const have = proxyKeys('createRetireSession');
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `代理缺键：${missing.join(', ')}`);
});
ok('state / pending 走 getter（两者在 main 里都是 let 且会被整体重赋值）', () => {
  assert.ok(!retireSrc.includes('= deps.state;'), 'state 又变回按值注入了');
  assert.ok(!retireSrc.includes('= deps.pending;'), 'pending 又变回按值注入了');
  assert.ok(retireSrc.includes('const getState = deps.getState;'));
  assert.ok(retireSrc.includes('const getPending = deps.getPending;'));
  assert.ok(/getState\(\)\.sessions/.test(retireSrc), '会话 id 解析没走 getState');
  const have = proxyKeys('createRetireSession');
  assert.ok(have.has('getState') && have.has('getPending'), '代理里 getState/getPending 丢了');
});
ok('工厂拿 Proxy stub 也能构建（纯接线，不跑体）', () => {
  const state = { sessions: { 'private:1': 'sess-A' } };
  const stub = new Proxy({ getState: () => state, getPending: () => new Set() }, {
    get: (t, p) => (p in t ? t[p] : () => undefined),
  });
  assert.equal(typeof createRetireSession(stub), 'function');
  assert.equal(typeof createBuildWakePromptV2(stub), 'function');
});

console.log(`\n${pass} 组断言全绿`);