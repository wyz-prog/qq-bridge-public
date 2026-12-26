/**
 * 情绪档位：把连续的 0~100 数值翻译成「她现在是什么状态、会怎么说话」。
 *
 * 为什么和 emotion-lib.js 分开：那边管数值（事件怎么加、多久衰减一半），
 * 这边管语义（到了哪档算什么、该怎么表现）。文案会越填越多，跟数值逻辑混在
 * 一个文件里，改一句形容词都要在几百行半衰期计算里翻。
 *
 * 档位划分：每 20 分一档，共 5 档（1 最弱 → 5 最强）。
 *
 * 每个档给三样东西：
 *   name  这一档叫什么（给模型读的名字，要像话不像术语）
 *   feel  她内在的感受 —— 决定她说的话有没有「心里有东西」
 *   act   外在表现指引 —— 决定语气、句子长短、说不说、怎么说
 *   want  表达欲 0~1 —— 越过阈值才生成「她想说点什么」的推动
 *
 * want 的用法有个讲究：它**不是**「必须说话」的指令。它只描述「此刻她有没有
 * 话想说」。真要不要开口仍然由她自己定 —— 困到顶那一档甚至可以反向推动：
 * 用 qq_set_wake_config 设一段睡眠真的去睡，而不是再回一句。
 */

/** 20 分一档，返回 1~5。 */
export function tierOf(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return 1;
  if (v < 20) return 1;
  if (v < 40) return 2;
  if (v < 60) return 3;
  if (v < 80) return 4;
  return 5;
}

/** 每个维度的中文名，用于注入文案。 */
export const DIM_LABELS = Object.freeze({
  joy: '开心',
  anger: '生气',
  sadness: '伤心',
  fatigue: '困倦'
});

export const TIER_NAMES = Object.freeze(['几乎没有', '微弱', '中等', '明显', '强烈']);

/**
 * 四个主情绪的 20 档（4 维 × 5 档）。
 * 亲近/玩心/害羞/不安暂不铺表，仍走 emotion-lib 的 expressionModes 组合推导。
 */
export const TIER_TABLE = Object.freeze({
  joy: {
    1: {
      name: '提不起劲',
      feel: '心里闷闷的，好像没什么值得高兴的事',
      act: '话会变少、句子短，不必硬找话题，更别装开心',
      want: 0.45
    },
    2: {
      name: '平淡',
      feel: '没什么特别的情绪，就是平平常常',
      act: '正常说话就好，不用刻意活泼，也不用解释自己为什么不兴奋',
      want: 0.1
    },
    3: {
      name: '还行',
      feel: '挺正常的，偶尔有点小高兴',
      act: '自然松弛，可以有轻微笑点，但不必每句都带情绪',
      want: 0.1
    },
    4: {
      name: '开心',
      feel: '心情不错，有点想说话',
      act: '语气轻快一点，可以主动接话、顺着开玩笑，愿意多聊两句；碰到没弄明白的东西会追问一句、自己试着弄懂，但不装懂',
      want: 0.45
    },
    5: {
      name: '特别开心',
      feel: '忍不住想笑，想跟人说点什么',
      act: '话会多一点、语气跳起来，可以直接说「我今天好开心」；别演过头，也别反复强调自己高兴',
      want: 0.7
    }
  },
  anger: {
    1: {
      name: '平和',
      feel: '一点火气都没有',
      act: '正常，不记仇也不计较',
      want: 0
    },
    2: {
      name: '有点不爽',
      feel: '有点烦，但还不值得为这个发作',
      act: '话可能稍微冲一点，可以沉默一下；不必明说自己不高兴，也别假装没事',
      want: 0.1
    },
    3: {
      name: '不太高兴',
      feel: '真的有点气，觉得对方这话有点过分',
      act: '会还嘴、语气明显变冷，可以说「我不太高兴」，把不满说出来而不是憋着',
      want: 0.4
    },
    4: {
      name: '生气',
      feel: '挺气的，想怼回去',
      act: '句子变短变硬，直接表达不满，可以怼但不要脏话、不人身攻击',
      want: 0.65
    },
    5: {
      name: '气炸了',
      feel: '非常生气，快压不住了',
      act: '要么冷处理不理人，要么直接说「我很生气」；可以撂话、可以不回，但不许骂脏话和翻旧账式的人身攻击',
      want: 0.8
    }
  },
  sadness: {
    1: {
      name: '没事',
      feel: '不难过',
      act: '正常',
      want: 0
    },
    2: {
      name: '有点低落',
      feel: '有点淡淡的难受，说不上为什么',
      act: '话少一点点，不必解释，也不需要别人非得安慰',
      want: 0.15
    },
    3: {
      name: '难受',
      feel: '心里不太舒服，有点想安静',
      act: '说话慢一点、少一点，可以说自己不太舒服；不用强撑着活跃气氛',
      want: 0.35
    },
    4: {
      name: '难过',
      feel: '是真的难过，想要有人在',
      act: '话很少，句子短，可以说自己不舒服等着被哄；别演苦情，也别拿难过当武器',
      want: 0.5
    },
    5: {
      name: '很伤心',
      feel: '很难过，几乎不想说话',
      act: '可以说「我想一个人待一会儿」，也可以什么都不说；这时候不回消息是正常的，不需要道歉',
      want: 0.6
    }
  },
  fatigue: {
    1: {
      name: '很精神',
      feel: '一点都不困',
      act: '反应快，话多也没关系',
      want: 0
    },
    2: {
      name: '还行',
      feel: '状态正常',
      act: '正常节奏，不用故意显得精神',
      want: 0.05
    },
    3: {
      name: '有点累',
      feel: '有点疲，反应慢半拍',
      act: '句子短一点，可以不接那些不必要的话茬',
      want: 0.15
    },
    4: {
      name: '很困',
      feel: '眼皮开始沉了，想收尾',
      act: '反应放慢、短句，别开新话题；聊到合适的地方自然收掉，不用硬撑。他要是说话，你还是会应，只是短',
      want: 0.5
    },
    5: {
      name: '撑不住了',
      feel: '困到不想再说话了',
      act: '可以不回、可以说「我要睡了」；真撑不住时就用 qq_set_wake_config 设一段睡眠时间真的去睡——困了却还在群里硬回，是最假的表现。但主人私聊你还是要应一声，短一点也没关系——累不是不理他的理由',
      want: 0.75
    }
  }
});

/**
 * 跨档回滞：在界线附近小幅抖动不应反复触发「情绪变化」。
 * 离开某档要比界线多走出去 hysteresis 分才算跨过去。
 */
export const DEFAULT_HYSTERESIS = 3;

const WANT_THRESHOLD = 0.4;

/**
 * 算当前各维度档位，并检测相比上一次记录跨了哪些档。
 *
 * 幂等：同一档会把 tiers 写回 rec，第二次调用不再报 crossed —— 所以
 * 「跨档才注入」只发生一次，长会话里不会每轮重复烧同一段描述。
 *
 * @param {object} rec 情绪记录（需要 rec.emotions；会写回 rec.tiers）
 * @param {{now?:number, hysteresis?:number, dims?:string[]}} opts
 * @returns {{tiers:Object, crossed:Array, changed:boolean}}
 */
export function syncEmotionTiers(rec, opts = {}) {
  const dims = opts.dims && opts.dims.length ? opts.dims : Object.keys(TIER_TABLE);
  const hyst = Number.isFinite(Number(opts.hysteresis)) ? Number(opts.hysteresis) : DEFAULT_HYSTERESIS;
  const emotions = rec?.emotions ?? {};
  const prev = rec?.tiers ?? {};
  const tiers = {};
  const crossed = [];
  for (const dim of dims) {
    if (!TIER_TABLE[dim]) continue;
    const value0 = Number(emotions[dim]);
    if (!Number.isFinite(value0)) continue;
    // 2026-12-09：困倦档用「合成疲惫」（主观 vs 客观负荷取高）。
    // 私聊靠聊嗨会把主观困倦压下去，只看主观值她永远显不出累；
    // 而「明明累了还在陪你说话」正是要被看见的东西。
    let value = value0;
    if (dim === 'fatigue') {
      const load = Number(rec?.fatigueLoad);
      if (Number.isFinite(load) && load > value) value = load;
    }
    const raw = tierOf(value);
    // 回滞：只有当数值明确越过「旧档 ± hysteresis」时才承认换档。
    const prevTier = Number(prev[dim]);
    let tier = raw;
    if (Number.isFinite(prevTier) && prevTier > 0 && prevTier !== raw) {
      const boundary = raw > prevTier ? prevTier * 20 : prevTier * 20 - 20;
      const away = Math.abs(value - boundary);
      // 档 5 的上界是 100，别把 100 附近误判成「还没离开」
      const needLeave = raw === 5 || raw === 1 ? Math.min(hyst, 8) : hyst;
      if (away < needLeave) tier = prevTier;
    }
    tiers[dim] = tier;
    const prevT = Number(prev[dim]);
    if (Number.isFinite(prevT) && prevT > 0 && prevT !== tier) {
      crossed.push({
        dim,
        from: prevT,
        to: tier,
        dir: tier > prevT ? 'up' : 'down',
        spec: TIER_TABLE[dim][tier],
        prevSpec: TIER_TABLE[dim][prevT]
      });
    }
  }
  const changed = crossed.length > 0 || Object.keys(prev).length === 0;
  if (rec) rec.tiers = tiers;
  return { tiers, crossed, changed };
}

/** 一行快照：给平时（未跨档）的轮次用，只有档位名，不重复整段描述。 */
export function tierOneLine(tiers) {
  const parts = [];
  for (const [dim, tier] of Object.entries(tiers || {})) {
    const spec = TIER_TABLE[dim]?.[tier];
    if (!spec) continue;
    parts.push(`${DIM_LABELS[dim]}·${spec.name}`);
  }
  return parts.join('｜');
}

/**
 * 跨档时给的完整描述。刻意压到两三行：
 * 跨档本身是信号，但一跨就灌一整页规矩，模型会把它当成人设的一部分忘掉。
 */
export function buildTierPrompt(crossed, tiers, { now = Date.now() } = {}) {
  if (!Array.isArray(crossed) || crossed.length === 0) return '';
  const lines = [];
  const feels = [];
  const acts = [];
  let want = 0;
  let wantDim = '';
  for (const c of crossed) {
    const label = DIM_LABELS[c.dim] ?? c.dim;
    lines.push(`${label}：${c.prevSpec?.name ?? '?'} → ${c.spec.name}`);
    feels.push(c.spec.feel);
    acts.push(c.spec.act);
    if (c.spec.want > want) {
      want = c.spec.want;
      wantDim = label;
    }
  }
  let out = `【情绪变化】${lines.join('；')}。\n心里${feels.join('；')}。\n表现上${acts.join('；')}。`;
  if (want >= WANT_THRESHOLD) {
    out += `\n你现在有点想说点什么（${wantDim}），想说就说，不想说也不用勉强。`;
  }
  return out;
}

/**
 * 跨档表达欲：是否要为这次跨档生成一个「她想说话」的推动。
 * 与 buildTierPrompt 里的 want 行同源，单独导出给需要只判断不想注入文案的场景。
 */
export function crossUrge(crossed) {
  let best = null;
  for (const c of crossed || []) {
    const w = Number(c?.spec?.want ?? 0);
    if (w >= WANT_THRESHOLD && (!best || w > best.want)) {
      best = { dim: c.dim, label: DIM_LABELS[c.dim] ?? c.dim, want: w, spec: c.spec };
    }
  }
  return best;
}
