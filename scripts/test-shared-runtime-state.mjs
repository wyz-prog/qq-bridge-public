// 共享运行态真相（single source of truth）——「一个她、四个场所」的地基判据（2026-12-05）。
// 现状：家/QQ/微信/电脑独处四个进程各自重建「她此刻在干嘛」，像四个克隆。
// 目标：一份脱离会话独立存在的运行态，四场所只是读写接口。借鉴 Holon 三层解耦
//   （Identity 常驻 / WorkItem 持续 / Turn 临时）与版本栅栏（防幽灵唤醒）。
// 红线：
//   - 版本单调 + stale 事件丢弃（迟到的事件不能让旧状态复活）；
//   - 渲染只出人话，不泄露内部字段/路径；
//   - 事件驱动写盘，不依赖 60s TTL。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import {
  VENUES, makeInitialState, applyEvent, renderRuntimeLine,
  loadState, saveState, isStale
} from '../src/shared-runtime-state-lib.js';
import { buildRuntimeStateBlock } from '../src/dsh/dsh-our-memory.js';
import { bridgeSource } from './lib/bridge-source.mjs';

test('S1 初始状态：一个她，落在默认场所，generation 从 0 起', () => {
  const s = makeInitialState();
  assert.equal(s.identity, '小吉');
  assert.equal(s.venue, 'home');
  assert.equal(s.generation, 0);
  assert.ok(s.updatedAt > 0);
  assert.deepEqual(s.fields, {});
});

test('S2 场所切换：QQ 来消息 → venue=qq，generation 递增', () => {
  const s0 = makeInitialState();
  const s1 = applyEvent(s0, { type: 'venue-enter', venue: 'qq', at: s0.updatedAt + 1000 });
  assert.equal(s1.venue, 'qq');
  assert.ok(s1.generation > s0.generation);
  assert.ok(s1.updatedAt > s0.updatedAt);
  assert.notEqual(s1, s0); // 不可变：返回新对象
  assert.equal(s0.venue, 'home'); // 原状态没被改
});

test('S3 四个场所都合法，非法场所拒绝', () => {
  assert.deepEqual([...VENUES].sort(), ['home', 'playground', 'qq', 'wechat']);
  const s0 = makeInitialState();
  const bad = applyEvent(s0, { type: 'venue-enter', venue: 'mars', at: s0.updatedAt + 1 });
  assert.equal(bad.venue, s0.venue); // 不变
  assert.equal(bad.rejected, true);
});

test('S4 版本栅栏：stale 事件（generation 落后）被丢弃，不能让旧状态复活', () => {
  const s0 = makeInitialState();
  const s1 = applyEvent(s0, { type: 'venue-enter', venue: 'qq', at: s0.updatedAt + 1000 });
  const s2 = applyEvent(s1, { type: 'venue-enter', venue: 'playground', at: s1.updatedAt + 1000 });
  // 迟到的旧事件：试图把场所改回 qq，带的是 s1 的 generation
  const ghost = applyEvent(s2, { type: 'venue-enter', venue: 'qq', generation: s1.generation, at: s2.updatedAt + 2000 });
  assert.equal(ghost.venue, 'playground', '迟到的旧事件不得改回旧场所');
  assert.equal(ghost.rejected, true);
  assert.equal(ghost.stale, true);
  assert.ok(isStale(s2, { type: 'venue-enter', generation: s1.generation }));
});

test('S5 presence 事件写入状态，且同一代内多次更新 generation 仍递增', () => {
  const s0 = makeInitialState();
  const s1 = applyEvent(s0, { type: 'presence-change', presence: 'AWAY', reason: '确认离开', at: s0.updatedAt + 1000 });
  assert.equal(s1.presence, 'AWAY');
  assert.equal(s1.fields.lastPresenceReason, '确认离开');
  const s2 = applyEvent(s1, { type: 'presence-change', presence: 'RETURNED', reason: '检测到输入', at: s1.updatedAt + 1000 });
  assert.equal(s2.presence, 'RETURNED');
  assert.ok(s2.generation > s1.generation);
});

test('S6 activity 事件：她此刻在干嘛，进字段但不泄露路径', () => {
  const s0 = makeInitialState();
  const s1 = applyEvent(s0, {
    type: 'activity', text: '在游乐场写便签',
    path: '/srv/\qq-bridge\\playground\\note.txt', at: s0.updatedAt + 1000
  });
  assert.equal(s1.fields.activity, '在游乐场写便签');
  const line = renderRuntimeLine(s1);
  assert.ok(!line.includes('/srv/\'), '渲染不得泄露路径');
  assert.ok(!line.includes('note.txt'));
});

test('S7 渲染是人话一行：告诉老大此刻的她在哪、在干嘛', () => {
  const s0 = makeInitialState();
  const s1 = applyEvent(s0, { type: 'venue-enter', venue: 'qq', at: s0.updatedAt + 1000 });
  const s2 = applyEvent(s1, { type: 'activity', text: '正翻记事本', at: s1.updatedAt + 1000 });
  const line = renderRuntimeLine(s2);
  assert.match(line, /此刻/);
  assert.ok(line.includes('QQ'));
  assert.ok(line.includes('翻记事本'));
  assert.ok(!line.includes('generation'), '不泄露内部字段名');
  assert.ok(!line.includes('playground'));
});

test('S8 落盘/读回：原子写 + JSON 完整往返，坏文件降级初始态', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-state-'));
  const f = path.join(tmp, 'runtime.json');
  const s0 = makeInitialState();
  const s1 = applyEvent(s0, { type: 'venue-enter', venue: 'wechat', at: s0.updatedAt + 1000 });
  saveState(f, s1);
  assert.deepEqual(loadState(f), s1);
  fs.writeFileSync(f, '{bad json');
  assert.equal(loadState(f).identity, '小吉'); // 坏文件降级
// eslint-disable-next-line no-unused-vars
  const s3 = applyEvent(s0, { type: 'venue-enter', venue: 'qq', at: 9999999999999 });
  assert.equal(fs.readdirSync(tmp).includes('runtime.json'), true);
});

test('S9 注入接线：bridge 注入块读真实文件，场所切换后文案跟着变', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-inject-'));
  const f = path.join(tmp, 'runtime.json');
  let s = makeInitialState();
  saveState(f, s);
  const b1 = buildRuntimeStateBlock(f);
  assert.ok(b1.includes('此刻的她'));
  assert.ok(b1.includes('在家'));
  s = applyEvent(s, { type: 'venue-enter', venue: 'qq', at: s.updatedAt + 1000 });
  saveState(f, s);
  const b2 = buildRuntimeStateBlock(f);
  assert.ok(b2.includes('在 QQ'), '场所切到 QQ，注入文案必须跟着变（实时，非 60s 缓存）');
  assert.ok(!b2.includes('在家'));
  // 坏文件降级初始态（S8 已验证），注入块跟着渲染初始态，绝不抛、绝不崩
  fs.writeFileSync(f, '{bad');
  const b3 = buildRuntimeStateBlock(f);
  assert.ok(b3.includes('此刻的她'), '坏文件仍渲染出行，不崩');
  assert.doesNotThrow(() => buildRuntimeStateBlock(f));
});

test('S10 源码级接线断言：bridge 把注入块拼进 ourText，且 import 存在', () => {
  const bridge = bridgeSource();
  assert.ok(bridge.includes('buildRuntimeStateBlock'), 'bridge 必须 import 并调用注入块');
  // 2026-12-08 P0 拆快慢层：ourText = [runtimeNow, ourSlow]，ourSlow = [ourBase, homeDiary, xdHint]。
  // 判据原意是「runtimeNow 拼进 ourText 且放最前」——结构从 ourBase 换成 ourSlow 后语义不变，
  // 判据跟着更新：锁 runtimeNow 在 ourText 首位 + ourBase 仍在慢层里（慢层不能丢记忆）。
  assert.ok(/\[runtimeNow,\s*ourSlow/.test(bridge), '注入块必须拼进 ourText（放最前）');
  assert.ok(/\[ourBase,/.test(bridge), 'ourBase 必须在慢层 ourSlow 里（P0 拆层不能丢记忆）');
});
