#!/usr/bin/env node
// 换本子「生活摘要」的回归（2026-12-28）。
//
// 【为什么要有它】她换本子时只交接最近 60 条对话，生活记忆（当天说过什么、日记、
// 自己的状态）一份都不跟过去，表现为「一换本子就失忆」。这里锁死三件事：
//   1) activity 里只挑 qq_say 的正文，工具调用参数（qq_get_recent_messages 之类）不算「说过的话」；
//   2) 同一句说两遍只留一遍；坏 JSON 不炸；
//   3) 什么都没读到时返空串，而不是插一段空标题。
//
// 用法：node --test scripts/test-life-recap.mjs   （exit 0 = 全过）

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLifeRecap, pickSays, squeezeDiary } from '../src/lib/life-recap.js';

const say = (text, tool = 'qq_say') => JSON.stringify({ tool, summary: JSON.stringify({ place: 'group:1', text }) });

test('activity 里只挑 qq_say，工具参数不算她说过的话', () => {
  const lines = [
    say('保安有制服吗，包饭吗。'),
    say('{"key":"group:1","limit":15}', 'qq_get_recent_messages'),
    say('啊这'),
  ];
  assert.deepEqual(pickSays(lines), ['保安有制服吗，包饭吗。', '啊这']);
});

test('同一句说两遍只留一遍（忽略标点差异）', () => {
  const lines = [say('好欸'), say('好欸！'), say('好欸。')];
  assert.deepEqual(pickSays(lines), ['好欸']);
});

test('坏 JSON 不炸，跳过', () => {
  assert.deepEqual(pickSays(['{坏掉的', '', null, say('在')]), ['在']);
});

test('超长的一句截断并加省略号', () => {
  const long = '啊'.repeat(80);
  const out = pickSays([say(long)], { maxCharsEach: 10 });
  assert.equal(out[0].length, 11);
  assert.ok(out[0].endsWith('…'));
});

test('日记去 Markdown 记号并压成一行', () => {
  const diary = '# 今天\n\n- **早上** 被敲门吵醒\n- 下午写了点东西\n';
  assert.equal(squeezeDiary(diary), '今天 早上 被敲门吵醒 下午写了点东西');
});

test('摘要把她的状态、说过的话、日记拼在一起', () => {
  const recap = buildLifeRecap({
    activityLines: [say('在写东西')],
    diaryText: '今天很安静。',
    herState: { doing: '整理书架', mood: '有点困', plan: '晚上早点睡', planFor: '今晚', sleeping: false },
    now: 1_700_000_000_000,
  });
  assert.match(recap, /【我自己】在做：整理书架；心情：有点困；打算（今晚）：晚上早点睡/);
  assert.match(recap, /【今天说过】1\. 在写东西/);
  assert.match(recap, /【最近的日记】今天很安静。/);
});

test('睡着时写明睡了多久', () => {
  const now = 1_700_000_000_000;
  const recap = buildLifeRecap({ herState: { sleeping: true, sleepSince: now - 2 * 3600_000 }, now });
  assert.match(recap, /状态：睡着约 2 小时/);
});

test('什么都没读到 → 空串（不插空标题）', () => {
  assert.equal(buildLifeRecap({ activityLines: [], diaryText: '', herState: null }), '');
  assert.equal(buildLifeRecap({}), '');
});

test('超过字数上限会截断', () => {
  const recap = buildLifeRecap({
    activityLines: Array.from({ length: 6 }, (_, i) => say(`第${i}句` + '啊'.repeat(60))),
    herState: { doing: '做事' },
    maxChars: 50,
  });
  assert.ok(recap.length <= 51, `实际 ${recap.length}`);
  assert.ok(recap.endsWith('…'));
});
