#!/usr/bin/env node
/**
 * test-thought-harvest-branches.mjs — 心念收割的边界与"不该捡"的分支（2026-12-11）。
 *
 * `test-thought-harvest.mjs` 钉的是"该捡的捡到了"，这个文件钉反面：
 * **什么情况下必须什么都不捡**。主动开口的成本不对称——漏一条只是少说一句话，
 * 错一条就会说出"我们不是刚聊过吗"那种话。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harvestThoughtsFromMemoryV2 } from '../src/thought-harvest.js';

const H = 3600_000;
const now = 1_800_000_000_000;

test('输入不成形时不抛错，直接返回空', () => {
  assert.deepEqual(harvestThoughtsFromMemoryV2(), []);
  assert.deepEqual(harvestThoughtsFromMemoryV2(null, now), []);
  assert.deepEqual(harvestThoughtsFromMemoryV2({ recentMessages: '不是数组', activeTopics: '不是数组', pendingThoughts: 42 }, now), []);
  assert.deepEqual(harvestThoughtsFromMemoryV2({ recentMessages: [null, { text: '' }, { isSelf: false }] }, now), []);
});

test('问题扫描：遇到她自己发言就停，最多捡 2 条，重复只留一条', () => {
  const stopped = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: false, text: '更早的一个问题？', time: now - 3 * H },
      { isSelf: true, text: '我先回一句', time: now - 2 * H },
      { isSelf: false, text: '这个呢？', time: now - 1 * H },
    ],
  }, now);
  // 最后一条是对方的问题 → 捡；往前撞到 isSelf 就停，更早那条不捡
  assert.deepEqual(stopped.map((g) => g.motivation), ['memory-question']);
  assert.match(stopped[0].text, /这个呢/);

  const many = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: false, text: '第一个问题？', time: now - 3 * H },
      { isSelf: false, text: '第二个问题？', time: now - 2 * H },
      { isSelf: false, text: '第三个问题？', time: now - 1 * H },
    ],
  }, now);
  assert.equal(many.length, 2, '最多两条');

  const dup = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: false, text: '吃了吗？', time: now - 2 * H },
      { isSelf: false, text: '吃了吗？', time: now - 1 * H },
    ],
  }, now);
  assert.equal(dup.length, 1, '同一句话不重复捡');
});

test('问题文本会被压成一行并截到 120 字', () => {
  const long = `你${'很长的描述'.repeat(40)}？`;
  const [g] = harvestThoughtsFromMemoryV2({
    recentMessages: [{ isSelf: false, text: `多行\n内容 ${long}`, time: now - 1 * H }],
  }, now);
  assert.ok(g.text.length <= 120 + '他问过：'.length);
  assert.ok(!g.text.includes('\n'), '换行被压平');
  assert.ok(!/\s{2,}/.test(g.text), '连续空白被压成一个');
});

test('长期话题：太短/太长/带工作口径/刚聊过 的一律不捡', () => {
  const topics = [
    { text: '短', lastMentionAt: now - 10 * H },
    { text: '长'.repeat(61), lastMentionAt: now - 10 * H },
    { text: '这个项目要注意口径别乱说', lastMentionAt: now - 10 * H },
    { text: '周末想去哪儿玩这件事', lastMentionAt: now - 1 * H },
    { text: '说好的一起去看那部电影', lastMentionAt: now - 10 * H },
  ];
  const got = harvestThoughtsFromMemoryV2({ activeTopics: topics }, now);
  assert.equal(got.length, 1, '只有最后一条合格');
  assert.equal(got[0].motivation, 'memory-topic');
  assert.match(got[0].text, /^你们之前聊到：/);
});

test('具体事：12 小时到 7 天之间才问进展，太近和太久都不问', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: false, text: '明天要面试了好紧张', time: now - 1 * H },   // 太近
      { isSelf: false, text: '上周那个面试过了', time: now - 8 * 24 * H }, // 太久
      { isSelf: false, text: '后天要答辩了', time: now - 30 * H },        // 刚好能问
    ],
  }, now);
  const events = got.filter((g) => g.motivation === 'memory-event');
  assert.equal(events.length, 1);
  assert.match(events[0].text, /可以问问答辩后来怎样了/);
  assert.equal(events[0].expiresAt - events[0].createdAt, 12 * H);
});

test('她自己的事：只捡 6~72 小时内的自述，超时的不捡', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: true, text: '我在学吉他', time: now - 2 * H },   // 太近
      { isSelf: true, text: '我在追一部剧', time: now - 100 * H }, // 太久
      { isSelf: true, text: '我最近在练车', time: now - 20 * H }, // 合格（匹配「最近在」）
      { isSelf: true, text: '今天吃了火锅', time: now - 20 * H },  // 不是自述
    ],
  }, now);
  assert.equal(got.length, 1);
  assert.equal(got[0].motivation, 'memory-self');
  assert.match(got[0].text, /你之前说自己在「我最近在练车」/);
});

test('没有时间戳的消息不参与"隔了多久"的判断', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [{ isSelf: false, text: '明天面试？' }],
  }, now);
  assert.equal(got.length, 0, '不知道多久以前说的，就别当由头');
});