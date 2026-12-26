/**
 * 记忆的逐渐遗忘 —— 艾宾浩斯式衰减 + 回忆强化（拟人遗忘曲线）。
 *
 * 纯函数模块：只做计算，不碰文件、不碰网络，方便离线测试（scripts/test-memory-forgetting.mjs）。
 *
 * 拟人规则（2026-10-25 老大要求「像人一样逐渐遗忘」）：
 *   1. 每条记忆有一个强度（0~1），随时间指数衰减；半衰期按类别不同 ——
 *      聊天里的话题忘得快（小时级），对人的印象淡得慢（天级）；
 *   2. 「被想起」会回升强度，但**不是重置为 1** —— 淡忘的记忆要被反复想起才能重新牢固；
 *   3. 呈现分三档：清晰 / 印象模糊 / 只剩轮廓 —— 先忘细节，后忘轮廓；
 *   4. 强度跌破清除线才真正删除 —— 是「慢慢想不起来」，不是「突然失忆」。
 *
 * 兼容性：旧状态里的记忆没有 strength 字段，按 1.0 处理；锚点时间按
 * lastReinforcedAt → lastMentionAt → lastSeenAt → createdAt 顺序回退，
 * 因此老数据无需迁移脚本，第一次衰减自然从它们最后一次被触碰时算起。
 */

export const FORGET_DEFAULTS = Object.freeze({
  enabled: true,
  topicHalfLifeHours: 6,      // 话题半衰期：聊天里的事忘得快
  impressionHalfLifeDays: 7,  // 印象半衰期：对人的印象淡得慢
  fuzzyThreshold: 0.35,       // 低于 → 「印象模糊」
  gistThreshold: 0.12,        // 低于 → 只剩轮廓（隐藏细节，只留名字/残句）
  purgeThreshold: 0.04,       // 低于 → 彻底删除
  reinforceOnWake: 0.25,      // 唤醒注入提示词 = 「路过想起来」
  reinforceOnQuery: 0.4,      // 主动查询 = 「认真回想」，回升更多
  reinforceOnAppend: 0.5,     // 主动补写 = 「郑重记下」，回升最多
  mergeEnabled: true,         // 同一件事的新版本合并成一条（旧文本进 revisions，不真删）
  mergeThreshold: 0.55        // 相似度达到这个值才算「同一件事」
});

/**
 * 记忆重要性：1 = 普通，越大越难忘。
 *
 * 为什么要它（2026-11-29）：原来所有话题一律 6 小时半衰期，
 * 「明早八点」这种要兑现的约定和群友的闲话忘得一样快 —— 不符合人的记忆。
 * 重要的事半衰期乘 importance，该记的记得牢，闲话照常淡。
 */
export const IMPORTANCE_MIN = 0.6;
export const IMPORTANCE_MAX = 1.8;

/**
 * 间隔重复：每被「认真想起」一次，下次忘得更慢（半衰期 ×(1 + 0.5×次数)）。
 *
 * 这是艾宾浩斯复习曲线的核心 —— 不是每次想起都重置为满血，
 * 而是让「记牢的东西越来越难忘」。封顶 6 次（最多 4 倍），防止反复注入把记忆变成永远不淡的僵尸。
 */
export const RECALL_GROWTH = 0.5;
export const RECALL_CAP = 6;

/** 兜底保险丝：无论强度多少，超过这么久没被触碰的记忆直接清掉（防状态文件僵尸）。 */
export const MEMORY_MAX_AGE_MS = 40 * 24 * 60 * 60 * 1000;

const LN2 = Math.LN2;

/**
 * 从 bridge 配置解析遗忘参数，缺失/非法字段回退默认值。
 * @param {object|undefined} cfg 完整 bridge 配置
 */
export function resolveForgetConfig(cfg) {
  const raw = cfg?.socialV2?.memory?.forgetting ?? {};
  const out = { ...FORGET_DEFAULTS };
  for (const key of ['topicHalfLifeHours', 'impressionHalfLifeDays', 'fuzzyThreshold', 'gistThreshold', 'purgeThreshold', 'reinforceOnWake', 'reinforceOnQuery', 'reinforceOnAppend']) {
    const v = Number(raw[key]);
    if (raw[key] !== undefined && Number.isFinite(v) && v >= 0) out[key] = v;
  }
  if (raw.enabled === false) out.enabled = false;
  if (raw.merge === false) out.mergeEnabled = false;
  const mt = Number(raw.mergeThreshold);
  if (Number.isFinite(mt) && mt > 0 && mt <= 1) out.mergeThreshold = mt;
  out.topicHalfLifeMs = Math.max(1, out.topicHalfLifeHours) * 3600000;
  out.impressionHalfLifeMs = Math.max(1, out.impressionHalfLifeDays) * 86400000;
  return out;
}

/** 记忆锚点时间：最后一次被强化/提起/见面/创建。 */
export function memoryRefTime(item) {
  return Number(item?.lastReinforcedAt ?? item?.lastMentionAt ?? item?.lastSeenAt ?? item?.createdAt ?? 0) || 0;
}

/**
 * 有效半衰期 = 基础半衰期 × 重要性 × 间隔重复加成。
 * 缺字段的老数据：importance 按 1、recallCount 按 0，结果与旧行为完全一致。
 */
export function effectiveHalfLife(item, baseHalfLifeMs) {
  if (!(baseHalfLifeMs > 0)) return baseHalfLifeMs;
  const rawImp = Number(item?.importance);
  const imp = Number.isFinite(rawImp) ? Math.min(IMPORTANCE_MAX, Math.max(IMPORTANCE_MIN, rawImp)) : 1;
  const rawRecall = Number(item?.recallCount);
  const recall = Number.isFinite(rawRecall) ? Math.min(RECALL_CAP, Math.max(0, rawRecall)) : 0;
  return baseHalfLifeMs * imp * (1 + RECALL_GROWTH * recall);
}

/**
 * 当前记忆强度：基础强度 × exp(-Δt/τ)，τ = 有效半衰期 / ln2。
 * 半衰期的含义直白：过一个半衰期，强度正好减半。
 */
export function memoryStrength(item, halfLifeMs, now = Date.now()) {
  if (!item || !(halfLifeMs > 0)) return 1;
  const base = Number.isFinite(item.strength) ? Math.max(0, Math.min(1, item.strength)) : 1;
  const ref = memoryRefTime(item);
  if (!ref) return base;
  const hl = effectiveHalfLife(item, halfLifeMs);
  const elapsed = Math.max(0, now - ref);
  return base * Math.exp(-elapsed / (hl / LN2));
}

/**
 * 印象是否配得上「路过想起」的续命（2026-11-24）。
 *
 * 为什么不能只看 strength：唤醒注入会把 top10 印象每条 +0.25，即使这个人
 * 一个月没见；被续命又刷新 lastReinforcedAt，于是「注入→续命→满血→再注入」
 * 自我强化，遗忘曲线对常驻印象完全失效（实测 blue 24 天没见仍 0.9999）。
 *
 * 判据只看 lastSeenAt —— 真实见过面的时间，不会被注入续命污染：
 *   - 一个半衰期内见过 = 常来的人，路过时可以「想起他」而续命；
 *   - 超过一个半衰期没见 = 开始淡的人，不该靠被注入而复活；
 *   - 没有 lastSeenAt 的老数据 = 无法证明近期见过，不续命，让它自然淡。
 *
 * 注意话题那边已有同类守卫（MEMORY_TOPIC_FRESH_MS=24h 基于 lastMentionAt），
 * 这里是印象的对应版本，窗口取印象自身的半衰期（默认 7 天）。
 */
export function isImpressionDueForReinforcement(im, impressionHalfLifeMs, now = Date.now()) {
  const seen = Number(im?.lastSeenAt) || 0;
  if (!seen || !(impressionHalfLifeMs > 0)) return false;
  return Math.max(0, now - seen) <= impressionHalfLifeMs;
}

/**
 * 「被想起」：强度回升 boost 后**重新计时**，并累计「认真想起」的次数（间隔重复）。
 * 关键：先按旧锚点算出当前衰减值，再往上加 —— 这样一条已衰减到 0.2 的记忆
 * 被想起一次只回到 0.45，不会一觉醒来满血复活（那就不叫遗忘了）。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.countRecall=true] 是否算一次「认真想起」。唤醒注入是「路过看到」，
 *   传 false —— 否则每轮唤醒都 +1，半衰期被刷成 4 倍，等于绕开遗忘。
 * @returns {boolean} 是否真的写入了变化
 */
export function reinforceMemory(item, halfLifeMs, boost, now = Date.now(), opts = {}) {
  if (!item || !(boost > 0) || !(halfLifeMs > 0)) return false;
  item.strength = Math.min(1, memoryStrength(item, halfLifeMs, now) + boost);
  item.lastReinforcedAt = now;
  if (opts.countRecall !== false) {
    item.recallCount = Math.min(RECALL_CAP, (Number(item.recallCount) || 0) + 1);
  }
  return true;
}

/**
 * 呈现档位：
 *   crisp —— 清晰，正常展示；
 *   fuzzy —— 印象模糊，展示内容并标注「（印象模糊了）」；
 *   gist  —— 只剩轮廓，隐藏细节（traits/后半句），只留「还认得这个人/有这事」。
 */
export function memoryStage(strength, fcfg) {
  if (strength >= fcfg.fuzzyThreshold) return 'crisp';
  if (strength >= fcfg.gistThreshold) return 'fuzzy';
  return 'gist';
}

/**
 * 原地清理话题数组：删掉强度跌破清除线 / 触碰 40 天保险丝的条目。
 * @returns {boolean} 数组是否被修改（调用方据此决定要不要落盘）
 */
export function decayTopics(topics, fcfg, now = Date.now()) {
  if (!Array.isArray(topics) || topics.length === 0) return false;
  const kept = topics.filter((t) => {
    if (!t || !t.text) return false;
    const ref = memoryRefTime(t) || now;
    if (now - ref > MEMORY_MAX_AGE_MS) return false;
    return memoryStrength(t, fcfg.topicHalfLifeMs, now) >= fcfg.purgeThreshold;
  });
  if (kept.length === topics.length) return false;
  topics.length = 0;
  topics.push(...kept);
  return true;
}

/**
 * 原地清理群友印象对象：同上。
 * @returns {boolean} 对象是否被修改
 */
export function decayImpressions(impressions, fcfg, now = Date.now()) {
  if (!impressions || typeof impressions !== 'object') return false;
  let changed = false;
  for (const name of Object.keys(impressions)) {
    const im = impressions[name];
    if (!im) { delete impressions[name]; changed = true; continue; }
    const ref = memoryRefTime(im) || now;
    if (now - ref > MEMORY_MAX_AGE_MS || memoryStrength(im, fcfg.impressionHalfLifeMs, now) < fcfg.purgeThreshold) {
      delete impressions[name];
      changed = true;
    }
  }
  return changed;
}

const TOPIC_NOISE_RE = /[\s，。、！？!?,.;；:：'"「」『』（）()\-—…·~～*#]/g;
const TOPIC_STOP_RE = /[的了着吗呢吧啊呀哦哈嗯呐]/g;

/**
 * 这条话题现在该不该注入提示词。
 *
 * 2026-11-29：原来是「24 小时内提过才注入」的硬窗口。加了重要性之后这条就不对了 ——
 * 一条 importance 1.8、复习过 6 次的话题半衰期可达 43 小时，24 小时后强度还有 0.68
 * （清清楚楚），却被时间窗口一刀挡掉。改成按**当前强度**判断：还记得清就注入，
 * 淡到只剩轮廓就按 gist 档给残句，再淡就被 decayTopics 清掉。
 * 原来的「6 天前的话题永远注入」不是窗口解决的，是「24 小时内才续命」的守卫解决的，
 * 所以去掉这个窗口不会让它复发。
 */
export function shouldShowTopic(topic, fcfg, now = Date.now()) {
  if (!topic || !topic.text) return false;
  if (Number(topic.supersededAt) > 0) return false;
  return memoryStrength(topic, fcfg.topicHalfLifeMs, now) >= fcfg.gistThreshold;
}

/**
 * 话题的「标签前缀」：同一件事如果沿用同一个开头标签（如「八点开饭：」），
 * 系统就能零误判地认出来 —— 这是给「换套说法」留的低成本出口。
 *
 * 只认「短标签 + 冒号」这种明确格式，普通句子的前几个字不算：
 * 「11-20 中午最终分工：…」的标签是「11-20 中午最终分工」，
 * 不含冒号的句子返回空串，等于不参与这个判据（宁可漏合并，不可错合并）。
 */
export function topicLabel(text) {
  const m = String(text || '').trim().match(/^([^：:，,。！？!?\n]{2,14})[：:]/);
  if (!m) return '';
  const label = m[1].replace(TOPIC_NOISE_RE, '').replace(TOPIC_STOP_RE, '');
  return label.length >= 2 ? label : '';
}

// ── 同一件事的合并（2026-11-29）────────────────────────────────────────────
// 症状：群里「八点开饭」的分工一天改三次，activeTopics 里就并存三四条平等话题，
// 注入时模型看到互相矛盾的版本，分不清哪条是现在有效的。
// 社区做法（Mem0 的 UPDATE / FadeMem 的 fusion）是更新旧的而不是追加新的。
//
// 这里做**零模型调用**的规则版：归一化后比字符串相似度，够像就认为是同一件事的
// 新说法，把旧文本塞进 revisions 留档、正文换成新版。好处是不烧额度、不会误删；
// 代价是只能识别「说得很像」的重述，换套说法的同一件事仍然识别不了 —— 那需要模型，
// 不在这里做。宁可漏合并，不可错合并（错合并会丢信息）。

function normTopic(text) {
  return String(text || '').toLowerCase().replace(TOPIC_NOISE_RE, '').replace(TOPIC_STOP_RE, '');
}

function bigramSet(s) {
  const set = new Set();
  if (!s) return set;
  if (s.length === 1) { set.add(s); return set; }
  for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
  return set;
}

/** 最长公共子串长度（滚动数组 DP，文本都很短，够用）。 */
function lcsLen(a, b) {
  if (!a || !b) return 0;
  let prev = new Uint16Array(b.length + 1);
  let cur = new Uint16Array(b.length + 1);
  let best = 0;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      } else {
        cur[j] = 0;
      }
    }
    const tmp = prev; prev = cur; cur = tmp;
    cur.fill(0);
  }
  return best;
}

/**
 * 两条话题的相似度（0~1），取「字面 bigram Dice」与「最长公共子串占比」中的大者。
 * 公共片段短于 6 字不算数：「八点开饭」这种高频词几乎每条都有，拿它当证据会误合并。
 */
export function topicSimilarity(a, b) {
  const na = normTopic(a);
  const nb = normTopic(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const A = bigramSet(na);
  const B = bigramSet(nb);
  let inter = 0;
  for (const g of A) if (B.has(g)) inter += 1;
  const dice = (2 * inter) / Math.max(1, A.size + B.size);
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  const lcs = lcsLen(shorter, longer);
  const lcsScore = lcs >= 6 ? lcs / shorter.length : 0;
  return Math.max(dice, lcsScore);
}

// ── 同一事件的识别（2026-11-29 第二轮）────────────────────────────────────
// 上一轮只能合并「说得很像」或「标签一致」的。真实数据打脸：群里同一个
// 「明早八点开锅」一天内写了 6 个版本，每条措辞都不同，规则合并全漏、标签也没人写。
//
// 这轮换判据：不看字面像不像，看**是不是在说同一类事**（共享一个事件词）。
// 命中就归组，注入时组内只展开最早 + 最新，中间折叠成一行计数。
// 一条不删 —— 全文还在 state 里，qq_memory_query 查得到，只是不再一起塞进提示词。
// 词表是白名单：不在表里的文本一律不参与判定，宁可漏判，不可把两件事并成一堆。
const EVENT_WORDS = [
  '开锅', '开饭', '开勺', '开盖', '开讲', '开吃', '做饭', '炒菜', '洗碗', '端碗', '冒尖',
  '约好', '约定', '约会', '集合', '碰头', '见面', '聚会', '聚餐', '散场',
  '分工', '定稿', '落定', '敲钟', '喊人', '排班', '交代', '对账', '记账',
  '考试', '面试', '上课', '开会', '答辩', '交作业', '写论文', '汇报', '复习',
  '看电影', '唱歌', '游戏', '生日', '礼物', '借钱', '还钱', '转账',
  '看病', '挂号', '搬家', '出发', '赶车', '坐车', '打卡', '签到'
];

/** 文本命中的事件词集合（白名单之外一律不算）。 */
export function eventWordsOf(text) {
  const s = String(text || '');
  const hit = new Set();
  for (const w of EVENT_WORDS) if (s.includes(w)) hit.add(w);
  return hit;
}

/** 两条话题是不是在说同一类事：只要共享一个事件词就算。 */
export function sameEvent(a, b) {
  const ta = typeof a === 'string' ? a : a?.text;
  const tb = typeof b === 'string' ? b : b?.text;
  const A = eventWordsOf(ta);
  if (!A.size) return false;
  const B = eventWordsOf(tb);
  if (!B.size) return false;
  for (const w of A) if (B.has(w)) return true;
  return false;
}

// ── 约定类话题的到期时刻（2026-11-29）────────────────────────────────────
// 症状：昨晚约的「明早八点开锅」，第二天下午还挂在「进行中的话题」里，
// 她当成还没发生，反复提醒甚至重排流程。社区（Zep 的双时态、MemX 的低置信拒答）
// 都在解决同一件事：事实有有效期，过期要能失效，而不是永远「进行中」。
// 做法只做标记、不删：写入时从话里推一个到期时刻，注入时过了点就说「这件事已经过去了」。
const EXPIRY_ACTION_RE = /(开锅|开饭|开吃|开勺|开讲|开盖|做饭|炒菜|约好|约定|约会|集合|碰头|见面|聚会|聚餐|散场|开会|上课|考试|面试|答辩|出发|赶车|坐车|打卡|签到|看电影|唱歌|生日|借钱|还钱|转账|看病|挂号|搬家|交作业|写论文|汇报|复习)/;
const CLOCK_HM_RE = /(\d{1,2}|[一二三四五六七八九十两]{1,3})\s*(?<!小)(?:点|时|[:：])\s*(\d{1,2}|[一二三四五六七八九十]{1,3})?\s*分?/;
const CN_DIGIT = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 「八」「十一」「二十三」「8」→ 数字；认不出返回 NaN。 */
function cnNum(raw) {
  const s = String(raw || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (!s) return NaN;
  if (s === '十') return 10;
  if (s.length === 1) return Number.isFinite(CN_DIGIT[s]) ? CN_DIGIT[s] : NaN;
  if (s.startsWith('十')) return 10 + (CN_DIGIT[s[1]] || 0);
  const i = s.indexOf('十');
  if (i > 0) return (CN_DIGIT[s[0]] || 0) * 10 + (s[i + 1] ? (CN_DIGIT[s[i + 1]] || 0) : 0);
  return NaN;
}

function atLocalHHMM(now, dayOffset, h, m) {
  const d = new Date(now);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

/**
 * 从一句约定里推算「这件事到几点就该算过去了」，推不出返回 0。
 * 保守优先：必须同时有「动作词」和「时间信息（日期词或钟点）」，纯闲聊一律不判。
 * @param {string} text 写入记忆时的原文
 * @param {number} now 写入时刻
 * @returns {number} 到期毫秒（已含 2 小时宽限），0 表示无有效期
 */
export function inferTopicExpiry(text, now = Date.now()) {
  const s = String(text || '');
  if (!s || !EXPIRY_ACTION_RE.test(s)) return 0;

  let dayOffset = null;
  if (/后天/.test(s)) dayOffset = 2;
  else if (/明天|明早|明晚|明日|明儿/.test(s)) dayOffset = 1;
  else if (/今晚|今夜|今天晚上|今天|今早|今儿/.test(s)) dayOffset = 0;

  const m = CLOCK_HM_RE.exec(s);
  let h = null;
  let min = 0;
  if (m) {
    h = cnNum(m[1]);
    min = m[2] ? cnNum(m[2]) : 0;
    // 「下午/晚上八点」的 1~11 点按 24 小时制补 12
    if (h >= 1 && h <= 11 && /(下午|晚上|傍晚|夜里|今晚|明晚)/.test(s)) h += 12;
    if (!(h >= 0 && h <= 23) || !(min >= 0 && min <= 59)) h = null;
  }
  // 没有日期词：只有「钟点 + 动作」才当当天（「八点开锅」），否则不判
  if (dayOffset === null) {
    if (h === null) return 0;
    dayOffset = 0;
  }
  // 只有「明天/后天」没钟点：按那天结束算
  if (h === null) { h = 23; min = 59; }
  // 约定留 2 小时宽限：别让「八点开锅」在 8:01 就判过期
  return atLocalHHMM(now, dayOffset, h, min) + 2 * 3600000;
}

/**
 * 把话题按下标分组成「同一事件」的簇，返回数组的数组（组内下标升序、组按首下标排序）。
 * 用并查集：A~B、B~C 会把 A、B、C 并成一组，避免「链式相关被拆散」。
 */
export function groupTopicIndexes(topics, _now = Date.now()) {
  const list = Array.isArray(topics) ? topics : [];
  const n = list.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (x, y) => {
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) parent[rx] = ry;
  };
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (sameEvent(list[i], list[j])) union(i, j);
    }
  }
  const buckets = new Map();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root).push(i);
  }
  return [...buckets.values()].sort((a, b) => a[0] - b[0]);
}
