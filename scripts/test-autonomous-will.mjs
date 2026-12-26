// 意愿层判据（2026-12-08）：她能自己说「不想做」，而且失败一律按不做处理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WILL_DEFAULTS, resolveWillConfig, describeEmotions, buildWillPrompt,
  parseWill, askWill, recordWill, lastActivityFrom
} from '../src/autonomous/autonomous-will-lib.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'will-'));
}

test('W① 默认开启；false 关闭；数值夹取', () => {
  const d = resolveWillConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.model, WILL_DEFAULTS.model);
  assert.equal(resolveWillConfig({ autonomous: { will: false } }).enabled, false);
  const c = resolveWillConfig({ autonomous: { will: { maxTokens: 99999, timeoutMs: 1, temperature: 9 } } });
  assert.equal(c.maxTokens, 1200);
  assert.equal(c.timeoutMs, 3000);
  assert.equal(c.temperature, 1.5);
});

test('W② 情绪翻成人话只挑突出的几维', () => {
  const s = describeEmotions({ joy: 85.4, fatigue: 10.9, anger: 3 });
  assert.match(s, /开心 85/);
  assert.match(s, /困 11/);
  assert.doesNotMatch(s, /生气/);
});

test('W③ 素材只写她真有的：主题/弧线/上次动手/旧记忆', () => {
  const p = buildWillPrompt({
    at: new Date('2026-12-08T22:30:00+08:00').getTime(),
    emotions: { joy: 80, fatigue: 20 },
    theme: { text: '青花瓷' },
    arc: { title: '房间与自己的时间', days: 3 },
    memories: [{ text: '翻到一张旧纸条' }],
    lastActivityAt: new Date('2026-12-08T20:00:00+08:00').getTime(),
    group: { id: '<group-id>', quiet: true }
  });
  assert.match(p, /晚上/);
  assert.match(p, /最近在琢磨：青花瓷/);
  assert.match(p, /第 3 天/);
  assert.match(p, /2 小时前/);
  assert.match(p, /翻到一张旧纸条/);
  assert.match(p, /最近没什么人说话/);
  assert.match(p, /不想做也可以/);
});

test('W④ parseWill：正常/带围栏都能抠出来', () => {
  assert.deepEqual(parseWill('{"want":"rest","what":"","why":"有点困"}'),
    { want: 'rest', what: '', why: '有点困' });
  const fenced = parseWill('好的：\n```json\n{"want":"do","what":"翻翻旧纸条","why":"想看看"}\n```');
  assert.equal(fenced.want, 'do');
  assert.equal(fenced.what, '翻翻旧纸条');
});

test('W⑤ parseWill：不合规一律 null（宁可不做，不替她编）', () => {
  assert.equal(parseWill(''), null);
  assert.equal(parseWill('我想休息'), null);
  assert.equal(parseWill('{"want":"play","what":"x"}'), null);
  assert.equal(parseWill('{"want":"do","what":""}'), null, 'do 没有内容 = 没想清楚');
  assert.equal(parseWill('{"want":"talk","what":"C:\\\\secret\\\\a.txt"}'), null, '路径算污染');
  assert.equal(parseWill('{"want":"talk","what":"看门禁日志"}'), null, '门禁/日志算污染');
});

test('W⑥ askWill：模型失败/超时/胡说 → rest', async () => {
  const boom = async () => { throw new Error('timeout'); };
  const r1 = await askWill({ cfg: {}, chat: boom });
  assert.equal(r1.want, 'rest');
  assert.equal(r1.source, 'chat-error');

  const junk = async () => ({ text: '我觉得吧……' });
  const r2 = await askWill({ cfg: {}, chat: junk });
  assert.equal(r2.want, 'rest');
  assert.equal(r2.source, 'unparsable');

  const ok = async () => ({ text: '{"want":"talk","what":"今天好安静啊","why":"想找人说句话"}' });
  const r3 = await askWill({ cfg: {}, chat: ok });
  assert.equal(r3.want, 'talk');
  assert.equal(r3.what, '今天好安静啊');
  assert.equal(r3.source, 'model');
});

test('W⑦ 关闭时直接 rest，不调模型', async () => {
  let called = 0;
  const chat = async () => { called++; return { text: '{"want":"do","what":"x","why":"y"}' }; };
  const r = await askWill({ cfg: { autonomous: { will: { enabled: false } } }, chat });
  assert.equal(r.want, 'rest');
  assert.equal(r.source, 'disabled');
  assert.equal(called, 0);
});

test('W⑧ 记账：rest 不算「动过」，do/talk 才算', () => {
  const d = tmp();
  recordWill({ root: d, cfg: {}, at: 1000, will: { want: 'rest', why: '困' } });
  assert.equal(lastActivityFrom({ root: d, cfg: {} }), 0);
  recordWill({ root: d, cfg: {}, at: 2000, will: { want: 'do', what: '翻纸条' } });
  recordWill({ root: d, cfg: {}, at: 3000, will: { want: 'rest' } });
  assert.equal(lastActivityFrom({ root: d, cfg: {} }), 2000);
  const rows = fs.readFileSync(path.join(d, 'state', 'autonomous', 'will-log.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].want, 'rest');
  fs.rmSync(d, { recursive: true, force: true });
});

test('W⑨ 投入度只认她自己给的数，缺省不补', async () => {
  const none = parseWill('{"want":"do","what":"翻旧纸条","why":"想看看"}');
  assert.equal('invest' in none, false, '她没给就绝不能替她填一个默认值');
  assert.equal(parseWill('{"want":"do","what":"看视频","why":"入迷","invest":0.8}').invest, 0.8);
  assert.equal(parseWill('{"want":"do","what":"看视频","why":"入迷","invest":9}').invest, 1, '越界夹到 1');
  assert.equal(parseWill('{"want":"do","what":"看视频","why":"入迷","invest":-0.2}').invest, 0, '越界夹到 0');
  assert.equal('invest' in parseWill('{"want":"do","what":"看视频","why":"入迷","invest":"说不好"}'), false, '胡说的数不采信');
  const r = await askWill({ cfg: {}, chat: async () => ({ text: '{"want":"do","what":"看视频","why":"入迷","invest":0.7}' }) });
  assert.equal(r.invest, 0.7, '她自己给的投入度要原样带到调用方');
});
