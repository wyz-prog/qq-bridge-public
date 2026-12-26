// 亲密度增长曲线单测（2026-11-19）：饱和递减 / 好感正负双向 / 高档 gate / 兼容与降级。
import assert from 'node:assert/strict';
import {
  saturatingTalk, affinityToIntimacy, applyHighTierGate,
  resolveCurveConfig, curveCatalog
} from '../src/intimacy-curve-lib.js';

const D = resolveCurveConfig({});
const TH = { base: 60, wary: 40 };
let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

console.log('== 1 聊天量饱和曲线（边际递减）==');
assert.equal(saturatingTalk(0), 0);
assert.ok(saturatingTalk(1) > 0, '聊 1 条就有分');
// 单调不减
let prev = -1;
for (let i = 1; i <= 60; i++) { const v = saturatingTalk(i); assert.ok(v >= prev, `${i}条应不减`); prev = v; }
// 边际递减：第 1 条的增量 > 第 20 条的增量
const gain1 = saturatingTalk(1) - saturatingTalk(0);
const gain20 = saturatingTalk(20) - saturatingTalk(19);
assert.ok(gain1 > gain20, `边际应递减：+1条=${gain1} vs +20条=${gain20}`);
assert.ok(saturatingTalk(10) < 20, '10 条不该满 25（旧线性会满，新曲线约 17.8）');
assert.ok(saturatingTalk(100) <= 25, '永不超上限');
ok('饱和/单调/边际递减/上限');

console.log('== 2 好感正负双向 ==');
assert.equal(affinityToIntimacy(100, TH, D), 32, '正面饱和加分');
assert.equal(affinityToIntimacy(70, TH, D), 8, '刚过 base 小加');
assert.equal(affinityToIntimacy(60, TH, D), 0, 'base 中性给 0');
assert.equal(affinityToIntimacy(50, TH, D), 0, '中性带给 0');
assert.equal(affinityToIntimacy(40, TH, D), 0, 'wary 线上给 0');
assert.equal(affinityToIntimacy(20, TH, D), -15, '负面线性扣分');
assert.equal(affinityToIntimacy(0, TH, D), -30, '恨到底封底 -30');
assert.equal(affinityToIntimacy(-60, TH, D), -30, '负值域也不破底');
assert.equal(affinityToIntimacy(null, TH, D), 0, '没打过账兼容给 0');
ok('正面才加/负面真扣/中性0/null兼容');

console.log('== 3 高档 gate（好感达标才解锁）==');
assert.equal(applyHighTierGate(90, 20, {}, D), 47, '低好感+聊爆→压到47');
assert.equal(applyHighTierGate(47, 20, {}, D), 47, '已在线下不被抬升');
assert.equal(applyHighTierGate(90, 60, {}, D), 90, 'base 达标放行');
assert.equal(applyHighTierGate(90, 65, {}, D), 90, '正面放行');
assert.equal(applyHighTierGate(90, null, {}, D), 90, '没账本兼容放行');
assert.equal(applyHighTierGate(90, 20, { owner: true }, D), 90, '老大家人豁免');
ok('压档/达标放行/null兼容/家人豁免');

console.log('== 4 异常降级（传 null/undefined 不击穿）==');
assert.equal(saturatingTalk(null), 0);
assert.equal(saturatingTalk(undefined), 0);
assert.equal(affinityToIntimacy(null), 0);
assert.equal(affinityToIntimacy('abc'), 0);
assert.equal(applyHighTierGate(null, null), 0);
assert.equal(applyHighTierGate(50, undefined), 50);
assert.equal(resolveCurveConfig(null).talkK, 8, '配置 null 走默认');
ok('全部异常返回安全值，无抛错');

console.log('== 5 纯函数无副作用 + 配置钳制 ==');
const cfg = resolveCurveConfig({ socialV2: { intimacyCurve: { talkK: 999, affinityMin: -999, gateFloor: 500 } } });
assert.ok(cfg.talkK <= 100, 'talkK 越界钳制');
assert.ok(cfg.affinityMin >= -100, 'affinityMin 越界钳制');
assert.ok(cfg.gateFloor <= 100, 'gateFloor 越界钳制');
const arg = { base: 60, wary: 40 };
const before = JSON.stringify(arg);
affinityToIntimacy(50, arg, D);
assert.equal(JSON.stringify(arg), before, '入参对象不被修改');
assert.deepEqual(Object.keys(curveCatalog().defaults).sort().length, 8, '目录含 8 个默认参数');
ok('无副作用/配置钳制');

console.log(`\n曲线单测：${n} 组全部通过`);
