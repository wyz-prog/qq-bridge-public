// 第 151 刀直测：pumpMux 里「回合结束收尾」（if (ended) 整段，859 行）搬进 src/mux-handle-turn-end.js。
// 这刀最容易出的事不是语法，而是**控制流语义**：
//  原代码里若干 `continue` 是「跳过本帧剩余处理」，搬进函数后必须变成 `return`（跳过本回合剩余收尾）；
//  同时这段原本是 session/event 分支的**最后一段**，所以主文件装配后不能再补 `return;`，
//  否则会直接退出整个 pump 循环（事件流断掉，QQ 再也不回话）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const MODULE = 'src/mux/mux-handle-turn-end.js';
const FACTORY = 'createMuxHandleTurnEnd';
const mod = fs.readFileSync(MODULE, 'utf8');
const bridge = bridgeSource();

// ① 工厂 / 注入键一致
assert.ok(mod.includes(`export function ${FACTORY}(deps)`), '必须导出工厂');
const declared = [...mod.matchAll(/^\s*const ([A-Za-z_$][\w$]*) = deps\.\1;/gm)].map((m) => m[1]);
assert.ok(declared.length >= 90, `注入键太少（${declared.length}），859 行不可能这么少`);
const callMatch = bridge.match(new RegExp(`${FACTORY}\\(\\{([\\s\\S]*?)\\}\\);`));
assert.ok(callMatch, '主文件必须有装配调用');
const callKeys = callMatch[1].split(',').map((t) => t.trim()).filter(Boolean).map((t) => (t.split(':')[0] || '').trim());
const lower = (n) => n.replace(/^[gs]et(?=[A-Z])/, (m) => m.slice(0, 3).toLowerCase());
for (const k of declared) assert.ok(callKeys.includes(k) || callKeys.some((c) => lower(c) === lower(k)), `装配缺键 ${k}`);

// ② 不许有 continue（函数里没循环，写了就是用法错误）
assert.ok(!/\bcontinue;/.test(mod), '模块内不许再有 continue');

// ③ 结构护栏：装配后紧接的必须只是闭合括号，不许有 return（否则整个 pump 被退出）
const idx = bridge.indexOf(`${FACTORY}Impl({ frame, key, ended });`);
assert.ok(idx > 0, '找不到装配调用点');
const tail = bridge.slice(idx).split('\n').slice(1, 4).map((s) => s.trim()).filter(Boolean);
assert.ok(!tail.includes('return;'), `装配后不许有 return（会把 pumpMux 整个退出），实际: ${JSON.stringify(tail)}`);
assert.ok(tail[0].startsWith('}'), `装配后应直接闭合 if (ended) 块，实际: ${tail[0]}`);

// ④ 能真的装配起来（依赖全给桩，只为验证工厂 + 处理器形态）
const stub = () => ({});
const deps = new Proxy({}, { get: (_, k) => (k === 'getModelSelectionEpoch' ? () => 0 : stub()) });
const handler = (await import(pathToFileURL(path.resolve(MODULE)).href))[FACTORY](deps);
assert.equal(typeof handler, 'function', '工厂必须返回处理器函数');

console.log(`✓ 第 151 刀直测通过：${declared.length} 个注入键、无 continue、装配后无致命 return`);