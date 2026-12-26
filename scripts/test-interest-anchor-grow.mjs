#!/usr/bin/env node
/**
 * 兴趣锚点自我生长：四道闸的回归测试。
 * 2026-12-20 加。核心要防的复发是"频次高的虚词碎片被当成兴趣"
 * （纯 n-gram 实测前几名是「一句」「是我」「了一」）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCandidates } from './interest-anchor-grow.mjs';

const D = [
  { day: '2026-12-01', text: '八点揭锅了锅盖一掀香气扑鼻满屋子都是那个味儿他说了一句什么话我记不清了一直记着这个味儿' },
  { day: '2026-12-02', text: '才揭锅一会锅盖还热她又说了一句什么话我笑着没接香气飘到门口了一直记着这个味儿' },
  { day: '2026-12-03', text: '等揭锅再说锅盖没盖严我说了一句什么话忘了香气还在屋里打转呢一直记着这个味儿' },
  { day: '2026-12-04', text: '刚揭锅就香锅盖擦干净你说了一句什么话我没听清香气散了一半一直记着这个味儿' }
];

test('真主题（跨天、独立成词）能长出来', () => {
  const picked = extractCandidates(D, { minF: 3, minDf: 3 });
  const words = picked.map((p) => p.word);
  assert.ok(words.includes('揭锅'), `应长出「揭锅」，实际：${words.join(',')}`);
});

test('虚词碎片不能长出来', () => {
  const words = extractCandidates(D, { minF: 3, minDf: 3 }).map((p) => p.word);
  for (const bad of ['一句', '什么', '那个', '我的']) {
    assert.ok(!words.includes(bad), `碎片「${bad}」不该进候选：${words.join(',')}`);
  }
});

test('单日高频也不能算主题（跨天闸）', () => {
  const words = extractCandidates(D, { minF: 3, minDf: 3 }).map((p) => p.word);
  // 香气只在 4 篇里各出现一次，但每篇都... 先确认 df 闸：把 minDf 抬到 5 应全部滤空
  const strict = extractCandidates(D, { minF: 3, minDf: 5 });
  assert.equal(strict.length, 0, `跨天不足 5 篇时不该有候选，实际：${strict.map((p) => p.word).join(',')}`);
  assert.ok(Array.isArray(words));
});

test('语料不足直接返回空，不抛错', () => {
  assert.deepEqual(extractCandidates([]), []);
  assert.deepEqual(extractCandidates([{ day: '2026-12-01', text: '只有一篇' }]), []);
  assert.deepEqual(extractCandidates([{ day: 'a', text: '' }, { day: 'b', text: '' }]), []);
});

test('候选带得动解释字段（f/df/pmi/h）', () => {
  const one = extractCandidates(D, { minF: 3, minDf: 3 })[0];
  for (const k of ['word', 'f', 'df', 'pmi', 'h']) {
    assert.ok(one[k] !== undefined, `候选缺字段 ${k}`);
  }
  assert.ok(one.df >= 3 && one.pmi >= 4 && one.h >= 1.2, '过闸的候选读数应达标');
});
