/**
 * 「待续的事」——主动开口的话题源（纯函数 + 一次薄 IO，可离线测试）。
 *
 * ## 为什么单独搞一张表
 * 随机冒泡最容易翻车的时刻，是"群里安静了半小时，她突然说一句不相干的话"。
 * 真人不会这样，真人是**心里有件没问完的事**：昨天问了体检，今天才该问结果。
 * 社区里做这件事的做法（专利 CN122633028A 的 S51）就是给这类"未完成记忆"建节点：
 * 带情绪权重、随时间衰减、按"距上次提及多久"排序，权重够高才拿它当开口理由。
 *
 * ## 为什么用规则抽而不是让模型抽
 * 模型抽得准，但每轮都要花钱，还会把抽取误差带进上下文。这里只需要"冒出一句候选"，
 * 宁可漏（漏了顶多少问一句）也不要错（错了就是尬聊）。所以只在**明显带时间词或
 * 待续动作**的句子里抽，抽出来的东西只当 +25 分的弱信号，从不单独决定开口。
 *
 * ## 与 social-v2.json 的关系
 * 刻意**不**塞进 `social-v2.json`：那是显式字段白名单，多一个字段就多一处"忘了同步
 * save/load 就静默丢失"的风险（intimacyState 就这么丢过）。这里独立一个文件，
 * 坏了最多丢几个候选，不影响会话状态。
 */

import fs from 'node:fs';
import path from 'node:path';
import { venueOf } from './bridge-pure-utils-misc.js';

export const TOPIC_FILE = 'pending-topics.json';

/** 留存策略：两周没人提就自然退场，别让一张表长成坟场。 */
export const TOPIC_DEFAULTS = Object.freeze({
  maxItems: 80,
  ttlDays: 14,
  minLen: 5,
  maxLen: 80,
  // 可回访性闸（2026-11-24）：默认关，只加开关不改现网行为。
  // 打开后只收「未来才会发生/还在等结果」的事，纯吐槽与已完成的事不进表。
  revisitableOnly: false
});

/** 时间词：说明这句话指向"以后"。 */
const TIME_RE = /(明天|后天|大后天|下周|下礼拜|下个月|月底|年底|周末|今晚|明早|明晚|待会|待会儿|等会|等会儿|一会儿|马上|周一|周二|周三|周四|周五|周六|周日|星期[一二三四五六日天])/;

/** 待续动作：说明这件事还没了结。 */
const PENDING_RE = /(等结果|出结果|结果出来|面试|复试|初试|笔试|考试|体检|复查|复诊|去医院|看病|挂号|答辩|开学|放假|出差|搬家|交材料|报名|投简历|offer|录用|入职|离职|签合同|面签|审核|审批|成绩|分数线|拿证|办证|报销|发货|到货|快递|修好|装好|搞定)/;

/**
 * 第一人称主语：必须出现在**句子靠前的位置**。
 *
 * 原来的写法是 `/我|俺|咱|自己|这边/` 全文搜，于是「他明天要去面试，**自己**心里没底」
 * 也会因为一个「自己」被当成说话人自己的事——这是话题库被灌满群聊玩笑的根因之一。
 * 现在只认句首 6 字内的第一人称（中文口语把主语提前，省略主语另算，见下）。
 */
const SELF_HEAD_RE = /^[^，,。.！!？?；;\s]{0,6}?(我|俺|咱|咱们)/;

/**
 * 第三人称开头：说的是别人的事，不记成自己的待续。
 *
 * 只在**句首**判，因为「我跟他说明天面试」里「他」出现在中间，主语仍是「我」。
 */
const OTHER_HEAD_RE = /^[^，,。.！!？?；;\s]{0,2}?(他|她|他们|她们|我朋友|我妈|我爸|同事|室友|老师|舍友|同学)/;

/**
 * 「我跟他说明天…」里的第三人称只是宾语，主语仍是我 —— 这句话是我自己的待续。
 * 判据：第一人称出现在第三人称之前，且两者之间只有「跟/和/对/给/帮/陪」这类介词。
 */
const SELF_WITH_OTHER_RE = /^(我|俺|咱)(跟|和|对|给|帮|陪|替|告诉|跟他说|和他说)/;

/** 问句：问别人"你明天面试吗"不是自己的待续。 */
const ASK_OTHER_RE = /(你|您|他|她|他们).{0,6}(吗|呢|什么时候|咋样|怎么样)/;

/** 已了结的口径：明确说完成了就不该再当待续。 */
const DONE_RE = /(已经.{0,4}(好了|完了|过了|出来了|搞定|结束)|结果出来了|考完了|面完了|拿到了|办完了|弄好了)/;

/**
 * 假待续：带「等 / 到」但意思是"到了那一刻再说"，不是"有件事没了结"。
 *
 * 「我待会再给你优化一下」「眯一会儿」「今晚想好，明早揭盖」全是这一类——
 * 它们占了旧表的大头，却一件都不该被回访。判据是**没有可等待的结果物**：
 * 「等体检结果出来」有结果物（结果），「等会儿再说」没有。
 */
const FAKE_PENDING_RE = /(眯一会|睡一会|歇一会|躺一会|待会(儿)?(再|就)?(说|聊|给|弄|看|想)|等会(儿)?(再|就)?(说|聊|给|弄|看|想)|一会(儿)?(再|就)|再说吧|算报名)/;

/**
 * 时间词的两种用法，这是第二个灌表源。
 *
 * 「明早揭盖」「今晚想好」= 某时刻**之前**要完成的动作，本质是当下安排，明天就过期；
 * 「明天面试」「下周答辩」= 某时刻**之后**才发生的事，才有"回头问一句"的空间。
 * 中文不区分这两者，只能靠动词判：后者多是"日程型"动作，前者多是"当下一步"。
 */
const DEADLINE_VERB_RE = /(之前|以前|前(就)?(要|得|必须)|想好|定好|备好|准备好|揭盖|晾|泡|收好|摆好|敲完|弄完|做完|写完|吃完|喝完)/;

/** 日程型动作：这类词出现在时间词附近，才配得上"明天/下周"这种承诺。 */
const SCHEDULE_VERB_RE = /(面试|复试|初试|笔试|考试|体检|复查|复诊|去医院|看病|挂号|答辩|开学|开学|报到|出差|搬家|交材料|报名表|投简历|面签|签约|签合同|入职|离职|办证|拿证|领证|审核|审批|出结果|等结果|结果出来|结果|成绩|分数线|报销|面试官)/;

/**
 * 弱话题的兜底门槛：只有「时间词 + 第一人称」而没有日程型动作时，
 * 需要至少两个信号同时成立才算数（有日程动词 / 有明确日期锚 / 私聊）。见下方 minLen 调整。
 */
const EXPLICIT_DATE_RE = /(明天|后天|大后天|下周|下礼拜|下个月|月底|年底|周[一二三四五六日天]|星期[一二三四五六日天]|号|日)/;

/**
 * 可回访性闸（2026-11-24，默认关）：一条话题至少要有「未来锚点」才值得回头问。
 *
 * 起因：实测 5 条存量话题全是「研究体检报告挺别致」「监工费不报销」「考试真累」
 * 这类吐槽——它们带了 `体检/报销/考试` 这些动作词，但**没有一件未来会发生的事**，
 * 回访只能变成尬聊。未来锚点有两种：未来时间词，或「还在等结果」。
 */
const RESULT_AWAIT_RE = /(等结果|出结果|结果出来|成绩出来|等通知|等回复|回复我|通知我|审核中|审批中|等offer|offer|录用)/;

/** 纯吐槽/情绪评价：不是事件，回访只会显得没话找话。 */
const VENT_RE = /(真的很累|累死|好累|不想|烦死|好烦|服了|笑死|哈哈|离谱|绝了|没意思|无聊|挺别致)/;

/**
 * 从一句话里抽候选（0~1 条）。
 *
 * @param {string} text 消息正文
 * @param {object} [opts]
 * @param {number} [opts.now]
 * @param {string} [opts.key] 会话 key
 * @param {string} [opts.sender] 发送者
 * @param {boolean} [opts.isSelf] 是不是她自己说的（自己说的不算"待续别人"）
 * @param {boolean} [opts.group] 是不是群聊（群聊玩笑多，门槛更高）
 * @returns {Array<{topic:string, weight:number, reason:string}>}
 */
export function extractTopicCandidates(text, { now = Date.now(), key = '', sender = '', isSelf = false, group = false, config = TOPIC_DEFAULTS } = {}) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (isSelf) return [];
  // 5 字是中文里一件事的最短说法（「我明天面试」正好 5 字），旧值 6 会漏掉它
  if (s.length < Number(config.minLen ?? 5) || s.length > Number(config.maxLen ?? 80)) return [];
  // 语音/表情转写混在句子里，先判断，别让它把主体判据带偏
  if (DONE_RE.test(s)) return [];
  if (ASK_OTHER_RE.test(s)) return [];
  // 别人的事不记。「我跟他说明天面试」的「他」不在句首、且前面是「我跟」，不会被这条拦下。
  if (OTHER_HEAD_RE.test(s) && !SELF_WITH_OTHER_RE.test(s)) return [];
  if (FAKE_PENDING_RE.test(s)) return [];
  // 「之前要…/想好/揭盖」这类是"当下一步"，明天就过期，留着只会变成尬聊素材
  if (DEADLINE_VERB_RE.test(s) && !/(面试|体检|复查|考试|答辩|出差|搬家)/.test(s)) return [];

  const hasTime = TIME_RE.test(s);
  const hasPending = PENDING_RE.test(s);
  const hasSchedule = SCHEDULE_VERB_RE.test(s);
  const hasSelf = SELF_HEAD_RE.test(s);

  // 必须有"待续动作"：这是唯一的主判据。
  // 旧逻辑允许「时间词 + 第一人称」单独成立，于是「明早揭盖你们自己数」「咸淡今晚想好」
  // 全被当成了待续的事——80 条里七成是这一类，把表灌满，真事反而进不来。
  if (!hasPending) return [];
  // 有主语要它，或干脆没主语（中文爱省主语，但那样必须真带日程型动作）
  if (!hasSelf && !hasSchedule) return [];
  // 群聊里玩笑多，纯时间词不算；私聊本人少、废话少，放宽到「时间+第一人称」
  if (group && hasTime && !hasSchedule) return [];
  // 没有日程型动作时，至少要有明确的日期锚（明天/下周/周三…），别靠「一会儿」顶上来
  if (!hasSchedule && !EXPLICIT_DATE_RE.test(s)) return [];
  // 可回访性闸（默认关）：只收「未来才发生 / 还在等结果」的事，纯吐槽不进表
  if (config.revisitableOnly === true) {
    if (!TIME_RE.test(s) && !RESULT_AWAIT_RE.test(s)) return [];
    if (VENT_RE.test(s)) return [];
  }

  // 有明确动作 + 时间 = 最像"以后要交代"的一句
  const weight = hasSchedule && hasTime ? 70 : hasPending ? 55 : 45;
  const reason = hasSchedule && hasTime ? '动作+时间' : hasPending ? '待续动作' : '时间+第一人称';

  // 话题文本：掐掉"我觉得/然后"这类开头，留最像事情的 30 字
  const topic = s
    .replace(/^[，,。.\s]*(我觉得|我感觉|我想|然后|那个|就是|话说|对了)[，,\s]*/g, '')
    .slice(0, 30);

  return [{ topic, weight, reason, key, sender, createdAt: Number(now) || Date.now() }];
}

/** 两条候选是不是同一件事：字面二元组重合过半就算。 */
export function sameTopic(a, b) {
  const norm = (x) => String(x ?? '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  const A = norm(a);
  const B = norm(b);
  if (!A || !B) return false;
  if (A === B) return true;
  const grams = (x) => {
    const set = new Set();
    for (let i = 0; i + 2 <= x.length; i++) set.add(x.slice(i, i + 2));
    return set;
  };
  const ga = grams(A);
  const gb = grams(B);
  if (!ga.size || !gb.size) return false;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return hit / Math.min(ga.size, gb.size) >= 0.5;
}

/**
 * 把新候选并进列表：同会话同话题的就地加权刷新，否则追加。
 * 返回值永远是**新数组**，便于纯函数测试与"失败不动原表"。
 */
export function mergeTopics(list, candidates, { now = Date.now(), config = TOPIC_DEFAULTS } = {}) {
  const out = (Array.isArray(list) ? list : []).map((t) => ({ ...t }));
  const nowMs = Number(now) || Date.now();

  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c?.topic) continue;
    const hit = out.find((t) => t.key === c.key && t.status !== 'dropped' && sameTopic(t.topic, c.topic));
    if (hit) {
      // 同一件事被反复提起 = 更该问；但权重封顶 90，别让一句话霸榜
      hit.weight = Math.min(90, Math.max(Number(hit.weight) || 0, Number(c.weight) || 50) + 5);
      hit.lastSeenAt = nowMs;
      if (!hit.createdAt) hit.createdAt = nowMs;
      continue;
    }
    out.push({
      id: `${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      key: c.key ?? '',
      topic: String(c.topic).slice(0, 40),
      weight: Number(c.weight) || 50,
      reason: c.reason ?? '',
      sender: c.sender ?? '',
      createdAt: Number(c.createdAt) || nowMs,
      lastSeenAt: nowMs,
      lastMentionedAt: 0,
      status: 'open'
    });
  }

  return pruneTopics(out, { now: nowMs, config });
}

/**
 * 淘汰：过期、已完成、以及超量的旧条目。
 * 「过期」按 createdAt 算，不按 lastSeenAt——一件事被反复提起说明它还没完，
 * 但两周前的事就算天天提也多半已经过去了，留着只会让话题变旧。
 */
export function pruneTopics(list, { now = Date.now(), config = TOPIC_DEFAULTS } = {}) {
  const nowMs = Number(now) || Date.now();
  const ttlMs = Math.max(1, Number(config.ttlDays ?? 14)) * 86400000;
  const kept = (Array.isArray(list) ? list : []).filter((t) => {
    if (!t || !t.topic) return false;
    if (t.status === 'dropped' || t.status === 'done') return false;
    const created = Number(t.createdAt) || nowMs;
    return nowMs - created <= ttlMs;
  });
  kept.sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  return kept.slice(0, Math.max(1, Number(config.maxItems ?? 80)));
}

/** 只取属于某个会话的、还没了结的条目。 */
export function topicsForKey(list, key) {
  return (Array.isArray(list) ? list : []).filter((t) => t && t.status !== 'dropped' && t.status !== 'done' && (!t.key || t.key === key));
}

/** 把某个话题标记为"已问过"（冷却 6 小时，见 wake-score 的 topicUrgency）。 */
export function markTopicMentioned(list, id, now = Date.now()) {
  return (Array.isArray(list) ? list : []).map((t) => (t?.id === id ? { ...t, lastMentionedAt: Number(now) || Date.now() } : t));
}

/**
 * 启动时自我清理：用**当前**抽取判据重放表里已有的条目，去掉不该在的。
 *
 * 为什么需要这个（2026-11-22）：抽取判据收紧之后，旧表里那些按老判据进来的条目
 * 不会自动消失——`pruneTopics` 只按 TTL 和容量淘汰，不认识"这句话现在不该算待续"。
 * 不清理的后果是：判据修好了，可回访/主动开口照样拿着两三天前的群聊玩笑去起话头，
 * 相当于修了漏水口但没把已经漫出来的水扫掉。所以**启动即体检**，而不是等两周 TTL。
 *
 * 省 token 的关键：只重跑正则，不调模型。一条 30 字的句子，几百条也就几十毫秒。
 *
 * @returns {{kept:Array, dropped:Array}} dropped 里带 dropReason，便于日志与审计。
 */
export function revalidateTopics(list, { now = Date.now(), config = TOPIC_DEFAULTS } = {}) {
  const kept = [];
  const dropped = [];
  for (const t of Array.isArray(list) ? list : []) {
    if (!t?.topic) { dropped.push({ ...t, dropReason: '空条目' }); continue; }
    const isGroup = venueOf(t.key).isGroup;
    const again = extractTopicCandidates(String(t.topic), { key: t.key, group: isGroup, sender: t.sender, now, config });
    if (again.length) kept.push(t);
    else dropped.push({ ...t, dropReason: '按当前判据已不算待续' });
  }
  return { kept: pruneTopics(kept, { now, config }), dropped };
}

// ── 薄 IO ────────────────────────────────────────────────────────────────
// 只有读写，不含任何判定；判断全在上面那些纯函数里，这样单测不需要碰磁盘。

export function topicFilePath(stateDir) {
  return path.join(String(stateDir), TOPIC_FILE);
}

export function loadTopics(stateDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(topicFilePath(stateDir), 'utf8'));
    return pruneTopics(Array.isArray(raw?.items) ? raw.items : [], {});
  } catch {
    return [];
  }
}

/** 原子写：先写 .tmp 再 rename，避免断电留下半个 JSON（这个仓库的老教训）。 */
export function saveTopics(stateDir, list) {
  try {
    const file = topicFilePath(stateDir);
    const tmp = `${file}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), items: Array.isArray(list) ? list : [] }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}
