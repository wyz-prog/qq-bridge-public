#!/usr/bin/env node
/**
 * test-role-card-edges.mjs — 人格卡的 CRLF 与「按需小节」分支（2026-12-11）。
 *
 * 这几条不是新功能，是把已经写在注释里的承诺钉住：
 *   · 卡是在 Windows 上手写的，CRLF 必须能解析（注释里记着 11-28 那次"11 节变 1 节"）；
 *   · 〔按需〕小节在没有触发词时**永远**不进骨架，也不该被 message 蒙进去；
 *   · 控制台预览里的"(开头部分)"是真的会出现在第一块没标题的内容上。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRoleSections, selectRoleText, roleSectionReport, roleCharStats,
} from '../src/role-card.js';

const CARD = [
  '这是卡片的开头，没有标题。',
  '',
  '## 你是谁',
  '你是小吉。',
  '',
  '## 状态描写 〔按需：忙什么|在干嘛〕',
  '这段只有被问到才注入。',
  '',
  '## 备用样例 〔按需〕',
  '这段没有触发词，永远不进骨架。',
  '',
  '## 分条方式 〔一代〕',
  '一代才用空格分条。',
].join('\r\n');

test('CRLF 的卡也能按标题切开（不是退化成一整块）', () => {
  const sections = parseRoleSections(CARD);
  assert.equal(sections.length, 5, '开头块 + 4 个标题块');
  assert.equal(sections[0].heading, null);
  assert.deepEqual(sections.slice(1).map((s) => s.heading), ['你是谁', '状态描写', '备用样例', '分条方式']);
  assert.equal(sections[0].lines[0], '这是卡片的开头，没有标题。', 'CRLF 不该在行尾留下 \\r');
});

test('按需小节：给了触发词才按 message 决定，没给触发词永远不进骨架', () => {
  const full = selectRoleText(CARD, 'v2');
  assert.match(full, /只有被问到才注入/, '默认 includeOnDemand 省略 = 全文注入（向后兼容）');
  assert.match(full, /这段没有触发词/);

  const skeleton = selectRoleText(CARD, 'v2', { includeOnDemand: false });
  assert.ok(!skeleton.includes('只有被问到才注入'), '骨架里没有按需小节');
  assert.ok(!skeleton.includes('这段没有触发词'), '没触发词的按需小节也不该被蒙进来');
  assert.match(skeleton, /你是小吉/, '常驻内容还在');

  const hit = selectRoleText(CARD, 'v2', { includeOnDemand: false, message: '你今天在干嘛呀' });
  assert.match(hit, /只有被问到才注入/, 'message 命中触发词才补进来');
  assert.ok(!hit.includes('这段没有触发词'), '别的按需小节不受影响');

  const miss = selectRoleText(CARD, 'v2', { includeOnDemand: false, message: '随便聊聊' });
  assert.ok(!miss.includes('只有被问到才注入'));
});

test('按需标记本身不会漏进注入文本', () => {
  const text = selectRoleText(CARD, 'v2');
  assert.ok(!/按需/.test(text), '标记已从标题里去掉');
  assert.match(text, /^## 状态描写$/m, '标题干净');
});

test('控制台预览：开头块显示"(开头部分)"，按需与触发词都报出来', () => {
  const report = roleSectionReport(CARD, 'v2');
  assert.equal(report[0].heading, '(开头部分)');
  const onDemand = report.find((r) => r.heading === '状态描写');
  assert.equal(onDemand.onDemand, true);
  assert.deepEqual(onDemand.triggers, ['忙什么', '在干嘛']);
  const gen1 = report.find((r) => r.heading === '分条方式');
  assert.equal(gen1.injected, false, '一代专属小节在二代不注入');
  assert.equal(gen1.mode, 'v1');
});

test('字符统计：骨架必须比全文短，且分模式计数自洽', () => {
  const stats = roleCharStats(CARD);
  assert.ok(stats.v2Skeleton < stats.v2, '骨架比全文短（按需小节被挪出去了）');
  assert.ok(stats.v1Skeleton <= stats.v1);
  assert.equal(stats.total, CARD.replace(/\r\n?/g, '\n').length, 'total 是化行尾之后的长度');
  assert.ok(stats.v1Only > 0 && stats.v2Only === 0, '这张卡只有一代专属内容');
  assert.ok(stats.onDemand > 0);
});

test('空文本/非字符串不崩', () => {
  // 空文本会解析出「一个空的开头块」，这是当前实现的既定行为；要紧的是它不抛错、注入文本为空。
  assert.ok(parseRoleSections('').every((s) => s.lines.join('').trim() === ''));
  assert.ok(parseRoleSections(null).every((s) => s.lines.join('').trim() === ''));
  assert.equal(selectRoleText(undefined, 'v2'), '');
  // 预览里同样是一个 chars=0 的"(开头部分)"，不含任何内容
  assert.deepEqual(roleSectionReport(null, 'v1').map((r) => [r.heading, r.chars]), [['(开头部分)', 0]]);
});