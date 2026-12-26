// 轻量记忆检索判据（2026-12-08）。
// 目标：①只读真实数据源（经历账 / 她的一天）②相关 query 命中、无关 query 返回空
//      ③近义重复只留一条（Jaccard 去重）④空输入不注入。
// 全部在临时目录里造假数据，绝不碰真实 state / playground。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as lib from '../src/autonomous/autonomous-recall-lib.js';

const { RECALL_DEFAULTS, resolveRecallConfig, tokenize, loadMemories, scoreMemory, retrieveMemories, formatRecallForPrompt } = lib;

const dirs = [];
function makeRoot(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `qq-${tag}-`));
  dirs.push(d);
  fs.mkdirSync(path.join(d, 'state', 'autonomous'), { recursive: true });
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  return d;
}
test.after(() => {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响判据 */ }
  }
});

// 夹具：两条近义重复的「平潭」记忆（Jaccard ≈ 0.89）+ 一条无关经历的账
function seedRoot() {
  const root = makeRoot('recall');
  const rows = [
    { id: 'ep-aaaa0001', ts: '2026-12-08T02:00:00.000Z', theme: '平潭海边视频真好看', decision_reason: '整理回忆', outcome: 'ok' },
    { id: 'ep-aaaa0002', ts: '2026-12-06T02:00:00.000Z', theme: '平潭海边视频真好看啊', decision_reason: '整理回忆', outcome: 'ok' },
    { id: 'ep-bbbb0003', ts: '2026-12-07T03:00:00.000Z', theme: '锅汤分工写进账本', decision_reason: '空闲做点小事', outcome: 'ok' },
    // 坏行：接口要求跳过而不是抛错
    '{ 这不是 JSON'
  ];
  fs.writeFileSync(path.join(root, 'state', 'autonomous', 'episodic.jsonl'), rows
    .map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))
    .join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(root, 'playground', 'her-day-2026-12-08.md'), [
    '# 她的一天 · 2026-12-08',
    '',
    '- 09:20 写了一张小纸条：早上想给哥哥煮一锅汤，守了很久火。',
    '- 21:05 拍了一张此刻的屏幕：窗外下雨，屋里很安静。',
    ''
  ].join('\n'), 'utf8');
  return root;
}

// ---------- R① 配置解析 ----------
test('R① resolveRecallConfig 默认值 + 数值 clamp', () => {
  const d = resolveRecallConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.topK, RECALL_DEFAULTS.topK);
  assert.equal(d.halfLifeDays, RECALL_DEFAULTS.halfLifeDays);
  assert.equal(d.maxItemChars, RECALL_DEFAULTS.maxItemChars);

  const c = resolveRecallConfig({
    autonomous: { recall: { topK: 99, halfLifeDays: -1, kwWeight: 9, recencyWeight: -3, jaccardMax: 5, maxItemChars: 1 } }
  });
  assert.equal(c.topK, 10, 'topK 上限 10');
  assert.equal(c.halfLifeDays, 0.5, '半衰期下限 0.5 天');
  assert.equal(c.kwWeight, 1, '权重夹到 0~1');
  assert.equal(c.recencyWeight, 0, '权重不取负');
  assert.equal(c.jaccardMax, 1, '相似度阈值上限 1');
  assert.equal(c.maxItemChars, 10, '单条长度下限 10');
  assert.equal(resolveRecallConfig({ autonomous: { recall: { topK: 0 } } }).topK, 1, 'topK 下限 1');
  assert.equal(resolveRecallConfig({ autonomous: { recall: false } }).enabled, false, 'recall:false 可整段关闭');
});

// ---------- R② 分词 ----------
test('R② tokenize 中文 bigram、英文/数字按词、去单字噪声', () => {
  const t = tokenize('平潭的海 Hello 2026 的');
  assert.ok(t.includes('平潭'), '中文切成 bigram');
  assert.ok(t.includes('潭的'), '相邻两字成组');
  assert.ok(t.includes('hello'), '英文转小写整词');
  assert.ok(t.includes('2026'), '数字整词保留');
  assert.equal(t.includes('的'), false, '单字不成词，去噪');
  assert.deepEqual(tokenize(''), [], '空串返回空数组');
  assert.deepEqual(tokenize(null), [], 'null 返回空数组');
});

// ---------- R③ 只读真实数据源 ----------
test('R③ loadMemories 读完经历账与「她的一天」，坏行跳过', () => {
  const root = seedRoot();
  const mems = loadMemories({ root, cfg: {} });
  assert.ok(mems.length >= 4, `至少 4 条真实记忆，实际 ${mems.length}`);
  const sources = new Set(mems.map((m) => m.source));
  assert.ok(sources.has('episodic'), '读到经历账');
  assert.ok(sources.has('journal'), '读到她的这一天');
  assert.ok(mems.every((m) => m.text.length >= 4), '短文本已丢弃');
  assert.ok(mems.every((m) => Number.isFinite(m.at) && m.at > 0), 'at 是有效毫秒时间戳');

  const journal = mems.find((m) => m.source === 'journal' && m.text.includes('煮一锅汤'));
  assert.ok(journal, '日记正文已去掉时间戳/动作标签');
  assert.equal(journal.importance, 0.4, '日记重要性 0.4');

  // 目录不存在 → 空数组，不抛错
  assert.deepEqual(loadMemories({ root: makeRoot('recall-empty'), cfg: {} }), [], '无数据返回空数组');
});

// ---------- R④ 相关命中 / 无关为空 ----------
test('R④ retrieveMemories 相关 query 命中、无关与空 query 返回空', () => {
  const root = seedRoot();
  const at = Date.parse('2026-12-08T12:00:00.000Z');

  const hit = retrieveMemories({ root, cfg: {}, query: '平潭', at });
  assert.ok(hit.length >= 1, '相关 query 必须命中');
  assert.ok(hit[0].text.includes('平潭'), `命中内容相关，实际「${hit[0].text}」`);
  assert.ok(hit[0].score > 0, '得分大于 0');

  const journalHit = retrieveMemories({ root, cfg: {}, query: '锅汤', at });
  assert.ok(journalHit.some((r) => r.text.includes('一锅汤')), '跨数据源也能召回');

  assert.deepEqual(retrieveMemories({ root, cfg: {}, query: '量子力学', at }), [], '无关 query 不硬凑');
  assert.deepEqual(retrieveMemories({ root, cfg: {}, query: '', at }), [], '空 query 返回空');
  assert.deepEqual(retrieveMemories({ root, cfg: {}, query: '的', at }), [], '纯单字 query 无有效 token');
  for (const r of hit) assert.ok(r.score > 0, '不返回 0 分记忆');
});

// ---------- R⑤ 近义去重 ----------
test('R⑤ 近义重复只留一条（Jaccard 去重，保留分高的）', () => {
  const root = seedRoot();
  const at = Date.parse('2026-12-08T12:00:00.000Z');
  const mems = loadMemories({ root, cfg: {} });
  assert.equal(mems.filter((m) => m.text.includes('平潭')).length, 2, '夹具里确实有两条近义记忆');

  const hit = retrieveMemories({ root, cfg: {}, query: '平潭海边视频', at });
  assert.equal(hit.filter((r) => r.text.includes('平潭')).length, 1, '近义重复只保留一条');

  // 去重要保留高分那条（新近度更高 → 时间更近的那句）
  assert.match(hit[0].text, /真好看$/, `保留分数更高的原文，实际「${hit[0].text}」`);

  // 把阈值放到 1：两条不同文本的近义句都留下 —— 说明去重是「按相似度」而不是「按文本相等」。
  const noDedupe = retrieveMemories({ root, cfg: { autonomous: { recall: { jaccardMax: 1, topK: 5 } } }, query: '平潭海边视频', at });
  assert.equal(noDedupe.filter((r) => r.text.includes('平潭')).length, 2, 'jaccardMax=1 时两条近义句都保留');
});

// ---------- R⑥ 打分口径 ----------
test('R⑥ scoreMemory：无命中记 0，新近度更高则分更高', () => {
  const cfg = {};
  const at = Date.parse('2026-12-08T00:00:00.000Z');
  const q = tokenize('平潭');
  const fresh = { text: '平潭的海边', at: at - 3600_000, importance: 0.5, source: 'episodic' };
  const old = { text: '平潭的海边', at: at - 30 * 86_400_000, importance: 0.5, source: 'episodic' };
  const miss = { text: '锅汤分工', at, importance: 0.5, source: 'episodic' };

  const f = scoreMemory(fresh, q, { at, cfg });
  const o = scoreMemory(old, q, { at, cfg });
  assert.ok(f.kw > 0 && o.kw > 0, '有命中 kw > 0');
  assert.ok(f.score > o.score, `越新分越高：${f.score} > ${o.score}`);
  assert.deepEqual(scoreMemory(miss, q, { at, cfg }), { score: 0, kw: 0 }, '无命中直接 0 分');
  assert.deepEqual(scoreMemory(fresh, [], { at, cfg }), { score: 0, kw: 0 }, '无 query token 直接 0 分');
});

// ---------- R⑦ 渲染 ----------
test('R⑦ formatRecallForPrompt 空输入返回空串，有内容带固定抬头', () => {
  assert.equal(formatRecallForPrompt([], {}), '', '空数组 → 空串（调用方不注入）');
  assert.equal(formatRecallForPrompt(null, {}), '', 'null → 空串');
  assert.equal(formatRecallForPrompt([{ text: '' }], {}), '', '全是空文本 → 空串');

  const root = seedRoot();
  const items = retrieveMemories({ root, cfg: {}, query: '平潭', at: Date.parse('2026-12-08T12:00:00.000Z') });
  const text = formatRecallForPrompt(items, { maxItems: 1, maxItemChars: 12 });
  assert.ok(text.startsWith('你还记得：'), `固定抬头，实际「${text}」`);
  const lines = text.split('\n');
  assert.equal(lines.length, 2, 'maxItems=1 只渲染一条');
  assert.ok(lines[1].startsWith('- '), '列表项以 - 开头');
  assert.ok(lines[1].length <= 14, '单条按 maxItemChars 截断');
});
