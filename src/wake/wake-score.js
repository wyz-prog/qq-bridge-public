/**
 * 「该不该开口」评分器（纯函数，零 IO，可离线测试）。
 *
 * ## 为什么不再掷骰子
 * 2026-11-20 社区对标后改的。原来的三处决策点都是一行 `Math.random() < 概率`：
 *   - `triggerProbability 0.1`  普通消息是否接话
 *   - `proactiveProbability 0.2` 观望期主动开话题
 *   - `idleRetryProbability 0.25` 冷场试探
 * 骰子的问题不是"随机"，而是**随机与内容无关**：体检结果出来那条和你发的一个"哈哈"
 * 被接的概率完全一样。社区里做同一件事的都是"先本地打分、够分才开口"：
 *   - ElliQ：开口前算 availability score（0-100），高分才允许说话，略低就只轻推不解说
 *   - CHI 2025《Proactive Conversational Agents with Inner Thoughts》：八项动机启发式打分，
 *     人类偏好 82% 胜传统的"预测下一个说话人"
 *   - 专利 CN122633028A：情绪权重 > 50 的"未完成记忆"按 权重×衰减×距上次提及 排序，
 *     且**连续 3 次主动开口没回应就把频率减半**
 * 这些信号全都是本地能算的，一次模型都不用调。所以这一层做纯函数：便宜、可解释、可回归。
 *
 * ## 四种模式（宁可先只看不动）
 * - `shadow`（默认）：照旧掷骰子，只把"如果按评分会怎样"写进日志。跑一天拿真实分布校准阈值，
 *   这是唯一能在**不改行为**的前提下拿到证据的办法。
 * - `gate`：骰子必须掷中 **且** 分数够，才开口。只会比现在更省，不会更贵。
 * - `replace`：分数说了算，不再掷骰子。只在"主动开话题 / 冷场试探"这类低频场景建议开启。
 * - `block`（2026-11-22 新增，当前采用）：**只否决、不放行**。旧骰子的结论照用，
 *   评分器只在"刷屏/吵架/深夜"这类此刻本来就不该说话的时刻把它按下去。
 *
 * 三种模式的取舍不是拍脑袋：普通消息场景用 gate，因为改动风险全在"接得太多"；
 * 主动开口场景用 replace，因为要让"待续话题"真正顶上来，就必须能把随机那一份让出来。
 * 但 1951 条真实影子推翻了这个判断——严格 gate 砍 90%，人味没了；block 才是对的那一档。
 */

/** 三种决策场景。名字要能直接进日志，别用缩写。 */
export const SCENES = Object.freeze({
  IDLE_MESSAGE: 'idleMessage',
  PROACTIVE: 'proactive',
  IDLE_RETRY: 'idleRetry'
});

/**
 * block 模式的否决项（2026-11-22）。
 *
 * 硬禁 = 无论分数多高都不许开口：刷屏、吵架、深夜。这三件事**不是"分数低"，
 * 是"此刻本来就不该有人说话"**——用分数线表达它们是错的，深夜扣 15 分永远压不过
 * 问句 +25 + 有内容 +10 + 话题命中 +25。
 * 软禁 = 刷屏时问句仍值得回（那通常是真在问事），但要 60 分以上才放行。
 */
export const HARD_BLOCK_DEFAULT = Object.freeze(['conflict', 'night']);
export const HARD_SOFT_DEFAULT = Object.freeze(['flood']);

/**
 * 各场景的默认配置。
 *
 * `threshold` 是"够不够格开口"的线；`base` 是没有任何信号时的底分。
 * 主动开话题的 base 特意压到 5：**没有理由就不该主动冒泡**，这一条是本次改动的核心态度。
 */
export const SCORE_DEFAULTS = Object.freeze({
  enabled: true,
  mode: 'shadow',
  jitter: 6,
  nightFrom: 0,
  nightTo: 7,
  // 2026-12-17：夜间穿透的地板。社区里做「主动打扰」的成熟做法（proactive-gate 的
  // quietHours({ priorityFloor })、Lumi 的 nudge 打分）都是**静默窗口 + 一条优先级地板**：
  // 窗口内默认不出声，只有达到地板的事才穿过去。这里同构：
  //   · 老大直接说话（isOwner）→ 一定是人，夜间照常回，不看地板；
  //   · 她自己主动冒泡（proactive / idleRetry）→ 夜间一律压住；
  //   · 其余被硬禁但又真到 95 分（几乎只有"主人问 + 有实质 + 接上待续话题"叠加）→ 放行。
  // 95 是刻意贴着上限的：宁可漏穿，也别在半夜刷存在感。要更宽松就调这个数。
  nightFloor: 95,
  scenes: {
    idleMessage: { base: 20, threshold: 55 },
    proactive: { base: 5, threshold: 50 },
    idleRetry: { base: 20, threshold: 45 }
  }
});

/** 问句：有它在，通常意味着对方期待一个回应。 */
const QUESTION_RE = /[?？]|吗|呢|怎么|为什么|为啥|哪[儿里个]|谁|多少|几点|是不是|有没有|能不能|要不要|行不行|好不好/;

/** 纯语气词/附和：接它没有信息增量，反而像刷存在感。 */
const FILLER_RE = /^(哈+|呵+|嘿+|嘻+|嗯+|哦+|噢+|好+|对+|行|是|在|收到|ok|666|草|笑死|确实|真的|绝了|牛|妙|离谱)+[。.!！~～…]*$/i;

/** 骂战/争吵气味：这时候插话两头不是人。 */
const CONFLICT_RE = /(傻[逼比]|滚|闭嘴|有病|神经|烦不烦|拉黑|别理他|吵|撕)/;

/** 深夜只压主动开口，不压"对方明确找我"。 */
function isNight(hour, cfg) {
  const from = Number(cfg?.nightFrom ?? 0);
  const to = Number(cfg?.nightTo ?? 7);
  const h = ((Number(hour) % 24) + 24) % 24;
  return from <= to ? h >= from && h < to : h >= from || h < to;
}

/** 本地小时：只依赖传进来的 now，测试可随意伪造。 */
function hourOf(now) {
  return new Date(Number(now) || Date.now()).getHours();
}

/**
 * 「待续话题」与当前这句话的相关度。
 *
 * 不做到位也够用：字面二元组重合 + 话题自身热度。真正的语义匹配交给模型，
 * 这里只要能把「体检结果」和「我明天体检」连起来就赢了。
 */
export function topicRelevance(topic, text) {
  const t = String(topic ?? '').trim();
  const s = String(text ?? '');
  if (!t || !s) return 0;
  let hit = 0;
  // 2~4 字的片段重合，避免整句子串匹配对不上口语改写
  const chars = t.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  for (let len = 4; len >= 2 && hit === 0; len--) {
    for (let i = 0; i + len <= chars.length; i++) {
      if (s.includes(chars.slice(i, i + len))) { hit = 1; break; }
    }
  }
  return hit;
}

/**
 * 单个待续话题的"现在该不该提"权重。
 *
 * 抄的是专利里那条优先级公式的思路：权重 × 衰减 × 距上次提及的时间。
 * 不同点在于**冷却**：刚提过的话题再提一遍会显得没话找话，所以 lastMentionedAt
 * 近 6 小时内的一律降到 0。
 */
export function topicUrgency(topic, now) {
  const nowMs = Number(now) || Date.now();
  const weight = Math.max(0, Math.min(100, Number(topic?.weight ?? 50)));
  const lastAt = Number(topic?.lastMentionedAt ?? 0) || 0;
  const createdAt = Number(topic?.createdAt ?? 0) || nowMs;
  const ageDays = Math.max(0, (nowMs - createdAt) / 86400000);
  // 半衰期 7 天：一周内还有劲，两周后基本只剩影子
  const decay = Math.pow(0.5, ageDays / 7);
  const sinceMentionH = lastAt ? (nowMs - lastAt) / 3600000 : 999;
  const cooldown = sinceMentionH < 6 ? 0 : 1;
  return weight * decay * cooldown;
}

/**
 * 主入口：给一个场景打 0-100 分，并说清楚每一项为什么加减。
 *
 * @param {object} p
 * @param {string} p.scene SCENES 之一
 * @param {number} p.now 当前毫秒（测试注入）
 * @param {string} [p.text] 当前消息正文（idleMessage 用）
 * @param {boolean} [p.isOwner] 是否主人/亲近的人
 * @param {number} [p.sameSenderRecent] 同一发送者最近 60 秒的条数（含这一条）
 * @param {number} [p.proactiveUnanswered] 连续"主动开口没人接"的次数
 * @param {number} [p.msSinceLastProactive] 距上次主动开口的毫秒
 * @param {Array} [p.pendingTopics] 待续话题列表
 * @param {number} [p.quietMs] 群安静了多久（proactive 用）
 * @param {object} [p.config] 覆盖 SCORE_DEFAULTS
 * @param {() => number} [p.random] 抖动用的随机源（测试注入）
 * @returns {{score:number, verdict:'pass'|'hold', reasons:Array<{k:string,delta:number,note?:string}>}}
 */
export function scoreWake({
  scene = SCENES.IDLE_MESSAGE,
  now = Date.now(),
  text = '',
  isOwner = false,
  sameSenderRecent = 1,
  proactiveUnanswered = 0,
  msSinceLastProactive = Infinity,
  pendingTopics = [],
  quietMs = 0,
  config = SCORE_DEFAULTS,
  random = Math.random
} = {}) {
  const cfg = { ...SCORE_DEFAULTS, ...(config ?? {}), scenes: { ...SCORE_DEFAULTS.scenes, ...(config?.scenes ?? {}) } };
  const sceneCfg = cfg.scenes[scene] ?? SCORE_DEFAULTS.scenes.idleMessage;
  const reasons = [];
  // 每一项都同时"记理由"和"真加分"——只记不算是这套东西最容易犯的错（第一版就漏了）
  let score = 0;
  const add = (k, delta, note) => {
    const d = Number(delta) || 0;
    if (!d) return;
    reasons.push({ k, delta: Math.round(d), note });
    score += d;
  };

  const s = String(text ?? '');
  const len = s.trim().length;
  const hour = hourOf(now);
  const night = isNight(hour, cfg);
  const unanswered = Math.min(3, Math.max(0, Math.floor(Number(proactiveUnanswered) || 0)));

  // 最热的一条待续话题：它决定"现在有没有非说不可的事"
  let bestTopic = null;
  let bestUrgency = 0;
  for (const t of Array.isArray(pendingTopics) ? pendingTopics : []) {
    if (!t || t.status === 'done' || t.status === 'dropped') continue;
    const u = topicUrgency(t, now);
    if (u > bestUrgency) { bestUrgency = u; bestTopic = t; }
  }

  add('base', Number(sceneCfg.base) || 0, '底分');

  if (scene === SCENES.IDLE_MESSAGE) {
    const question = QUESTION_RE.test(s);
    const filler = FILLER_RE.test(s.trim());
    const relevant = bestTopic ? topicRelevance(bestTopic.topic, s) : 0;

    if (question) add('question', 25, '是个问句');
    if (len >= 10) add('substance', 10, '有实质内容');
    if (filler) add('filler', -25, '纯附和/语气词');
    else if (len <= 3 && !question) add('tiny', -15, '太短，没有信息量');
    if (relevant) add('topicMatch', 25, `接上待续话题「${String(bestTopic.topic ?? '').slice(0, 12)}」`);
    if (isOwner) add('owner', 10, '是主人在说话');
    if (Number(sameSenderRecent) >= 3) add('flood', -20, '同一人连续刷屏');
    if (CONFLICT_RE.test(s)) add('conflict', -20, '像在吵架，插话两头不讨好');
    if (night) add('night', -15, '深夜');
  }

  if (scene === SCENES.PROACTIVE) {
    // 主动开话题的正经理由只有两类：有件事没问完，或者群里真的冷太久了
    if (bestUrgency >= 30) add('pendingTopic', 50, `有待续的事「${String(bestTopic?.topic ?? '').slice(0, 12)}」`);
    else if (bestUrgency >= 15) add('pendingTopicWeak', 25, '有点想接着聊的事');
    if (Number(quietMs) >= 2 * 3600 * 1000) add('quiet', 10, '群里安静很久了');
    if (!night) add('daytime', 10, '正常作息时段');
    if (night) add('night', -30, '深夜不该主动冒泡');
    if (Number(msSinceLastProactive) < 6 * 3600 * 1000) add('recentProactive', -25, '刚主动开过口，别连着来');
    if (unanswered) add('unanswered', -15 * unanswered, `连续 ${unanswered} 次主动开口没人接`);
  }

  if (scene === SCENES.IDLE_RETRY) {
    if (bestUrgency >= 30) add('pendingTopic', 25, '有没聊完的事可以顺着说');
    if (Number(msSinceLastProactive) < 30 * 60 * 1000) add('recentProbe', -20, '刚试探过');
    if (night) add('night', -20, '深夜');
    if (unanswered) add('unanswered', -15 * unanswered, `连续 ${unanswered} 次没人接`);
  }

  // 抖动：让"分数刚好卡在线上下"的时候有一点不确定性，免得触发时刻过于规律。
  // 幅度刻意小（默认 ±6），够用且不会把明确该说/不该说的情况推翻。
  const jitter = Number(cfg.jitter) || 0;
  if (jitter > 0) {
    const d = (Number(random()) * 2 - 1) * jitter;
    add('jitter', d);
  }

  score = Math.max(0, Math.min(100, score));
  return {
    score: Math.round(score),
    verdict: score >= Number(sceneCfg.threshold ?? 55) ? 'pass' : 'hold',
    reasons
  };
}

/**
 * 把评分与旧的掷骰子合成一个决定，并保留"如果照旧会怎样"以便对照。
 *
 * 返回值里 `legacyTrigger` 永远是"如果按老逻辑"的结果，日志据此算改动影响面；
 * `trigger` 是实际要执行的决定。
 */
export function decideWake({
  scene = SCENES.IDLE_MESSAGE,
  legacyProbability = 0,
  config = SCORE_DEFAULTS,
  random = Math.random,
  ...scoreInput
} = {}) {
  const cfg = { ...SCORE_DEFAULTS, ...(config ?? {}) };
  const mode = String(cfg.mode ?? 'shadow');
  const legacyTrigger = Number(random()) < Number(legacyProbability ?? 0);
  const scored = scoreWake({ scene, config: cfg, random, ...scoreInput });

  if (!cfg.enabled || mode === 'off') {
    return { trigger: legacyTrigger, legacyTrigger, scored, mode: 'off', reason: '评分器关闭' };
  }
  if (mode === 'shadow') {
    return { trigger: legacyTrigger, legacyTrigger, scored, mode, reason: '影子模式：不改行为' };
  }
  if (mode === 'gate') {
    return {
      trigger: legacyTrigger && scored.verdict === 'pass',
      legacyTrigger,
      scored,
      mode,
      reason: legacyTrigger && scored.verdict !== 'pass' ? '骰子中了但分数不够' : ''
    };
  }
  if (mode === 'replace') {
    return {
      trigger: scored.verdict === 'pass',
      legacyTrigger,
      scored,
      mode,
      reason: scored.verdict === 'pass' ? '分数够，开口' : '分数不够'
    };
  }

  // ── block（2026-11-22 新增，当前采用的模式）───────────────────────────────
  // 只做减法：**沿用旧的掷骰子结论**（骰子保留了"人不是每条都回"的自然感；
  // 若改成"分数说了算"的 replace，那 170 条里 53 条是刷屏/吵架/深夜，纯评分会把不该说的也说）。
  // 评分器在这档唯一的权力是「否决」，不是「放行」——这是唯一不会让她变哑的用法。
  //
  // 数据依据（1951 条真实影子，2026-11-22）：
  //   · 严格 gate（骰子 ∧ 分够）= 17 条 / 旧 173 条，砍掉 90%，等于让她闭嘴；
  //   · 硬禁名单若把"刷屏"也算进去 = 173 → 82 条，会把 190 条真问句一起压掉
  //     （55% 的消息都踩刷屏/深夜，那是消息很密的群，不是异常）；
  //   · 本模式 = 硬禁一律不许开口 + 刷屏时问句仍需 60 分，其余完全沿用旧结论。
  // 第 55% 那条口径搞错的教训见 AGENTS.md E.1：**先看分母是谁**。
  const hardKeys = Array.isArray(cfg.blockHard) ? cfg.blockHard : HARD_BLOCK_DEFAULT;
  const softKeys = Array.isArray(cfg.blockSoft) ? cfg.blockSoft : HARD_SOFT_DEFAULT;
  const softNeed = Number(cfg.blockSoftNeed ?? 60);
  const reasons = scored.reasons ?? [];
  // 夜间穿透（2026-12-17）：只有「回话」这一个场景允许在夜里开口。
  // 理由不是"照顾主人"，是**人不会因为半夜就不回朋友**——夜里被叫醒的代价，
  // 远小于"我半夜跟他说话她不吭声"造成的掉线感。
  // 主动冒泡（proactive / idleRetry）**不在例外面**：深夜该安静就安静，
  // 哪怕话题再热、哪怕说话的是主人。
  const ownerDirect = Boolean(scoreInput.isOwner) && scene === SCENES.IDLE_MESSAGE;
  const nightFloor = Number(cfg.nightFloor ?? 95);
  const nightByScore = scene === SCENES.IDLE_MESSAGE && Number(scored.score) >= nightFloor && nightFloor <= 100;
  const hard = reasons.filter((r) => {
    if (!hardKeys.includes(r.k)) return false;
    if (r.k === 'night' && (ownerDirect || nightByScore)) return false;
    return true;
  });
  const soft = reasons.filter((r) => softKeys.includes(r.k));
  const softBlocked = soft.length > 0 && Number(scored.score) < softNeed;
  return {
    trigger: legacyTrigger && hard.length === 0 && !softBlocked,
    legacyTrigger,
    scored,
    mode,
    blockedBy: [...hard, ...(softBlocked ? soft : [])].map((r) => r.k),
    reason: hard.length
      ? `骰子中了但${hard.map((r) => r.note || r.k).join('、')}，压住`
      : softBlocked
        ? `骰子中了但${soft.map((r) => r.note || r.k).join('、')}且分不够（${scored.score}<${softNeed}）`
        : ''
  };
}

/** 日志用的一行摘要：人看得懂，且能直接 grep 到场景与分数。 */
export function formatScoreLine(scene, result) {
  const top = (result?.scored?.reasons ?? [])
    .filter((r) => r.k !== 'base' && r.k !== 'jitter')
    .map((r) => `${r.k}${r.delta > 0 ? '+' : ''}${r.delta}`)
    .join(' ');
  return `[wake-score] ${scene} 分=${result?.scored?.score ?? '-'} 判定=${result?.scored?.verdict ?? '-'} 模式=${result?.mode} 旧=${result?.legacyTrigger ? '开口' : '不开口'} 新=${result?.trigger ? '开口' : '不开口'}${top ? ` (${top})` : ''}${result?.blockedBy?.length ? ` 压住=${result.blockedBy.join(',')}` : ''}${result?.reason ? ` ${result.reason}` : ''}`;
}
