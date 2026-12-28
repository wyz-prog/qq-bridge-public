// 亲密度上限 + 增长曲线回归（2026-11-17 上限 / 2026-11-19 正负双向+饱和曲线）。
// 按本区惯例从 src/bridge.js 按行切出线上同一份函数段，注入 stub 后跑，不手抄实现。
// 2026-11-19：新增 4 个曲线函数依赖，注入线上真实纯函数（非手抄桩）。
import { saturatingTalk, affinityToIntimacy, applyHighTierGate, resolveCurveConfig } from '../src/intimacy-curve-lib.js';
import { createIntimacyDetailOfV2 } from '../src/bridge-intimacy-detail-of-v2.js';

const OWNER_KEY = 'private:<qq-id>';
let affinityScore = null; // null = 从没打过交道，账本无分
const affinityStore = { scoreOf: () => affinityScore, displayOf: () => affinityScore };
const resolveAffinityConfig = () => ({ base: 60, wary: 40 });
const isOwnerPrivateKey = (key) => String(key) === OWNER_KEY;
const cfg = {};

const intimacyDetailOfV2 = createIntimacyDetailOfV2({
  affinityStore, resolveAffinityConfig, isOwnerPrivateKey, cfg,
  saturatingTalk, affinityToIntimacy, applyHighTierGate, resolveCurveConfig,
  relationshipFor: () => ({ score: affinityScore }),
});

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
}

function st({ peer = 0, self = 0, impression = false } = {}) {
  const now = Date.now();
  const list = [];
  for (let i = 0; i < peer; i++) list.push({ isSelf: false, sender: '对方', time: now - i * 1000 });
  for (let i = 0; i < self; i++) list.push({ isSelf: true, sender: '我', time: now - i * 1000 });
  return { recentMessages: list, memberImpressions: impression ? { 对方: {} } : {} };
}

console.log('== 亲密度上限（老大 100 / 其余 80，未变）==');
affinityScore = null;
check('老大私聊满互动=100', intimacyDetailOfV2(OWNER_KEY, st({ peer: 40, self: 40 })).score, 100);
check('老大私聊低互动饱和后=66', intimacyDetailOfV2(OWNER_KEY, st({ peer: 3, self: 3 })).score, 66);
affinityScore = 100;
check('其他私聊满配封顶=80', intimacyDetailOfV2('private:<qq-id>', st({ peer: 40, self: 40, impression: true })).score, 80);
affinityScore = null;
check('其他私聊仅发言(无账本)=50', intimacyDetailOfV2('private:<qq-id>', st({ peer: 40, self: 40 })).score, 50);
check('群聊发言满配=50（不放开到100）', intimacyDetailOfV2('group:<group-id>', st({ peer: 40, self: 40 })).score, 50);
check('群聊带印象=65（仍不是100）', intimacyDetailOfV2('group:<group-id>', st({ peer: 40, self: 40, impression: true })).score, 65);

console.log('== 聊天量饱和曲线（边际递减）==');
affinityScore = null;
const sat1 = intimacyDetailOfV2('private:<qq-id>', st({ peer: 4, self: 0 }));
const sat2 = intimacyDetailOfV2('private:<qq-id>', st({ peer: 40, self: 0 }));
check('4 条聊天≈9.8（旧线性=10）', sat1.parts.peerTalk, 9.8);
check('40 条聊天≈24.8（旧早满 25）', sat2.parts.peerTalk, 24.8);

console.log('== 好感正负双向（正面才加 / 负面真扣）==');
affinityScore = 50; // 中性带 40~60
let d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 10, self: 10 }));
check('好感50 中性带 affinity=0（旧是+20）', d.parts.affinity, 0);
check('好感50 总分=36', d.score, 36);
affinityScore = 100;
d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 10, self: 10 }));
check('好感100 正面 affinity=+32', d.parts.affinity, 32);
check('好感100 总分=68', d.score, 68);
affinityScore = 20; // 负面
d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 10, self: 10 }));
check('好感20 负面 affinity=-15（旧是+8）', d.parts.affinity, -15);
check('好感20 总分=21', d.score, 21);
affinityScore = 0; // 恨到底
d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 10, self: 10 }));
check('好感0 负面封底 affinity=-30', d.parts.affinity, -30);

console.log('== 高档 gate（好感达标才解锁）==');
affinityScore = 55; // 中性带未达标，聊很多
d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 40, self: 40, impression: true }));
check('好感55 聊爆带印象 → 压到47（进不了交心56）', d.score, 47);
affinityScore = 65; // 达标
d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 40, self: 40, impression: true }));
check('好感65 达标 → 放行69', d.score, 69);
affinityScore = null; // 没账本兼容
d = intimacyDetailOfV2('private:<qq-id>', st({ peer: 40, self: 40, impression: true }));
check('好感null 没账本 → 兼容放行65', d.score, 65);

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
