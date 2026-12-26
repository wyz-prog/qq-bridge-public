/**
 * 关系姿态裁决回归测试（2026-11-18）—— 守「好感度为主、亲密度为副」。
 *
 * 守四件事：
 *   1. 分档口径：敌对/警惕/暖/中性/未记账 五档判定正确；
 *   2. 闸门：敌对、警惕时 allowsWarmth=false（亲密度语气/撒娇被关），
 *      中性/暖/未记账=true；
 *   3. 兼容：没打过账（null）时退回 unknown、放行亲密度——不让从没被骂过的人变冷淡；
 *   4. 纯函数：不改入参、owner 软化只换措辞不抹态度、异常/非法入参降级不抛。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANCE, stanceOf, allowsWarmth, buildRelationStanceLine, relationStanceCatalog
} from '../src/relation-stance-lib.js';

const ACFG = { hostile: 20, wary: 40, base: 60, warmOffset: 18 };

test('分档：敌对 <20', () => {
  assert.equal(stanceOf(0, ACFG), STANCE.HOSTILE);
  assert.equal(stanceOf(19.9, ACFG), STANCE.HOSTILE);
});
test('分档：警惕 20~39', () => {
  assert.equal(stanceOf(20, ACFG), STANCE.WARY);
  assert.equal(stanceOf(39.9, ACFG), STANCE.WARY);
});
test('分档：中性 40~78（含 base 60 本身）', () => {
  assert.equal(stanceOf(40, ACFG), STANCE.NEUTRAL);
  assert.equal(stanceOf(60, ACFG), STANCE.NEUTRAL);
  assert.equal(stanceOf(78, ACFG), STANCE.NEUTRAL);
});
test('分档：暖 >78', () => {
  assert.equal(stanceOf(78.1, ACFG), STANCE.WARM);
  assert.equal(stanceOf(100, ACFG), STANCE.WARM);
});
test('兼容：没打过账（null/undefined/非法）→ unknown，绝不误判冷淡', () => {
  assert.equal(stanceOf(null, ACFG), STANCE.UNKNOWN);
  assert.equal(stanceOf(undefined, ACFG), STANCE.UNKNOWN);
  assert.equal(stanceOf('', ACFG), STANCE.UNKNOWN);
  assert.equal(stanceOf('abc', ACFG), STANCE.UNKNOWN);
});
test('缺省阈值：不传 acfg 时回落 20/40/60，行为一致', () => {
  assert.equal(stanceOf(15), STANCE.HOSTILE);
  assert.equal(stanceOf(60), STANCE.NEUTRAL);
  assert.equal(stanceOf(90), STANCE.WARM);
});

test('闸门：敌对/警惕关掉亲密度黏人语气', () => {
  assert.equal(allowsWarmth(STANCE.HOSTILE), false);
  assert.equal(allowsWarmth(STANCE.WARY), false);
});
test('闸门：中性/暖/未记账放行（深度仍由亲密度定）', () => {
  assert.equal(allowsWarmth(STANCE.NEUTRAL), true);
  assert.equal(allowsWarmth(STANCE.WARM), true);
  assert.equal(allowsWarmth(STANCE.UNKNOWN), true);
});

test('态度行：敌对注入记仇、警惕注入保留、中性空串、暖待见', () => {
  assert.match(buildRelationStanceLine({ affinityScore: 10, acfg: ACFG }), /记着账/);
  assert.match(buildRelationStanceLine({ affinityScore: 30, acfg: ACFG }), /有保留/);
  assert.equal(buildRelationStanceLine({ affinityScore: 60, acfg: ACFG }), '');
  assert.match(buildRelationStanceLine({ affinityScore: 90, acfg: ACFG }), /待见/);
});
test('owner：敌对角措辞软化但仍在（可以搭话但不热络）', () => {
  const ownerLine = buildRelationStanceLine({ affinityScore: 10, acfg: ACFG, owner: true });
  assert.match(ownerLine, /可以搭话/);
  assert.match(ownerLine, /别热络/);
  assert.doesNotMatch(ownerLine, /别主动找话题/);
});
test('开关关闭时一律不注入', () => {
  assert.equal(buildRelationStanceLine({ affinityScore: 10, acfg: ACFG, enabled: false }), '');
});
test('纯函数：不改写传入的 acfg', () => {
  const cfg = { ...ACFG };
  buildRelationStanceLine({ affinityScore: 10, acfg: cfg });
  stanceOf(90, cfg);
  assert.deepEqual(cfg, ACFG);
});
test('目录：五档齐全', () => {
  assert.equal(relationStanceCatalog().stances.length, 5);
});
