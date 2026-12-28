// 「所在」单测（2026-12-14 第二版）：位置跟事件走，不跟计时走。
// 判据：她走不走只看「还欠不欠一句回复」，不看在这儿待了几分钟。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  whereAmI, moveTo, settleWhere, canSpeakAt, departureLine, privateTurn
} from '../src/autonomous/autonomous-where-lib.js';
import { socialGate } from '../src/autonomous/autonomous-social-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'where-'));
const cfgAt = (root) => ({
  autonomous: {
    where: { file: path.join(root, 'where.json') },
    social: { enabled: true, groupId: '12345678', maxPerDay: 10, minGapMs: 0, minAffinity: 0 }
  }
});

test('W① 默认在群里（常驻地）', () => {
  const root = tmp();
  assert.equal(whereAmI({ root, cfg: cfgAt(root) }).where, 'group');
});

test('W② 欠你一句回复 → 挪到 owner，并在群里留一句', () => {
  const root = tmp();
  const cfg = cfgAt(root);
  const s = settleWhere({ root, cfg, now: Date.now(), privateBusyAt: { awaiting: true } });
  assert.equal(s.where, 'owner');
  assert.equal(s.moved, true);
  assert.match(s.line, /群里先不聊/);
});

test('W③ 人在老大那边时，群里的话轮不到她说', () => {
  const root = tmp();
  const cfg = cfgAt(root);
  const now = Date.now();
  moveTo({ root, cfg, to: 'owner', why: 'test', now: now - 1000 });
  const g = socialGate({ root, cfg, at: now });
  assert.equal(g.allow, false);
  assert.equal(g.reason, 'elsewhere:owner');
});

test('W④ 转场公告能发出去（同一句例外放行一次）', () => {
  const root = tmp();
  const cfg = cfgAt(root);
  const now = Date.now();
  moveTo({ root, cfg, to: 'owner', why: 'test', now: now - 1000 });
  assert.notEqual(socialGate({ root, cfg, at: now, skipWhere: true }).reason, 'elsewhere:owner');
});

test('W⑤ 回完了立刻就能走：不欠回复就回群，还会吭一声', () => {
  const root = tmp();
  const cfg = cfgAt(root);
  const now = Date.now();
  moveTo({ root, cfg, to: 'owner', why: 'test', now: now - 30 * 1000 }); // 只待了 30 秒
  const s = settleWhere({ root, cfg, now, privateBusyAt: { awaiting: false } });
  assert.equal(s.where, 'group');
  assert.equal(s.moved, true);
  assert.match(s.line, /我回来了/);
  assert.equal(canSpeakAt(whereAmI({ root, cfg }).where, 'group'), true);
});

test('W⑥ 不欠回复就不用等：刚到也能立刻走，没有最小停留', () => {
  const root = tmp();
  const cfg = cfgAt(root);
  const now = Date.now();
  moveTo({ root, cfg, to: 'owner', why: 'test', now });
  const s = settleWhere({ root, cfg, now: now + 1000, privateBusyAt: { awaiting: false } });
  assert.equal(s.where, 'group');
});

test('W⑦ 走的时候说话，同地不吭声', () => {
  assert.equal(departureLine('group', 'group'), '');
  assert.match(departureLine('group', 'owner'), /过去一下/);
  assert.match(departureLine('owner', 'group'), /回来了/);
});

test('W⑧ privateTurn：只有你的私聊、她没回 → 欠回复', () => {
  const root = tmp();
  const f = path.join(root, 'act.log');
  const now = Date.now();
  const hh = (ms) => new Date(ms).toTimeString().slice(0, 8);
  fs.writeFileSync(f, [
    `[${hh(now - 60000)}] private:10001 [reserved2] 消息已入未读：在吗`,
    `[${hh(now - 30000)}] group:222 有人说话`
  ].join('\n'));
  const t = privateTurn({ root, file: f, now });
  assert.equal(t.awaiting, true);
});

test('W⑨ privateTurn：她回过一句 → 不欠了（跟过了多久无关，报错不算说话）', () => {
  const root = tmp();
  const f = path.join(root, 'act.log');
  const now = Date.now();
  const hh = (ms) => new Date(ms).toTimeString().slice(0, 8);
  fs.writeFileSync(f, [
    `[${hh(now - 60000)}] private:10001 [reserved2] 消息已入未读：在吗`,
    `[${hh(now - 55000)}] private:10001 回复：在的`,
    `[${hh(now - 50000)}] private:10001 模型侧失败，同模型重试`
  ].join('\n'));
  const t = privateTurn({ root, file: f, now });
  assert.equal(t.awaiting, false);
  assert.ok(t.lastOutAt > t.lastInAt);
});