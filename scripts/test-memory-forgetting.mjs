/**
 * 记忆逐渐遗忘机制的离线回归测试。
 *
 * 全部用构造数据 + 固定时间戳，不读真实状态、不联网 —— 艾宾浩斯曲线的数值必须断言到小数。
 * 重点是六个容易写错的地方：
 *   1. 半衰期的定义：过一个半衰期强度正好减半（不是线性打折）
 *   2. 强化不是满血复活：先按旧锚点算衰减值，再往上加，且封顶 1
 *   3. 旧数据兼容：没有 strength 字段按 1.0，锚点回退链 lastReinforcedAt → lastMentionAt → lastSeenAt → createdAt
 *   4. 三档呈现边界：crisp / fuzzy / gist 的阈值判定（含边界值归属）
 *   5. 清除线：跌破 purgeThreshold 才删，40 天保险丝无条件删
 *   6. disabled 时全部退化为旧行为（等同没有遗忘机制）
 */

import assert from 'node:assert';
import {
  FORGET_DEFAULTS,
  MEMORY_MAX_AGE_MS,
  IMPORTANCE_MAX,
  RECALL_CAP,
  resolveForgetConfig,
  memoryRefTime,
  effectiveHalfLife,
  memoryStrength,
  reinforceMemory,
  memoryStage,
  isImpressionDueForReinforcement,
  decayTopics,
  decayImpressions,
  topicSimilarity,
  topicLabel,
  shouldShowTopic,
  sameEvent,
  groupTopicIndexes,
  inferTopicExpiry
} from '../src/memory/memory-forgetting.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass += 1; }
  catch (error) { console.log(`  ❌ ${name}\n     ${error?.message ?? error}`); fail += 1; }
}

const NOW = 1761400000000; // 固定「现在」，保证数值可断言
const DAY = 86400000;
const HOUR = 3600000;
// 衰减/清理/档位一律用 resolveForgetConfig 的产物（含 *Ms 派生字段）；
// FORGET_DEFAULTS 只是默认值清单，没有派生字段，直接传它等于传了空半衰期。
const FC = resolveForgetConfig(undefined);

// ── 1. 配置解析 ────────────────────────────────────────────────────────────
console.log('\n【配置解析】');
check('缺省配置 = 默认值', () => {
  const fc = resolveForgetConfig(undefined);
  assert.strictEqual(fc.enabled, FORGET_DEFAULTS.enabled);
  assert.strictEqual(fc.topicHalfLifeHours, 6);
  assert.strictEqual(fc.impressionHalfLifeDays, 7);
  assert.strictEqual(fc.topicHalfLifeMs, 6 * HOUR);
  assert.strictEqual(fc.impressionHalfLifeMs, 7 * DAY);
});
check('配置覆盖生效、非法值回退默认', () => {
  const fc = resolveForgetConfig({ socialV2: { memory: { forgetting: { impressionHalfLifeDays: 3, fuzzyThreshold: 'abc', enabled: false } } } });
  assert.strictEqual(fc.impressionHalfLifeDays, 3);
  assert.strictEqual(fc.fuzzyThreshold, FORGET_DEFAULTS.fuzzyThreshold);
  assert.strictEqual(fc.enabled, false);
});
check('关闭时半衰期仍然可计算（调用方自己判断 enabled）', () => {
  const fc = resolveForgetConfig({ socialV2: { memory: { forgetting: { enabled: false } } } });
  assert.strictEqual(fc.enabled, false);
  assert.ok(fc.impressionHalfLifeMs > 0);
});

// ── 2. 衰减曲线 ────────────────────────────────────────────────────────────
console.log('\n【衰减曲线】');
check('过一个半衰期强度正好减半', () => {
  const item = { text: 'x', lastMentionAt: NOW - 6 * HOUR, strength: 1 };
  const s = memoryStrength(item, 6 * HOUR, NOW);
  assert.ok(Math.abs(s - 0.5) < 1e-9, `实际 ${s}`);
});
check('两个半衰期减到 1/4，指数不归零', () => {
  const item = { text: 'x', lastMentionAt: NOW - 12 * HOUR, strength: 1 };
  assert.ok(Math.abs(memoryStrength(item, 6 * HOUR, NOW) - 0.25) < 1e-9);
});
check('未来锚点（时钟偏移）不产生 >1 的强度', () => {
  const item = { text: 'x', lastMentionAt: NOW + HOUR, strength: 1 };
  assert.ok(memoryStrength(item, 6 * HOUR, NOW) <= 1);
});
check('锚点回退链：lastReinforcedAt 优先于 lastMentionAt', () => {
  const item = { text: 'x', lastReinforcedAt: NOW - HOUR, lastMentionAt: NOW - 5 * DAY, strength: 1 };
  assert.ok(memoryStrength(item, 7 * DAY, NOW) > 0.9);
});
check('旧数据无 strength 字段按 1.0 起算', () => {
  const item = { name: 'x', lastSeenAt: NOW }; // 刚被触碰，无 strength
  assert.strictEqual(memoryStrength(item, 7 * DAY, NOW), 1);
});
check('完全无锚点的旧数据不衰减（保持基础强度）', () => {
  const item = { name: 'x', traits: ['a'] };
  assert.strictEqual(memoryStrength(item, 7 * DAY, NOW), 1);
  const weak = { name: 'y', strength: 0.5 };
  assert.strictEqual(memoryStrength(weak, 7 * DAY, NOW), 0.5);
});

// ── 3. 回忆强化 ────────────────────────────────────────────────────────────
console.log('\n【回忆强化】');
check('强化 = 当前衰减值 + boost，不是重置为 1', () => {
  const item = { text: 'x', lastMentionAt: NOW - 7 * DAY, strength: 1 }; // 一周没想起，7 天半衰期下 ≈ 0.5
  reinforceMemory(item, 7 * DAY, 0.25, NOW);
  assert.ok(Math.abs(item.strength - 0.75) < 1e-9, `实际 ${item.strength}`);
  assert.strictEqual(item.lastReinforcedAt, NOW);
});
check('连想三次才接近牢固（0.2 → 0.45 → 0.7 → 0.95）', () => {
  const item = { text: 'x', strength: 0.2, lastReinforcedAt: NOW };
  reinforceMemory(item, 7 * DAY, 0.25, NOW); assert.ok(Math.abs(item.strength - 0.45) < 1e-9);
  reinforceMemory(item, 7 * DAY, 0.25, NOW); assert.ok(Math.abs(item.strength - 0.7) < 1e-9);
  reinforceMemory(item, 7 * DAY, 0.25, NOW); assert.ok(Math.abs(item.strength - 0.95) < 1e-9);
});
check('封顶 1，不溢出', () => {
  const item = { text: 'x', strength: 0.99, lastReinforcedAt: NOW };
  reinforceMemory(item, 7 * DAY, 0.25, NOW);
  assert.strictEqual(item.strength, 1);
});

// ── 4. 三档呈现 ────────────────────────────────────────────────────────────
console.log('\n【呈现档位】');
check('档位边界：≥fuzzy 为 crisp，[gist, fuzzy) 为 fuzzy，<gist 为 gist', () => {
  assert.strictEqual(memoryStage(0.35, FC), 'crisp');
  assert.strictEqual(memoryStage(0.3499, FC), 'fuzzy');
  assert.strictEqual(memoryStage(0.12, FC), 'fuzzy');
  assert.strictEqual(memoryStage(0.1199, FC), 'gist');
});

// ── 5. 清理（decay） ──────────────────────────────────────────────────────
console.log('\n【清理】');
check('跌破清除线的记忆被删，高于的保留', () => {
  const topics = [
    { text: '新鲜', lastMentionAt: NOW - HOUR, strength: 1 },
    { text: '陈旧', lastMentionAt: NOW - 72 * HOUR, strength: 1 } // 72h/τ8.66h → ≈0.0002 < 0.04
  ];
  assert.strictEqual(decayTopics(topics, FC, NOW), true);
  assert.strictEqual(topics.length, 1);
  assert.strictEqual(topics[0].text, '新鲜');
});
check('全部高于清除线时不动数组（changed=false）', () => {
  const topics = [{ text: '新鲜', lastMentionAt: NOW - HOUR, strength: 1 }];
  assert.strictEqual(decayTopics(topics, FC, NOW), false);
  assert.strictEqual(topics.length, 1);
});
check('40 天保险丝：无论强度多少都删', () => {
  const impressions = {
    '老熟人': { traits: ['a'], strength: 1, lastSeenAt: NOW - MEMORY_MAX_AGE_MS - DAY }
  };
  assert.strictEqual(decayImpressions(impressions, FC, NOW), true);
  assert.strictEqual(Object.keys(impressions).length, 0);
});
check('印象半衰期独立生效：7 天半衰期下 14 天前见面 ≈ 0.25 → fuzzy 保留、不删', () => {
  const impressions = { '两周没见': { traits: ['a'], strength: 1, lastSeenAt: NOW - 14 * DAY } };
  assert.strictEqual(decayImpressions(impressions, FC, NOW), false);
  assert.strictEqual(Object.keys(impressions).length, 1);
  assert.strictEqual(memoryStage(memoryStrength(impressions['两周没见'], FC.impressionHalfLifeMs, NOW), FC), 'fuzzy');
});

// ── 续命资格守卫（2026-11-24：治「注入→续命→满血」自我强化） ──────────────
check('续命守卫：一个半衰期内见过 → 允许续命', () => {
  const im = { lastSeenAt: NOW - 6 * DAY };
  assert.strictEqual(isImpressionDueForReinforcement(im, FC.impressionHalfLifeMs, NOW), true);
});
check('续命守卫：超过一个半衰期没见 → 拒绝续命（哪怕上次强化是刚才）', () => {
  const im = { lastSeenAt: NOW - 24 * DAY, lastReinforcedAt: NOW - 1000, strength: 1 };
  assert.strictEqual(isImpressionDueForReinforcement(im, FC.impressionHalfLifeMs, NOW), false);
});
check('续命守卫：恰好卡在半衰期边界 → 允许（含等号）', () => {
  const im = { lastSeenAt: NOW - 7 * DAY };
  assert.strictEqual(isImpressionDueForReinforcement(im, FC.impressionHalfLifeMs, NOW), true);
});
check('续命守卫：无 lastSeenAt 的老数据 → 不续命，自然淡', () => {
  assert.strictEqual(isImpressionDueForReinforcement({ lastReinforcedAt: NOW }, FC.impressionHalfLifeMs, NOW), false);
  assert.strictEqual(isImpressionDueForReinforcement({}, FC.impressionHalfLifeMs, NOW), false);
});
check('续命守卫：未来时间戳不误判为过期', () => {
  assert.strictEqual(isImpressionDueForReinforcement({ lastSeenAt: NOW + DAY }, FC.impressionHalfLifeMs, NOW), true);
});
check('端到端模拟：24 天没见的人即使每轮注入也不会被续命救回', () => {
  const im = { traits: ['a'], lastSeenAt: NOW - 24 * DAY, strength: 1, lastReinforcedAt: NOW - 30 * DAY };
  // 修复前：每轮注入 +0.25，30 轮后满血；修复后：守卫直接挡掉，强度按曲线自然衰减。
  for (let round = 0; round < 30; round += 1) {
    const now = NOW + round * HOUR;
    if (isImpressionDueForReinforcement(im, FC.impressionHalfLifeMs, now)) {
      reinforceMemory(im, FC.impressionHalfLifeMs, FC.reinforceOnWake, now);
    }
  }
  assert.strictEqual(im.strength, 1, 'strength 字段不被改写');
  assert.strictEqual(im.lastReinforcedAt, NOW - 30 * DAY, '锚点不被刷新');
  const live = memoryStrength(im, FC.impressionHalfLifeMs, NOW);
  assert.ok(live < 0.1, `真实强度应衰减到 0.1 以下，实际 ${live}`);
  assert.strictEqual(memoryStage(live, FC), 'gist');
});

// ── 重要性调节与间隔重复（2026-11-29）─────────────────────────────────────
console.log('\n【重要性调节】');
check('importance 缺省 = 1，半衰期与旧行为一致', () => {
  assert.strictEqual(effectiveHalfLife({}, 6 * HOUR), 6 * HOUR);
  assert.strictEqual(effectiveHalfLife({ importance: 1 }, 6 * HOUR), 6 * HOUR);
});
check('重要的事衰减更慢：importance 1.3 → 6 小时后仍 ≈ 0.59（普通 ≈ 0.5）', () => {
  const plain = memoryStrength({ strength: 1, lastMentionAt: NOW - 6 * HOUR }, 6 * HOUR, NOW);
  const key = memoryStrength({ strength: 1, importance: 1.3, lastMentionAt: NOW - 6 * HOUR }, 6 * HOUR, NOW);
  assert.ok(Math.abs(plain - 0.5) < 1e-9, `普通 ${plain}`);
  assert.ok(Math.abs(key - Math.pow(2, -1 / 1.3)) < 1e-9, `重要 ${key}`);
  assert.ok(key > plain);
});
check('importance 越界被钳到 [0.6, 1.8]', () => {
  assert.ok(Math.abs(effectiveHalfLife({ importance: 99 }, HOUR) - HOUR * IMPORTANCE_MAX) < 1e-9);
  assert.ok(Math.abs(effectiveHalfLife({ importance: 0.01 }, HOUR) - HOUR * 0.6) < 1e-9);
});

console.log('\n【间隔重复】');
check('每复习一次半衰期 ×(1+0.5×次数)：3 次后 6h→15h', () => {
  assert.ok(Math.abs(effectiveHalfLife({ importance: 1, recallCount: 3 }, 6 * HOUR) - 15 * HOUR) < 1e-9);
});
check('复习次数封顶，半衰期不会无限放大', () => {
  assert.ok(Math.abs(effectiveHalfLife({ recallCount: 999 }, 6 * HOUR) - 6 * HOUR * (1 + 0.5 * RECALL_CAP)) < 1e-9);
});
check('reinforceMemory 默认累计复习次数', () => {
  const item = { strength: 1, lastReinforcedAt: NOW };
  reinforceMemory(item, 6 * HOUR, 0.2, NOW);
  reinforceMemory(item, 6 * HOUR, 0.2, NOW);
  assert.strictEqual(item.recallCount, 2);
});
check('唤醒注入传 countRecall:false 不算复习（否则每轮注入把半衰期刷成 4 倍）', () => {
  const item = { strength: 1, lastReinforcedAt: NOW };
  reinforceMemory(item, 6 * HOUR, 0.25, NOW, { countRecall: false });
  assert.strictEqual(item.recallCount, undefined);
});
check('复习过的记忆比没复习的活得久：同样 12 小时后强度更高', () => {
  const fresh = { strength: 1, lastMentionAt: NOW - 12 * HOUR };
  const reviewed = { strength: 1, recallCount: 3, lastMentionAt: NOW - 12 * HOUR };
  assert.ok(memoryStrength(reviewed, 6 * HOUR, NOW) > memoryStrength(fresh, 6 * HOUR, NOW) * 2);
});

// ── 同一件事的合并判定 ────────────────────────────────────────────────────
console.log('\n【相似合并】');
check('同一句只改标点/虚词 → 相似度 1', () => {
  assert.strictEqual(topicSimilarity('明早八点开饭，衣衣数碗。', '明早八点开饭 衣衣数碗'), 1);
});
check('同一句小幅改写（加一句补充）→ 达到合并阈值', () => {
  const s = topicSimilarity(
    '明早八点开饭，衣衣掌勺数碗，一尾管米。',
    '明早八点开饭，衣衣掌勺数碗，一尾管米，林雨汐敲钟。'
  );
  assert.ok(s >= 0.55, `实际 ${s}`);
});
check('不同的事不误合并：分锅账 vs 敲钟分工', () => {
  const s = topicSimilarity(
    '11-20凌晨分锅账已定：八点见数，衣衣掌勺数碗、碗账记一尾头上',
    '新分工：泡连成片由小吉喊、掀完锅再扯嗓子喊顾沫曦'
  );
  assert.ok(s < 0.55, `实际 ${s}`);
});
check('只有高频词重合（"八点"）不算同一件事', () => {
  const s = topicSimilarity('八点开饭', '八点去上课记得带伞');
  assert.ok(s < 0.55, `实际 ${s}`);
});
check('空文本安全返回 0', () => {
  assert.strictEqual(topicSimilarity('', '八点'), 0);
  assert.strictEqual(topicSimilarity('  ', '   '), 0);
});

// ── 注入判据：按强度而不是按 24 小时（2026-11-29）────────────────────────
console.log('\n【注入判据】');
check('重要且复习过的话题：30 小时后还记得清 → 仍注入（旧的 24h 窗口会误杀）', () => {
  const t = { text: '明早八点开饭', importance: 1.8, recallCount: 6, strength: 1, lastMentionAt: NOW - 30 * HOUR };
  assert.ok(memoryStrength(t, 6 * HOUR, NOW) > FC.gistThreshold);
  assert.strictEqual(shouldShowTopic(t, FC, NOW), true);
});
check('普通话题 20 小时后已淡到轮廓线以下 → 不注入', () => {
  const t = { text: '闲聊', strength: 1, lastMentionAt: NOW - 20 * HOUR };
  assert.ok(memoryStrength(t, 6 * HOUR, NOW) < FC.gistThreshold);
  assert.strictEqual(shouldShowTopic(t, FC, NOW), false);
});
check('已被新版本取代的话题不注入', () => {
  const t = { text: '旧版', strength: 1, lastMentionAt: NOW, supersededAt: NOW };
  assert.strictEqual(shouldShowTopic(t, FC, NOW), false);
});
check('空话题不注入', () => {
  assert.strictEqual(shouldShowTopic(null, FC, NOW), false);
  assert.strictEqual(shouldShowTopic({ text: '' }, FC, NOW), false);
});

// ── 标签前缀（给「换套说法」留的出口）────────────────────────────────────
console.log('\n【标签前缀】');
check('「八点开饭：…」取标签为「八点开饭」，全角半角冒号都认', () => {
  assert.strictEqual(topicLabel('八点开饭：衣衣数碗'), '八点开饭');
  assert.strictEqual(topicLabel('八点开饭: 林雨汐敲钟'), '八点开饭');
});
check('同一标签 = 同一件事（正文完全不同也算）', () => {
  assert.strictEqual(
    topicLabel('八点开饭：衣衣掌勺数碗，一尾管米'),
    topicLabel('八点开饭：改由林雨汐敲钟，顾沫曦喊人')
  );
});
check('不同标签不合并：开饭 vs 上课', () => {
  assert.notStrictEqual(topicLabel('八点开饭：a'), topicLabel('八点上课：a'));
});
check('没有冒号的普通句子不产生标签（不参与该判据）', () => {
  assert.strictEqual(topicLabel('今天群里聊了八点开饭的事'), '');
  assert.strictEqual(topicLabel(''), '');
});

// ── 同一事件分组（真实数据：同一个「明早八点开锅」写了 6 个版本）──────────
console.log('\n【同一事件分组】');
const SIX_VERSIONS = [
  '与林雨汐约好 11-29 八点开锅学炒菜：糊的全算我账上',
  '明早八点开锅之约还热着：小肥鱼爱吃米要漂着去锅边',
  '11-28 晚养鱼群开讲会已散场，明早八点开锅局坐实',
  '明早八点开锅局分工落定：小肥鱼任验碗官',
  '11-28 夜散场前落定：明早八点开锅，敲门工具改成勺子',
  '明早开锅流程定稿：一尾开讲→讲完才开勺'
];
check('6 条措辞完全不同的开锅记录 → 归成 1 组', () => {
  const groups = groupTopicIndexes(SIX_VERSIONS);
  assert.strictEqual(groups.length, 1, `实际 ${JSON.stringify(groups)}`);
  assert.strictEqual(groups[0].length, 6);
});
check('不同事件不串组：做饭 / 开会 / 考试 各成一组', () => {
  const groups = groupTopicIndexes(['今天做饭', '明天开会', '后天考试']);
  assert.strictEqual(groups.length, 3);
});
check('单字误伤防护：修手机 vs 修路 不判同事件', () => {
  assert.strictEqual(sameEvent('手机摔了去修', '小区门口修路'), false);
});
check('事件词表外的一律不判定（保守）', () => {
  assert.strictEqual(sameEvent('今天天气不错', '天气转凉了'), false);
  assert.strictEqual(sameEvent('', '开锅'), false);
});
check('共享事件词但时间段不同也算同组（折叠不删数据，宁可多折叠）', () => {
  assert.strictEqual(sameEvent('八点开锅', '六点开锅'), true);
});
check('链式相关：A~B、B~C 会并成一组', () => {
  const groups = groupTopicIndexes(['约好八点开锅', '开锅分工定了', '分工后开勺']);
  assert.strictEqual(groups.length, 1);
});

// ── 约定到期（「明早八点」过了点就不许再当还没发生）──────────────────────
console.log('\n【约定到期】');
const at = (y, m, d, h, mi = 0) => new Date(y, m - 1, d, h, mi, 0, 0).getTime();
const NIGHT = at(2026, 11, 28, 23, 0);        // 11-28 23:00
check('明早八点开锅 → 次日 08:00 + 2 小时宽限', () => {
  assert.strictEqual(inferTopicExpiry('与林雨汐约好明早八点开锅学炒菜', NIGHT), at(2026, 11, 29, 8) + 2 * HOUR);
});
check('今晚八点开饭 → 当天 20:00 + 2 小时', () => {
  assert.strictEqual(inferTopicExpiry('今晚八点开饭', at(2026, 11, 28, 19)), at(2026, 11, 28, 20) + 2 * HOUR);
});
check('后天九点考试 → 后天 09:00 + 2 小时', () => {
  assert.strictEqual(inferTopicExpiry('后天九点考试', NIGHT), at(2026, 11, 30, 9) + 2 * HOUR);
});
check('下午三点看电影 → 当天 15:00 + 2 小时', () => {
  assert.strictEqual(inferTopicExpiry('下午三点看电影', at(2026, 11, 28, 10)), at(2026, 11, 28, 15) + 2 * HOUR);
});
check('只有日期没钟点 → 当天 23:59 + 2 小时', () => {
  assert.strictEqual(inferTopicExpiry('明天开会', NIGHT), at(2026, 11, 29, 23, 59) + 2 * HOUR);
});
check('钟点 + 动作但没日期 → 按当天算', () => {
  assert.strictEqual(inferTopicExpiry('八点开锅', at(2026, 11, 28, 6)), at(2026, 11, 28, 8) + 2 * HOUR);
});
check('没有动作词不判（闲聊里的数字不算约定）', () => {
  assert.strictEqual(inferTopicExpiry('明天八点天气不错', NIGHT), 0);
});
check('有动作词但没有时间信息不判', () => {
  assert.strictEqual(inferTopicExpiry('开锅了，香得很', NIGHT), 0);
  assert.strictEqual(inferTopicExpiry('', NIGHT), 0);
});
check('超过 24 小时的钟点不误判（不会推到一个不存在的时刻）', () => {
  assert.strictEqual(inferTopicExpiry('99点开锅', NIGHT), 0);
});

// ── 收尾 ──────────────────────────────────────────────────────────────────
console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
