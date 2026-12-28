#!/usr/bin/env node
/**
 * test-thought-harvest.mjs — 锁住「心念收割」的四条来源规则（2026-12-11 从 bridge.js 抽出）。
 *
 * 这个函数是主动开口的原料库：它从最近消息里捡"可以聊什么"，捡错了就会主动说废话。
 * 抽出前它在 4 万行的 main() 闭包里，一次都没被单独测过。这里只钉最容易回退的几条：
 *   ① 对方问了没回 → 捡问题
 *   ② 她自己的承诺必须同时有承诺词 + 交付动作，且不是道别话（"明天见"被当成承诺就成了废话，实测踩过）
 *   ③ 已有的 pendingThoughts 不许重复进
 *   ④ 最多 3 条
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harvestThoughtsFromMemoryV2 } from '../src/thought-harvest.js';

const H = 3600_000;
const now = 1_800_000_000_000;

test('对方问了没回 → 捡成问题', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [{ isSelf: false, text: '你明天面试几点？', time: now - 2 * H }],
  }, now);
  assert.equal(got.length, 1);
  assert.equal(got[0].text, '他问过：你明天面试几点？');
  assert.equal(got[0].motivation, 'memory-question');
  assert.equal(got[0].createdAt, now);
  assert.equal(got[0].expiresAt - got[0].createdAt, 24 * H, '问题的存活期是 24 小时');
});

test('道别话不算承诺，带交付动作的才算', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: true, text: '明天见', time: now - 1 * H },
      { isSelf: true, text: '改天给你带那个药', time: now - 3 * H },
    ],
  }, now);
  const promises = got.filter((g) => g.motivation === 'memory-promise');
  assert.equal(promises.length, 1, '「明天见」必须被道别规则挡掉');
  assert.equal(promises[0].text, '你答应过：改天给你带那个药');
});

test('pendingThoughts 里已有的不再重复捡', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [{ isSelf: false, text: '你在干嘛？', time: now - 1 * H }],
    pendingThoughts: [{ text: '他问过：你在干嘛？' }],
  }, now);
  assert.equal(got.filter((g) => g.motivation === 'memory-question').length, 0);
});

test('最多 3 条', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [
      { isSelf: false, text: '明天面试几点？', time: now - 20 * H },
      { isSelf: false, text: '上次那个体检结果怎么样？', time: now - 30 * H },
      { isSelf: true, text: '回头给你发照片', time: now - 2 * H },
      { isSelf: true, text: '我这两天在练车', time: now - 10 * H },
    ],
    activeTopics: [{ text: '说好的一起去看那部电影什么时候去', lastMentionAt: now - 20 * H }],
  }, now);
  assert.equal(got.length, 3);
});

test('超过 48 小时的问题不捡', () => {
  const got = harvestThoughtsFromMemoryV2({
    recentMessages: [{ isSelf: false, text: '在吗？', time: now - 49 * H }],
  }, now);
  assert.equal(got.length, 0);
});