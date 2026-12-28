// 睡眠期后台反刍 agent（sleep-reflect-lib.js）的判据。
// 目标：空闲期把人生线/关系摘要压成「洞察」，主对话只读结论，不再每轮塞原文。
// TDD：先红（模块不存在），再写实现。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SLEEP_DEFAULTS, resolveSleepConfig, buildSleepInput, parseSleepReply,
  validateInsights, runSleepReflect, buildLearnedContextBlock,
  sleepFilePath, resetSleepState
} from '../src/sleep-reflect-lib.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-reflect-')); }
const NOW = Date.parse('2026-12-05T12:00:00Z');

const GOOD_REPLY = JSON.stringify({
  insights: [
    { text: '被当成大人了那回，我其实有点飘', kind: 'relation', confidence: 0.9,
      evidence: '第一回被当成大人了' },
    { text: '他今天夸了别人，我有点在意', kind: 'habit', confidence: 0.8,
      evidence: '今天夸了别人' }
  ]
});

function fakeChat(reply = GOOD_REPLY) {
  const calls = [];
  const fn = async (p) => { calls.push(p); return { text: reply, usage: { total_tokens: 123 } }; };
  fn.calls = calls;
  return fn;
}

test('resolveSleepConfig：默认值 + 越界 clamp', () => {
  const d = resolveSleepConfig({});
  assert.equal(d.model, SLEEP_DEFAULTS.model);
  assert.equal(d.enabled, true);
  assert.ok(d.idleAfterMs >= 60000);
  const c = resolveSleepConfig({ experience: { sleepReflect: {
    idleAfterMs: -5, maxInsights: 99999, minConfidence: 3, enabled: false
  } } });
  assert.equal(c.enabled, false);
  assert.equal(c.idleAfterMs, 60000, '空闲下限钳到 60s');
  assert.ok(c.maxInsights <= 100, '洞察上限有界');
  assert.equal(c.minConfidence, 1, '置信度上限钳到 1');
});

test('buildSleepInput：人生线/对话/摘要三源拼接 + 超长截断', () => {
  const episodes = [
    { when: '2026-12-01', what: '第一回被当成大人了', feel: '有点飘', kind: 'first' },
    { when: '2026-12-03', what: '他出门前说早点回来', feel: '等了一晚上', kind: 'relation' }
  ];
  const recent = [
    { isSelf: false, sender: '老大', text: '今天夸了别人' },
    { isSelf: true, text: '哼，那我不理你了' }
  ];
  const out = buildSleepInput({ episodes, recent, ourText: '【我们之间的事】白饭=token', maxInputChars: 6000 });
  assert.match(out, /第一回被当成大人了/);
  assert.match(out, /早点回来/);
  assert.match(out, /老大：今天夸了别人/);
  assert.match(out, /白饭=token/);
  const clipped = buildSleepInput({ episodes, recent, ourText: 'X'.repeat(9000), maxInputChars: 300 });
  assert.ok(clipped.length <= 320, '超长输入被截断');
});

test('parseSleepReply：容忍 ```json 包裹和前后废话', () => {
  assert.deepEqual(parseSleepReply('```json\n{"insights":[]}\n```'), { insights: [] });
  assert.equal(parseSleepReply('好的，我想通了'), null);
  assert.equal(parseSleepReply(''), null);
});

test('validateInsights：低置信/无证据/证据不落地/太短 一律丢弃', () => {
  const cfg = resolveSleepConfig({});
  const input = '他夸别人、跟别人聊得热，你会阴阳一句；睡前贫嘴';
  const j = { insights: [
    { text: '有效的洞察', kind: 'relation', confidence: 0.9, evidence: '你会阴阳一句' },
    { text: '置信太低', kind: 'habit', confidence: 0.2, evidence: '你会阴阳一句' },
    { text: '没证据', kind: 'habit', confidence: 0.9, evidence: '' },
    { text: '证据是编的', kind: 'habit', confidence: 0.9, evidence: '他熬夜加班到凌晨三点' },
    { text: '短', kind: 'habit', confidence: 0.9, evidence: '你会阴阳一句' }
  ] };
  const res = validateInsights(j, input, cfg);
  assert.equal(res.insights.length, 1, '只有第一条够格');
  assert.match(res.insights[0].text, /有效的洞察/);
  assert.equal(res.reason, undefined);
  assert.equal(validateInsights(null, input, cfg).insights.length, 0);
});

test('runSleepReflect：端到端跑一次，写结论文件 + 统计', async () => {
  resetSleepState();
  const dir = tmp();
  const chat = fakeChat();
  const r = await runSleepReflect({
    stateDir: dir, cfg: {}, key: 'private:<qq-id>',
    episodes: [{ what: '第一回被当成大人了', feel: '有点飘' }],
    recent: [{ isSelf: false, sender: '老大', text: '今天夸了别人' }],
    ourText: '', chat, at: NOW, log: () => {}
  });
  assert.equal(r.scheduled, true);
  assert.equal(r.stored, true);
  assert.equal(r.count, 2);
  assert.equal(chat.calls.length, 1, '后台只跑一次模型');
  const saved = JSON.parse(fs.readFileSync(sleepFilePath(dir), 'utf8'));
  assert.equal(saved.insights.length, 2);
  assert.equal(saved.insights[0].kind, 'relation');
  assert.match(saved.insights[0].text, /被当成大人/);
  assert.ok(saved.updatedAt);
});

test('runSleepReflect：同 key 冷却内不重复跑', async () => {
  resetSleepState();
  const dir = tmp();
  const cfg = { experience: { sleepReflect: { minGapMs: 6 * 3600_000 } } };
  const chat = fakeChat();
  await runSleepReflect({ stateDir: dir, cfg, key: 'private:1', episodes: [], recent: [], chat, at: NOW });
  const r2 = await runSleepReflect({ stateDir: dir, cfg, key: 'private:1', episodes: [], recent: [], chat, at: NOW + 1000 });
  assert.equal(r2.scheduled, false);
  assert.equal(r2.reason, 'gap');
  assert.equal(chat.calls.length, 1);
});

test('runSleepReflect：日上限 + 坏 JSON 不写文件 + 模型抛错静默', async () => {
  resetSleepState();
  const dir = tmp();
  // 坏 JSON
  const rBad = await runSleepReflect({
    stateDir: dir, cfg: {}, key: 'private:bad', episodes: [], recent: [],
    chat: fakeChat('我想通了但没有 JSON'), at: NOW
  });
  assert.equal(rBad.scheduled, true);
  assert.equal(rBad.stored, false);
  assert.equal(rBad.reason, 'bad-json');
  assert.equal(fs.existsSync(sleepFilePath(dir)), false, '坏 JSON 绝不留痕');

  // 抛错
  const rErr = await runSleepReflect({
    stateDir: dir, cfg: {}, key: 'private:err', episodes: [], recent: [],
    chat: async () => { throw new Error('boom'); }, at: NOW + 10
  });
  assert.equal(rErr.stored, false);
  assert.match(String(rErr.reason), /^error:/);

  // 日上限
  resetSleepState();
  const capped = { experience: { sleepReflect: { minGapMs: 0, maxPerDay: 1 } } };
  await runSleepReflect({ stateDir: tmp(), cfg: capped, key: 'private:a', episodes: [], recent: [], chat: fakeChat(), at: NOW });
  const rCap = await runSleepReflect({ stateDir: tmp(), cfg: capped, key: 'private:b', episodes: [], recent: [], chat: fakeChat(), at: NOW + 1000 });
  assert.equal(rCap.scheduled, false);
  assert.equal(rCap.reason, 'day-cap');
});

test('洞察账有界：超过 maxInsights 只留最新的', async () => {
  resetSleepState();
  const dir = tmp();
  const cfg = { experience: { sleepReflect: { minGapMs: 0, maxPerDay: 99, maxInsights: 3 } } };
  const many = JSON.stringify({ insights: Array.from({ length: 8 }, (_, i) => ({
    text: `洞察编号${i}有效内容`, kind: 'habit', confidence: 0.9, evidence: '睡前贫嘴'
  })) });
  await runSleepReflect({ stateDir: dir, cfg, key: 'private:1',
    episodes: [{ what: '睡前贫嘴' }], recent: [], chat: fakeChat(many), at: NOW });
  const saved = JSON.parse(fs.readFileSync(sleepFilePath(dir), 'utf8'));
  assert.equal(saved.insights.length, 3, '有界账只留 3 条');
});

test('buildLearnedContextBlock：只读结论、有预算、无账返回空串', () => {
  const dir = tmp();
  assert.equal(buildLearnedContextBlock(dir), '');
  fs.mkdirSync(path.join(dir, 'sleep'), { recursive: true });
  fs.writeFileSync(sleepFilePath(dir), JSON.stringify({
    updatedAt: new Date(NOW).toISOString(),
    insights: [
      { text: '他夸别人时我会阴阳，其实在等他哄', kind: 'relation', confidence: 0.9, at: NOW },
      { text: '睡前贫嘴比讲道理更合他意', kind: 'habit', confidence: 0.8, at: NOW }
    ]
  }), 'utf8');
  const block = buildLearnedContextBlock(dir, { injectMaxChars: 300 });
  assert.match(block, /他夸别人时我会阴阳/);
  assert.match(block, /想通的/);
  assert.ok(block.length <= 320, '注入块受预算约束');
  assert.doesNotMatch(block, /evidence|confidence/, '只给结论，不给模型原始字段');
});

test('runSleepReflect 合并旧账时不能吞掉 events', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'sleep'), { recursive: true });
  fs.writeFileSync(sleepFilePath(dir), JSON.stringify({
    updatedAt: new Date(NOW - 1000).toISOString(),
    insights: [{ text: '旧洞察', kind: 'habit', confidence: 0.9, evidence: '旧' }],
    events: [{ at: NOW - 1000, action: 'add', id: 'x', text: '历史一条' }]
  }), 'utf8');
  const chat = fakeChat(GOOD_REPLY);
  await runSleepReflect({ stateDir: dir, cfg: { experience: { sleepReflect: { minGapMs: 0, maxPerDay: 10 } } },
    key: 'private:1', episodes: [{ what: '第一回被当成大人了' }, { what: '今天夸了别人' }],
    chat, at: NOW });
  const saved = JSON.parse(fs.readFileSync(sleepFilePath(dir), 'utf8'));
  assert.equal(saved.events.length, 1, '反刍合并洞察不能吞掉修正层的 events');
});
