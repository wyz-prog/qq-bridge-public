// 情绪档位回归测试（2026-10-30）
// 覆盖：档位划分、20 档文案完整性、跨档检测、回滞、幂等、表达欲、昼夜节律。
import {
  tierOf, TIER_TABLE, DIM_LABELS, syncEmotionTiers, tierOneLine,
  buildTierPrompt, crossUrge
} from '../src/emotion/emotion-tiers.js';
import {
  resolveEmotionConfig, createEmotionRecord, circadianFatigueTarget,
  applyCircadianFatigue, CIRCADIAN_FATIGUE, wakeReluctance
} from '../src/emotion/emotion-lib.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

console.log('\n【1】20 分一档的边界');
{
  check('0 分 → 1 档', tierOf(0) === 1);
  check('19.9 分 → 1 档', tierOf(19.9) === 1);
  check('20 分 → 2 档', tierOf(20) === 2);
  check('39.9 分 → 2 档', tierOf(39.9) === 2);
  check('40 分 → 3 档', tierOf(40) === 3);
  check('59.9 分 → 3 档', tierOf(59.9) === 3);
  check('60 分 → 4 档', tierOf(60) === 4);
  check('79.9 分 → 4 档', tierOf(79.9) === 4);
  check('80 分 → 5 档', tierOf(80) === 5);
  check('100 分 → 5 档', tierOf(100) === 5);
  check('NaN 兜底为 1 档', tierOf('x') === 1);
  check('负数兜底为 1 档', tierOf(-5) === 1);
}

console.log('\n【2】四个主情绪 20 档文案完整性');
{
  const dims = Object.keys(TIER_TABLE);
  check('正好四个维度', dims.length === 4 && dims.join(',') === 'joy,anger,sadness,fatigue',
    dims.join(','));
  let missing = [];
  for (const dim of dims) {
    for (let t = 1; t <= 5; t++) {
      const spec = TIER_TABLE[dim][t];
      if (!spec || !spec.name || !spec.feel || !spec.act || typeof spec.want !== 'number') {
        missing.push(`${dim}.${t}`);
      }
    }
  }
  check('20 档字段齐全（name/feel/act/want）', missing.length === 0, missing.join(','));
  check('每个维度都有中文名', dims.every((d) => !!DIM_LABELS[d]));
  // 表达欲随档位走高：愤怒/伤心/困倦都是「越强烈越想说」。
  // joy 单独排除 —— 它是 U 型：极度低落时反而想要人陪，所以 1 档的 want 高于 2 档，
  // 这是刻意的，不是填错表。
  const strictDims = ['anger', 'sadness', 'fatigue'];
  let mono = [];
  for (const dim of strictDims) {
    for (let t = 2; t <= 5; t++) {
      if (TIER_TABLE[dim][t].want < TIER_TABLE[dim][t - 1].want) mono.push(`${dim}.${t}`);
    }
  }
  check('愤怒/伤心/困倦的表达欲随档位单调不减', mono.length === 0, mono.join(','));
  check('开心的最高档表达欲最高',
    TIER_TABLE.joy[5].want > TIER_TABLE.joy[4].want && TIER_TABLE.joy[5].want >= TIER_TABLE.joy[3].want);
  check('开心呈 U 型（极度低落也想要人陪）',
    TIER_TABLE.joy[1].want > TIER_TABLE.joy[2].want && TIER_TABLE.joy[5].want > TIER_TABLE.joy[3].want);
  check('平和档（anger 1）不该有表达欲', TIER_TABLE.anger[1].want === 0);
  check('困到顶（fatigue 5）表达欲高', TIER_TABLE.fatigue[5].want >= 0.7);
}

console.log('\n【3】跨档检测');
{
  const rec = { emotions: { joy: 45, anger: 8, sadness: 8, fatigue: 25 } };
  const first = syncEmotionTiers(rec, {});
  check('首次同步记录档位', first.tiers.joy === 3 && first.tiers.anger === 1);
  check('首次不算跨档（没有旧档可比）', first.crossed.length === 0);

  const again = syncEmotionTiers(rec, {});
  check('同一档重复同步不报跨档', again.crossed.length === 0);

  rec.emotions.anger = 70; // 8 → 70，跨 1→4
  const up = syncEmotionTiers(rec, {});
  check('升档被检出', up.crossed.length === 1 && up.crossed[0].dim === 'anger');
  check('方向标记为 up', up.crossed[0].dir === 'up');
  check('带上新档文案', up.crossed[0].spec.name === '生气');

  const after = syncEmotionTiers(rec, {});
  check('检出过一次后不再重复', after.crossed.length === 0);

  rec.emotions.anger = 15; // 70 → 15，跨 4→1
  const down = syncEmotionTiers(rec, {});
  check('降档被检出', down.crossed.length === 1 && down.crossed[0].dir === 'down');
  check('降档带上回落后档位', down.crossed[0].spec.name === '平和');
}

console.log('\n【4】界线回滞（防止小幅抖动反复触发）');
{
  // 从 1 档（joy 10）爬到 21.5：跨过 20 界线但只有 1.5 分，不该算换档
  const rec = { emotions: { joy: 10 } };
  syncEmotionTiers(rec, {});
  rec.emotions.joy = 21.5;
  const jitter = syncEmotionTiers(rec, {});
  check('越过界线仅 1.5 分时不换档', jitter.tiers.joy === 1, `tiers=${JSON.stringify(jitter.tiers)}`);
  check('换档列表为空', jitter.crossed.length === 0);

  // 再爬到 25：超出回滞 3 分，应承认换了档
  rec.emotions.joy = 25;
  const ok = syncEmotionTiers(rec, {});
  check('越过回滞后承认换档', ok.tiers.joy === 2 && ok.crossed.length === 1);

  // 回落到 19.2：距界线不足 3 分，仍留在 2 档
  rec.emotions.joy = 19.2;
  const back = syncEmotionTiers(rec, {});
  check('回落不足回滞时不降档', back.tiers.joy === 2);
}

console.log('\n【5】一行快照与跨档文案');
{
  const tiers = { joy: 4, anger: 3, sadness: 2, fatigue: 5 };
  const line = tierOneLine(tiers);
  check('快照含四个维度的档位名', line.includes('开心·开心') && line.includes('生气·不太高兴')
    && line.includes('伤心·有点低落') && line.includes('困倦·撑不住了'), line);
  check('空档位返回空串', tierOneLine({}) === '');

  const rec = { emotions: { joy: 45, anger: 8, sadness: 8, fatigue: 25 } };
  syncEmotionTiers(rec, {});
  check('未跨档时文案为空', buildTierPrompt([], rec.tiers) === '');

  rec.emotions.fatigue = 88;
  const crossed = syncEmotionTiers(rec, {}).crossed;
  const prompt = buildTierPrompt(crossed, rec.tiers);
  check('跨档文案含方向标注', prompt.includes('困倦：'), prompt.slice(0, 40));
  check('跨档文案含内在感受', prompt.includes('心里'));
  check('跨档文案含表现指引', prompt.includes('表现上'));
  check('高表达欲时给出「想说点什么」', prompt.includes('你现在有点想说点什么'), prompt.slice(-60));
  check('文案长度可控（<200 字）', prompt.length < 200, String(prompt.length));
}

console.log('\n【6】跨档表达欲判定');
{
  const rec = { emotions: { anger: 10 } };
  syncEmotionTiers(rec, {});
  rec.emotions.anger = 25; // → 2 档，want 0.1
  const weak = crossUrge(syncEmotionTiers(rec, {}).crossed);
  check('低表达欲档位不返回推动', weak === null);

  rec.emotions.anger = 85; // → 5 档，want 0.8
  const strong = crossUrge(syncEmotionTiers(rec, {}).crossed);
  check('高表达欲档位返回推动', strong !== null && strong.dim === 'anger');
  check('带上中文名与文案', strong.label === '生气' && !!strong.spec.act);
}

console.log('\n【7】昼夜节律（困倦的来源）');
{
  const cfg = resolveEmotionConfig({});
  check('作息表 24 小时齐全', CIRCADIAN_FATIGUE.length === 24);
  // 统一用本地时间构造，避免和 circadianFatigueTarget 内部的 getHours() 口径打架
  const noon = new Date(2026, 9, 30, 12, 0, 0).getTime();
  const midnight = new Date(2026, 9, 30, 3, 30, 0).getTime(); // 本地 3:30
  const evening = new Date(2026, 9, 30, 20, 0, 0).getTime();
  const morning = new Date(2026, 9, 30, 9, 0, 0).getTime();
  const earlyMorning = new Date(2026, 9, 30, 3, 30, 0).getTime();
  check('凌晨比中午困得多', circadianFatigueTarget(earlyMorning, cfg) > circadianFatigueTarget(noon, cfg) + 40,
    `${circadianFatigueTarget(earlyMorning, cfg)} vs ${circadianFatigueTarget(noon, cfg)}`);
  // 2026-10-30 口径变了：她按「熬夜鱼」排班（凌晨 2 点见顶），所以上午 9 点还困在
  // 90 上下、晚上 21 点才回血到 36 —— 与「普通人晚上比早上困」正好相反，是刻意的。
  check('熬夜鱼口径：上午比晚上更困（刚熬完夜）',
    circadianFatigueTarget(morning, cfg) > circadianFatigueTarget(evening, cfg),
    `${circadianFatigueTarget(morning, cfg)} vs ${circadianFatigueTarget(evening, cfg)}`);
  check('凌晨水位 >= 90', circadianFatigueTarget(midnight, cfg) >= 90, String(circadianFatigueTarget(midnight, cfg)));
  check('水位恒在 0~100', [0, 3, 6, 9, 12, 15, 18, 21, 23].every((h) => {
    const v = circadianFatigueTarget(new Date(2026, 9, 30, h, 0, 0).getTime(), cfg);
    return v >= 0 && v <= 100;
  }));
  // 分钟插值不能有整点跳变
  const beforeBoundary = new Date(2026, 9, 30, 22, 59, 0).getTime();
  const afterBoundary = new Date(2026, 9, 30, 23, 1, 0).getTime();
  check('跨整点平滑（差距 < 5）',
    Math.abs(circadianFatigueTarget(afterBoundary, cfg) - circadianFatigueTarget(beforeBoundary, cfg)) < 5);
}

console.log('\n【8】困倦漂移');
{
  const cfg = resolveEmotionConfig({});
  const t0 = new Date(2026, 9, 30, 20, 0, 0).getTime();
  const rec = createEmotionRecord(cfg, t0);
  const before = rec.emotions.fatigue;
  check('初始为基线值', before === cfg.baseline.fatigue);

  const t1 = t0 + 3 * 60 * 60 * 1000; // 三小时后 = 23 点
  const changed = applyCircadianFatigue(rec, cfg, t1);
  check('三小时后疲劳上升', changed && rec.emotions.fatigue > before,
    `${before} → ${rec.emotions.fatigue}`);

  // 幂等：同一时刻重复调用不再漂移
  const snapped = rec.emotions.fatigue;
  applyCircadianFatigue(rec, cfg, t1);
  applyCircadianFatigue(rec, cfg, t1);
  check('同一时刻重复调用幂等', Math.abs(rec.emotions.fatigue - snapped) < 0.001,
    `${snapped} → ${rec.emotions.fatigue}`);

  // 一分钟内不漂移（读快照读一万次也不会越读越困）
  const v = rec.emotions.fatigue;
  applyCircadianFatigue(rec, cfg, t1 + 30000);
  check('30 秒内不漂移', rec.emotions.fatigue === v);

  // 早上回落
  const t2 = new Date(2026, 9, 31, 9, 0, 0).getTime();
  applyCircadianFatigue(rec, cfg, t2);
  applyCircadianFatigue(rec, cfg, t2 + 60 * 60 * 1000);
  check('早上回落（低于夜里）', rec.emotions.fatigue < 70, String(rec.emotions.fatigue));

  // 关闭生物钟后不再漂移
  const off = resolveEmotionConfig({ socialV2: { emotion: { circadian: { enabled: false } } } });
  const rec2 = createEmotionRecord(off, t0);
  const v2 = rec2.emotions.fatigue;
  applyCircadianFatigue(rec2, off, t1);
  check('关闭后疲劳不变', rec2.emotions.fatigue === v2);
  check('关闭后目标返回 null', circadianFatigueTarget(t1, off) === null);
}

console.log('\n【9】困倦真的能动：整夜连跑到凌晨');
{
  const cfg = resolveEmotionConfig({});
  const rec = createEmotionRecord(cfg, new Date(2026, 9, 30, 22, 0, 0).getTime());
  const start = rec.emotions.fatigue;
  let t = new Date(2026, 9, 30, 22, 0, 0).getTime();
  const dawn = new Date(2026, 9, 31, 3, 30, 0).getTime(); // 凌晨 3:30，困意峰值附近
  while (t < dawn) { t += 30 * 60 * 1000; applyCircadianFatigue(rec, cfg, t); }
  check('熬到凌晨三点半 fatigue 明显上升', rec.emotions.fatigue > start + 40,
    `${start} → ${rec.emotions.fatigue.toFixed(1)}`);
  // 2026-11-16：wakeReluctance 内部会先按 now 做惰性衰减；不传 now 会被衰减到「当前真实时刻」，
  // 白天跑这个用例就永远测不到「凌晨很困」。按被测时刻显式传 now。
  const rel = wakeReluctance(rec, cfg, { isGroup: true, now: dawn });
  check('困意峰值时不愿被唤醒', rel.reluctant, JSON.stringify(rel));
  check('给出了困倦原因', rel.reason.includes('困'), rel.reason);

  // 睡一觉起来应当恢复：早上九个半小时后水位已回落
  const morning = new Date(2026, 9, 31, 9, 30, 0).getTime();
  applyCircadianFatigue(rec, cfg, morning);
  applyCircadianFatigue(rec, cfg, morning + 60 * 60 * 1000);
  const relMorning = wakeReluctance(rec, cfg, { isGroup: true, now: morning + 60 * 60 * 1000 });
  check('睡到早上恢复精神（不再勉强）', !relMorning.reluctant, JSON.stringify(relMorning));
  check('早上 fatigue 明显低于凌晨', rec.emotions.fatigue < 70, rec.emotions.fatigue.toFixed(1));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
