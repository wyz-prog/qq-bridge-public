/**
 * 好感度（affinity）× 情绪（emotion）轻耦合回归测试。
 *
 * 守的是一件事：**调制只发生在注入文本那一刻，绝不写回任何账本**。
 *   1. 各档位偏移量符合设计（敌对压、警惕降、暖加温、中性不动）；
 *   2. 没打过交道 / 老大（score = null）完全不调 —— 管理员豁免；
 *   3. 返回值被 clamp 在 0~100，不会因为负分/高分算出越界读数；
 *   4. 传入对象不被就地改写（纯函数），保证 personRec 真值不被污染。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { modulateByAffinity } from '../src/emotion/emotion-people.js';

// 基线读数：愉悦 55 / 亲近 50 / 活泼 52 / 抵触 8
const BASE = { joy: 55, affection: 50, playfulness: 52, anger: 8 };
const TIERS = { hostile: 20, wary: 40, warm: 78 };

test('敌对档（score 15 < hostile 20）：愉悦-18 亲近-22 活泼-12 抵触+6', () => {
  const r = modulateByAffinity(BASE, 15, TIERS);
  assert.equal(r.joy, 37);
  assert.equal(r.affection, 28);
  assert.equal(r.playfulness, 40);
  assert.equal(r.anger, 14);
});

test('警惕档（score 30 < wary 40）：愉悦-9 亲近-13，活泼/抵触不动', () => {
  const r = modulateByAffinity(BASE, 30, TIERS);
  assert.equal(r.joy, 46);
  assert.equal(r.affection, 37);
  assert.equal(r.playfulness, 52);
  assert.equal(r.anger, 8);
});

test('暖档（score 85 > warm 78）：愉悦+7 亲近+9 活泼+4', () => {
  const r = modulateByAffinity(BASE, 85, TIERS);
  assert.equal(r.joy, 62);
  assert.equal(r.affection, 59);
  assert.equal(r.playfulness, 56);
  assert.equal(r.anger, 8);
});

test('中性档（score 60）：四个维度一律不动', () => {
  const r = modulateByAffinity(BASE, 60, TIERS);
  assert.deepEqual(r, BASE);
});

test('没打过交道 / 老大豁免（score = null|undefined）：完全不调', () => {
  assert.deepEqual(modulateByAffinity(BASE, null, TIERS), BASE);
  assert.deepEqual(modulateByAffinity(BASE, undefined, TIERS), BASE);
});

test('边界：结果被 clamp 在 0~100，不会越界', () => {
  const low = modulateByAffinity({ joy: 5, affection: 3, playfulness: 2, anger: 0 }, 1, TIERS);
  assert.equal(low.joy, 0);
  assert.equal(low.affection, 0);
  assert.equal(low.playfulness, 0);
  assert.equal(low.anger, 6);
  const high = modulateByAffinity({ joy: 99, affection: 98, playfulness: 99, anger: 50 }, 100, TIERS);
  assert.equal(high.joy, 100);
  assert.equal(high.affection, 100);
  assert.equal(high.playfulness, 100);
});

test('纯函数：不就地改写传入的读数对象（真值不被污染）', () => {
  const input = { ...BASE };
  modulateByAffinity(input, 15, TIERS);
  assert.deepEqual(input, BASE, '传入对象被改写了 —— 这会污染 personRec 真值');
});
