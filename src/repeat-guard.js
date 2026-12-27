// 重复检测 · 判定层（2026-12-12：纯文本比较已切到 repeat-text.js）
//
// 这里留的是「要不要拦这一条」的判断：陈旧回复、问候、口头禅、重复追问、重复发送、唤醒、自说提示、引导识别。
// 纯比较函数从 repeat-text.js 进来，同时原样转出，调用方照旧只要 import repeat-guard.js。
import { normalizeForRepeat, findRepeat, repeatBlockMessage, beatBigrams, findBeatRepeat } from './repeat-text.js';

export { normalizeForRepeat, findRepeat, repeatBlockMessage, beatBigrams, findBeatRepeat };

/**
 * 「二次开口闸」：本回合已经开过口，这一批却完全没接住对方最新那句。
 *
 * 2026-12-05 私聊现场（同一回合 turn 24 内）：
 *   19:29:46 唤醒内联 5 条未读（全是「你来不来 / 我等好久」）→ 19:30:52 起发 4 条；
 *   19:31:24 对方说「真过来挺好的，过来就不让你走了」，**没有新唤醒**（模型还在回合里挂着）；
 *   19:32:17 又发 3 条，一条都没提这句，讲的是上一轮的「床上等我」。
 * 用户看到的就是「失忆 + 重复回」：既没接住新话，又把旧梗换词重播。
 *
 * 判据刻意保守，四条同时成立才拦：
 *   ① 本回合已发 ≥ minTurnSent 条（默认 3）——首次回复永远不拦；
 *   ② 距上一批 < windowMs（默认 5 分钟）——人已经走远了就不算「二次开口」；
 *   ③ 对方最新一句归一化后 ≥ minIncomingChars（默认 6）——「嗯」「？」这种短促应声
 *      本来就不必逐字搭上，拦它只会让她张不开嘴；
 *   ④ 本批**每一条**与最新一句的实词 bigram 重合都是 0 —— 只要有一条搭上了，就放行。
 *
 * @returns {null | { reason: string, newestIncoming: string, bubbles: number, idleMs: number }}
 */
export function findStaleTurnReply({ messages = [], newestIncoming = '', turnSent = 0, lastBatchGapMs = Infinity, opts = {} } = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const minTurnSent = Number(o.minTurnSent) > 0 ? Number(o.minTurnSent) : 3;
  const windowMs = Number(o.windowMs) > 0 ? Number(o.windowMs) : 5 * 60 * 1000;
  const minIncomingChars = Number(o.minIncomingChars) > 0 ? Number(o.minIncomingChars) : 6;
  const norm = normalizeForRepeat(newestIncoming);
  if (!norm || norm.length < minIncomingChars) return null;
  if (Number(turnSent) < minTurnSent) return null;
  const gap = Number(lastBatchGapMs);
  if (!Number.isFinite(gap) || gap > windowMs) return null;
  const list = (Array.isArray(messages) ? messages : []).map((m) => String(m ?? '')).filter((m) => m.trim());
  if (!list.length) return null;
  const anchor = beatBigrams(newestIncoming);
  if (!anchor.size) return null;
  for (const m of list) {
    const b = beatBigrams(m);
    for (const g of anchor) if (b.has(g)) return null;
  }
  return { reason: 'stale-turn', newestIncoming: String(newestIncoming).slice(0, 40), bubbles: list.length, idleMs: gap };
}

/**
 * 发送幂等闸（2026-11-01）：同一会话、同一文本在 windowMs 内只发一次。
 *
 * 病例（10-31~11-01 实测）：「什么游戏」「什么三角洲」「现在可以说了吧」「那玩别的吧」
 * 都在 1 分钟内被原样发了两遍；「那玩别的吧」甚至隔夜重发。复读闸门
 * （applyRepeatGuardV2）拦得住**同一次调用数组里**的重复，拦不住**两次独立
 * 工具调用**——第二遍发出时 recentMessages 的 isSelf 记录可能还没落账。
 * 所以这层放在最终发送函数（sendToQQ）里，所有发送路径统一覆盖。
 *
 * @param {Array<{text:string,time:number}>} sent 最近已发记录（同 key，旧的在前）
 * @param {string} text  待发送文本
 * @param {number} now   当前毫秒
 * @param {number} windowMs 幂等窗口（默认 90s：跨两次唤醒的连发也在窗内）
 * @returns {boolean} true = 应丢弃（windowMs 内逐字重复）
 */
/**
 * 看图/收图「报幕」判定（2026-12-11）。
 *
 * 她说的是「我看见了」，不是「我看见了什么」，所以逐字判重、骨架判重都抓不住。
 * 只认句首 12 个字符，且必须带「图/图片/照片」或「看清了」这类明确报幕词——
 * 「我看到你在忙」这种正常接话不会命中。
 */
// 2026-12-11 二次复发（19:17 私聊）：模型换成「能看见，但这张图太小」「能看见，就是这图才48像素」
// 开头——「看见」在前、「图」在后，与旧分支顺序相反，旧正则一条都抓不到。补一个「看见类动词在前、
// 0~6 字内出现指图词」的分支；仍要求句首 12 字、且由 isDuplicateSend 的 30 分钟二次窗口兜底，
// 首次照发，只有 30 分钟内再次报幕才拦，「我看到你在忙」这类无指图词的接话不命中。
const META_REPORT_RE = /(看清了|看清楚了|(图|图片|照片|动图|画面).{0,4}(收到|收着|存了|看见|看到|看清)|(收到|收着).{0,2}(图|图片|照片)|这张.{0,4}(看|收)|(看见|看到|瞅见|瞧见|看清).{0,6}(图|这张|动图|照片|画面))/;
export function isMetaReport(text) {
  const raw = String(text ?? '').replace(/\s+/g, '');
  if (raw.length < 4) return false;
  return META_REPORT_RE.test(raw.slice(0, 12));
}

/**
 * 纯问候 / 纯问候式追问（2026-12-11 12:22 私聊现场）。
 *
 * 现场：「中午好」12:22:30 说了一次，对方 12:22:44 也回了「中午好」，她 12:23:39 又说一遍；
 * 「在吗」12:21:52 一次、12:22:19 又一次（27s）。这类句子只有 2~3 个字，
 * `isDuplicateSend` 的长度闸（<4 直接放行）根本走不到，五连发上限也拦不住。
 * 白名单只收「纯粹的问候」——不带具体内容的应声（草、6、笑死、好啊）不在此列。
 */
const GREETING_RE = /^(早安|早上好|早呀|中午好|午安|下午好|晚上好|晚安|在吗|在不在|人呢|吃了吗|吃没吃|吃了没|吃午饭没|吃早饭没|吃晚饭没|醒了吗|睡了吗|睡没睡|么么哒|哈喽|嗨|hello|hi)$/i;
export function isGreeting(text) {
  const norm = normalizeForRepeat(text);
  return !!norm && norm.length >= 2 && GREETING_RE.test(norm);
}

/**
 * 近似复读（2026-12-11，社区做法）。
 *
 * 出处：Agent Patterns Catalog「Degenerate-Output Detection」——短回复归一化后按
 * Jaccard 词/字重合 ≥0.7 判近似；arXiv《Taming Repetition in Dialogue Generation》
 * 提醒静态阈值不能一刀切，要「按上下文决定这次重复是否可接受」，所以这里只比：
 *   · 3 分钟内的、双方都 ≤12 字的短句；
 *   · 长句改写（同一件事换整段说法）交给生成端的 buildSelfSaidNudge，不在发送闸硬拦。
 * 目的：接住「中午好」→「中午好呀」、「你吃饭了没」→「你吃饭了吗」这类换了两个字的重发。
 */
function charBigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}
export function nearDuplicateScore(a, b) {
  const A = charBigrams(normalizeForRepeat(a));
  const B = charBigrams(normalizeForRepeat(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/**
 * 同题连问（2026-12-11 12:23 私聊现场，根因修复）。
 *
 * 现场不是两次生成，是**同一轮回复的多气泡**：
 *   12:23:39 发出 2 条（「中午好」/「光问好不算回答，吃饭了没」），
 *   12:23:52 再发 1 条（「你吃饭了没，都十二点多了」）—— 同一轮的第 3 个气泡。
 * 旧闸为什么全瞎：逐字不同、bigram 重合仅 0.18（换的是词，不是字），所以整句判重、
 * 近似判重都命不中；而生成端提示（buildSelfSaidNudge）对弱档模型只是"建议"，她照样问。
 *
 * 社区口径：这是「同一事实被问了两遍」，属于对话状态没记账，不是文本相似度问题
 * （arXiv 2112.08657 明确说静态字面惩罚抓不到这类；微软 Copilot Studio 的重复消息指引
 * 也是让人按"已经问过/答过什么"记账）。所以这里记的是**问过的题**：
 *   · 只认"状态核查型"问句（吃了没 / 在吗 / 睡了吗 / 到家没）—— 这类问题问第二遍纯属复读；
 *   · 开放式追问（想吃什么 / 要不要一起去）不拦，那是推进话题；
 *   · 窗口 90s：一轮回复的气泡间隔就在这个量级（现场 13s）。
 */
const STATE_CHECK_TOPICS = [
  { id: '吃饭', check: /(吃了没|吃没吃|吃饭了没|饭吃没|吃了吗|吃过饭|吃了饭|吃饭没|饿不饿)/, topic: /(吃|饭|饿|外卖|食堂|夜宵)/ },
  { id: '在否', check: /(在吗|在不在|人呢|在忙吗|忙不忙|说话呢)/, topic: /(在|人呢|忙)/ },
  { id: '睡眠', check: /(睡了吗|睡了没|睡没睡|醒了吗|还没睡|起床了吗|起来了吗)/, topic: /(睡|醒|困|起床)/ },
  { id: '通勤', check: /(到家了吗|到家没|到没到|回了吗|下班了吗|下班没|走了吗)/, topic: /(到家|下班|路上|地铁|回去)/ }
];

function looksLikeQuestion(text) {
  const s = String(text || '');
  if (!s) return false;
  if (/[？?]/.test(s)) return true;
  return /(吗|呢|没|么|咋|怎么|几点|多少|哪)/.test(s);
}

function openEndedFollowUp(text) {
  return /(什么|想吃|喜欢|要不要|想去|打算|觉得|哪家|几号|几点)/.test(String(text || ''));
}

function matchStateTopic(text, which = 'check') {
  const s = String(text || '');
  if (!s) return null;
  for (const t of STATE_CHECK_TOPICS) {
    if (t[which].test(s)) return t;
  }
  return null;
}

/**
 * 应声 / 叠词 / 拟声（2026-12-11，老大原话：「人在生活中可能也会发类似同样的话，要避免误伤」）。
 *
 * 这一类重复是**真人语言的一部分**，不是复读：连着三个「哈哈哈」、两口「嗯嗯」、
 * 「好呀好呀」「收到收到」，谁都会。判重闸如果在这种地方动手，她就会变得不像人，
 * 而且对方会觉得「说句好的怎么了」。
 * 所以这些文本单独归一类 phatic：不走近似判重、不走同题连问、逐字上限放宽到 8 次。
 * 注意「在吗」「中午好」这类**问候**不在此列——它们由 isGreeting 的 10 分钟闸单独管，
 * 因为问候的重复是"没新话可说"的信号，跟"笑着应两声"不是一回事。
 */
const PHATIC_WORDS = new Set([
  '好', '好的', '好呀', '好嘞', '好呢', '好滴', '行', '可以', '成', '中',
  '收到', '收到啦', '知道了', '晓得', '明白', '懂了',
  '嗯', '嗯嗯', '啊', '哦', '噢', '喔', '对', '是', '在', '在的', '来了',
  '没事', '没关系', '哈哈', '嘿嘿', '呵呵', '嘻嘻', '哇', '哎呀', '哎呦',
  '么么', '抱抱', '谢谢', '谢谢啦', '拜拜', '再见', '走了', 'ok', 'okk'
]);

export function isPhatic(text) {
  const s = normalizeForRepeat(text);
  if (!s) return false;
  if (s.length <= 12 && /^(.)\1+$/.test(s)) return true; // 哈哈哈 / 好好好 / 嗯嗯嗯
  if (PHATIC_WORDS.has(s)) return true;
  // 两段完全相同的叠用：好呀好呀 / 收到收到 / 谢谢谢谢
  if (s.length >= 4 && s.length % 2 === 0) {
    const half = s.slice(0, s.length / 2);
    if (half === s.slice(s.length / 2)) return true;
  }
  return false;
}

/**
 * @returns {{topic:string, prevText:string, prevAt:number}|null} 命中的上一条同题问句
 */
export function findRepeatedAsk({ text, said = [], now = Date.now(), windowMs = 90000 } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw || !looksLikeQuestion(raw) || openEndedFollowUp(raw)) return null;
  if (isPhatic(raw)) return null;
  // 2026-12-11 收紧误伤：这一句本身必须是**状态核查型问句**（吃了没/在吗/睡了吗/到家没），
  // 只是"同一个话题"不算。反例（必须放行）：「吃了吗」→ 对方「还没」→ 她「咋还不吃呢」，
  // 后者同属吃饭话题但语义是关心的追问，按话题判会把它当复读拦掉。
  const topic = matchStateTopic(raw, 'check');
  if (!topic) return null;
  const floor = now - (Math.max(Number(windowMs) || 90000, 1000));
  for (let i = said.length - 1; i >= 0; i -= 1) {
    const e = said[i];
    if (!e) continue;
    const ts = Number(e.time ?? e.ts) || 0;
    if (ts < floor) continue;
    const prev = String(e.text ?? '');
    if (!looksLikeQuestion(prev) || openEndedFollowUp(prev) || isPhatic(prev)) continue;
    // 被比对的那一条也必须是状态核查句：她说「今天饭吃得有点晚」不算"问过了"。
    const prevTopic = matchStateTopic(prev, 'check');
    if (prevTopic && prevTopic.id === topic.id) {
      return { topic: topic.id, prevText: prev, prevAt: ts };
    }
  }
  return null;
}

export function isDuplicateSend(sent, text, now, windowMs = 90000, maxTimes = 5, opts = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return false;
  // 应声/叠词/拟声（哈哈哈、嗯嗯、好呀好呀、收到收到）：真人会重复，闸门不在这里动手。
  // 只保留一个很宽的上限（默认 8 次），防的是"真卡住连续刷同一句"，不是防人味。
  const phatic = isPhatic(raw);
  if (raw.length < 4) {
    // 超短句默认不拦（「草」「6」是活人味），但纯问候例外：同一句问候 10 分钟内只发一次。
    if (!isGreeting(raw)) return false;
    const greetFloor = now - Math.max(Number(windowMs) || 90000, 10 * 60 * 1000);
    const seenGreet = sent.some((e) => e
      && (Number(e.time ?? e.ts) || 0) >= greetFloor
      && isGreeting(String(e.text ?? '')));
    return seenGreet;
  }
  // 2026-11-19 再收紧：老大反馈「又开始重复发」。
  // 短句（≤7 字，如"草""6""笑死"）保留 5 次上限——真人确实会重复应声；
  // 长句（≥8 字）同一文本在窗口内第 3 次就不发：连发两遍能解释成手滑，三遍就是复读。
  const baseLimit = Math.max(1, Number(maxTimes) || 5);
  const limit = raw.length >= 8 ? Math.min(2, baseLimit) : baseLimit;
  const normRaw = normalizeForRepeat(raw);

  // 2026-11-23 长句账本（跨小时复读）：
  // 现场 21:34:49 与 22:32:06 同一句「起床不用你念，真睡沉了你来摇我，误不了」原样发了两遍，
  // 间隔 57 分钟，两次都落在 90s 幂等窗之外，短窗完全看不见。判断依据从「时间窗」改成「条数账本 + 长窗」：
  // ≥12 字（归一化后）的整句，同一会话在 90 分钟内只允许出现 1 次。
  // 取 90 分钟：要盖住本次 57 分钟的间隔，同时长句逐字复述本就不属于真人寒暄（短附和另有 5 次口径）。
  const longWindowMs = Number(opts.longWindowMs) > 0 ? Number(opts.longWindowMs) : 90 * 60 * 1000;
  const longMinChars = Number(opts.longMinChars) > 0 ? Number(opts.longMinChars) : 12;
  const shortFloor = now - (Number(windowMs) || 90000);
  const longFloor = now - longWindowMs;

  let count = 0;
  let longSeen = false;
  for (let i = sent.length - 1; i >= 0; i--) {
    const e = sent[i];
    if (!e) continue;
    // 记账字段名在两条链上不一致：sendToQQ 存的是 `ts`，aiSent 历史里是 `time`。
    // 2026-11-05 事故：这里只读 `time`，而 sendToQQ 写的是 `ts` → 每条都当"过期"跳过 →
    // **判重从来没生效过**。实测 01:01:49 与 01:02:14 把同一段 230 字原样发了两遍，
    // 老大看到的就是"自己回复自己"。两个字段都认，别再挑一个。
    const ts = Number(e.time ?? e.ts) || 0;
    if (ts < longFloor) continue;
    if (normalizeForRepeat(e.text) !== normRaw) continue;
    if (ts >= shortFloor) count += 1;
    if (normRaw.length >= longMinChars) longSeen = true;
  }
  // 长句长窗命中 → 直接丢，不再看 5 次上限（长句逐字复述本就该零容忍）。
  // 应声/叠词不走这条：它们本就不长，真撞上（比如「哈哈哈好开心呀哈哈哈」）也不算复读。
  if (longSeen && !phatic) return true;
  // 2026-12-11 报幕复读（私聊现场 00:34:52 / 00:50:32 / 00:59:41 三连「那张看清了…」）：
  // 三次措辞都不一样（「那张看清了」/「刚那张动图看清了」/「这张也看清了」），逐字判重一条都拦不到；
  // 但它们是同一类「看图报幕」——说的是"我看见了"，不是"我看见了什么"。
  // 只认开头 12 个字符里的报幕词，且窗口内已经报过一次就丢；正常接话不带这些词，不会误伤。
  // 窗口取 30 分钟：现场那三遍间隔 15~25 分钟（00:34 / 00:50 / 00:59），90s 的短窗根本看不见。
  const metaFloor = now - Math.max(Number(windowMs) || 90000, 30 * 60 * 1000);
  // 逐字同句交给上面的短窗计数/长句长窗管，报幕闸只兜「换词报幕」：否则 30 分钟报幕窗会
  // 越界拦截 90s 短窗之外的逐字复读（200s 前发过的同一句旧用例，短窗已过期本该照发）。
  if (isMetaReport(raw) && sent.some((e) => {
    if (!e) return false;
    const ts = Number(e.time ?? e.ts) || 0;
    return ts >= metaFloor && isMetaReport(String(e.text ?? ''))
      && normalizeForRepeat(String(e.text ?? '')) !== normRaw;
  })) return true;
  // 2026-12-11 同题连问（根因修复，见 findRepeatedAsk 注释）：同一轮气泡里把「吃饭了没」
  // 问两遍，逐字闸与近似闸都看不见，按"问过的题"记一笔才拦得住。
  const repeatAskMs = Number(opts.askWindowMs) > 0 ? Number(opts.askWindowMs) : 90000;
  if (findRepeatedAsk({ text: raw, said: sent, now, windowMs: repeatAskMs })) return true;
  // 2026-12-11 近似复读（社区 Degenerate-Output Detection 口径，见 nearDuplicateScore 注释）：
  // 只比 3 分钟内的短句，长句改写不在这里硬拦。应声/叠词整类豁免（见 isPhatic）。
  if (!phatic && normRaw.length >= 2 && normRaw.length <= 12) {
    const nearFloor = now - 3 * 60 * 1000;
    for (let i = sent.length - 1; i >= 0; i -= 1) {
      const e = sent[i];
      if (!e) continue;
      const ts = Number(e.time ?? e.ts) || 0;
      if (ts < nearFloor) continue;
      const other = normalizeForRepeat(e.text);
      if (!other || other === normRaw || other.length > 12 || isPhatic(other)) continue;
      if (nearDuplicateScore(other, normRaw) >= 0.6) return true;
    }
  }
  // 2026-11-17 老大：「真人也会重复，最多重复 5 次」——同一句在窗口里已有 5 次才丢，
  // 不足 5 次照发（以前命中 1 次就丢，等于第二条同样的话永远发不出去）。
  // 应声/叠词把上限放到 8：真人连说八声「嗯」也正常，八次以上才是真卡住。
  const effectiveLimit = phatic ? Math.max(limit, 8) : limit;
  return count >= effectiveLimit;
}

/**
 * 补投回执去重（2026-12-10，DSH 故障恢复后旧回合被整轮重放现场）。
 *
 * 现场：17:26 成功回复并 mark_read 收尾，DSH 连续失败 14 次/约71s，恢复后
 * flushQueue 把排队的旧 replyCheck 补投，模型面对旧快照把同一句又发一遍。
 * 社区（LangGraph receipt / 微软 Agent Framework cached result）：回合成功交付后
 * 落 receipt，恢复重放时 receipt 命中且无新输入就直接返回、不重跑模型。
 *
 * 判据只认「回执之后有没有到达新的对方未读」：
 *   - 有新未读 → 放行（她本来就该接新话，绝不误杀）；
 *   - 没有新未读 → 这拨旧话早就处理过，丢弃该旧唤醒，不整轮重放。
 * 无回执（老状态/首次）→ 返回 false（不误杀）。
 *
 * @param {{receipt?: {seq?:number}|null, unread?: Array<{isSelf?:boolean, seq?:number}>}} p
 * @returns {boolean} true = 陈旧，应丢弃该旧唤醒
 */
export function isStaleWakeAfterReceipt({ receipt, unread = [] } = {}) {
  if (!receipt || !Number.isFinite(receipt.seq)) return false;
  const fresh = (Array.isArray(unread) ? unread : []).some((m) =>
    !m?.isSelf && Number.isSafeInteger(m?.seq) && m.seq > receipt.seq
  );
  return !fresh;
}

/**
 * 生成前预防：把「你刚说过什么 + 已经用过的实词骨架」在同一次生成**之前**喂回去。
 *
 * 2026-12-05 老大定性：「拦住也是花我 token，我要的是她别产生重复，不是产生了再拦。」
 *
 * 之前两道闸（findRepeat / findBeatRepeat）都是**事后**：模型花了 token 生成出来，
 * 桥接再丢掉 —— 钱已经烧了，她在上下文里也已经被自己那句"污染"过一次。真正该做的
 * 是在下一句落笔前就让她知道：这一拍你已经讲过 $n$ 遍了，骨架是这几个字。
 *
 * 为什么不直接把原话塞进 system：原话只有她自己上下文里有（工具调用参数），
 * 一旦回合被重连恢复 / 上下文压缩把它们吃掉，她就只剩一个模糊印象 →
 * 于是按同一个续写分布又讲一遍，换个词而已。这里给出**逐字原话 + 骨架封禁**，
 * 比"注意不要重复"这种空话有约束力得多。
 *
 * 与 findStaleTurnReply 的分工：那个是最后的兜底闸（已发才拦），这个是前置的
 * 预防层（未发就改口）。两道都在，但主要的活由这一层干 —— 拦只会省下一条消息的
 * 发送成本，生成成本照付。
 *
 * @param {object} p
 * @param {Array<{text?:string, plain?:string, time?:number, ts?:number}>} p.said 自己最近的发言（旧的在前）
 * @param {string} [p.incoming] 对方最新一句（空=主动开口）
 * @param {number} [p.now]
 * @param {number} [p.windowMs=600000] 只认这个时间窗内的自我发言
 * @param {number} [p.maxSaid=4]       最多列几条原话（多一条就多付一份 token）
 * @param {number} [p.minSaid=2]       少于此数不出提示（说一句不算"讲过一遍"）
 * @param {number} [p.minShared=2]     判同一拍所需的实词 bigram 重合数
 * @param {number} [p.maxLineChars=30] 每条原话截断长度
 * @returns {null | { text: string, warn: string, repeated: boolean, drift: boolean, shared: string[], saidTexts: string[] }}
 */
export function buildSelfSaidNudge({
  said = [],
  incoming = '',
  now = Date.now(),
  windowMs = 600000,
  maxSaid = 4,
  minSaid = 2,
  minShared = 2,
  maxLineChars = 30,
  turnSent = 0
} = {}) {
  const t0 = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const span = Math.max(60000, Number(windowMs) || 600000);
  const pool = (Array.isArray(said) ? said : [])
    .map((x) => ({ text: String(x?.text ?? x?.plain ?? '').trim(), time: Number(x?.time ?? x?.ts) || 0 }))
    .filter((x) => x.text)
    // 应声/叠词不进"别再说这些字眼"的素材池（2026-12-11）：否则她连「哈哈哈」都会被
    // 提示成"用过的词"，人会越说越不像人。这一层只管实质内容。
    .filter((x) => !isPhatic(x.text))
    .filter((x) => !x.time || t0 - x.time <= span);
  // 从最新往回取，并按归一化文本去重：桥接的端点层与底层会各记一次同一条，
  // 不去重的话注入里会出现两行一模一样的原话，白占 token 还稀释重点。
  const cap = Math.max(1, Number(maxSaid) || 4);
  const rows = [];
  const seenNorm = new Set();
  for (let i = pool.length - 1; i >= 0 && rows.length < cap; i -= 1) {
    const norm = normalizeForRepeat(pool[i].text);
    if (!norm || seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    rows.unshift(pool[i]);
  }
  if (rows.length < Math.max(2, Number(minSaid) || 2)) return null;

  const texts = rows.map((r) => r.text);
  const need = Math.max(2, Number(minShared) || 2);
  const sharedAll = [];
  const seen = new Set();
  let pairs = 0;
  for (let i = 1; i < texts.length; i += 1) {
    const mine = beatBigrams(texts[i]);
    if (mine.size < need) continue;
    for (let j = 0; j < i; j += 1) {
      const theirs = beatBigrams(texts[j]);
      if (!theirs.size) continue;
      const hit = [];
      for (const g of mine) {
        if (theirs.has(g)) hit.push(g);
      }
      if (hit.length < need) continue;
      pairs += 1;
      for (const g of hit) {
        if (seen.has(g)) continue;
        seen.add(g);
        sharedAll.push(g);
      }
    }
    if (sharedAll.length >= 6) break;
  }
  // 场景族是 bigram 的补充召回：字面零重合的换词复述（等这么久/催两声/敲门三下）
  // 靠 sameBeatScene 抓回来。任何一个命中即判同一拍，shared 用族名顶上。
  const sceneHit = sameBeatScene(texts);
  const repeated = pairs > 0 || sceneHit !== null;
  const shared = sharedAll.slice(0, 6);
  const scene = sceneHit?.scene ?? null;
  // 换话题硬钩子（2026-12-05 社区方案：生成前预防 > 事后拦）：
  // 现场 23:31 本回合已连发 4–5 条看图/展示那一拍，对方最新「我弄好了好吧」给了新钩子，
  // 但 bigram 零重合 + 场景族不命中 → repeated=false → 只发弱提示，生成端继续续写旧梗，
  // 最后被 findStaleTurnReply 事后拦下（token 已烧）。
  // 判据必须用「本回合已发条数 turnSent」这个结构信号，不能用「零 bigram 重合」——
  // 后者分不开正常接话：「下大雨/伞忘了」→「等雨小点再走」也零重合，却是健康接话。
  // findStaleTurnReply 也是靠 turnSent≥3 + 零重合才敢拦，这里把同一判据前置到生成端。
  // 调用方（bridge.js）传本回合已发条数；不传则 drift 恒 false（默认零侵入）。
  const driftIncoming = beatBigrams(incoming);
  // 「搭上」只要一条自述里出现对方新话的实词就算。现场三句里第三句「弄好了？让我看看」
  // 恰好含「弄好」，但它是照着上一轮的话说的、不是回应新钩子——所以放宽到「最多一条搭上」：
  // 整批全不搭或只有一条搭上，且已连发 ≥3 条，才判 drift。全搭上（健康接话）不误伤。
  const touched = texts.reduce((n, t) => {
    const b = beatBigrams(t);
    for (const g of driftIncoming) if (b.has(g)) return n + 1;
    return n;
  }, 0);
  const drift = repeated === false && turnSent >= 3 && normalizeForRepeat(incoming).length >= 6
    && rows.length >= 2 && touched <= 1;
  const sceneWords = scene ? {
    wait: '等你 / 等好久 / 傻等',
    urge: '催 / 催命符 / 发个信儿',
    arrive: '过来 / 过去 / 让你来'
  }[scene] : '';

  const clip = (s) => {
    const v = String(s).replace(/\s+/g, ' ').trim();
    return v.length > maxLineChars ? v.slice(0, maxLineChars) : v;
  };
  const listText = texts.map((t, i) => `${i + 1}. ${clip(t)}`).join('\n');
  const incomingClean = String(incoming ?? '').replace(/\s+/g, ' ').trim();
  // 太短的应声（「嗯」「？」「好啊」）本来就不用逐字搭上，写进提示只会制造噪音。
  const incomingUsable = normalizeForRepeat(incomingClean).length >= 6;

  const head = '【你刚刚亲口说过】（这些是**你自己**发出的原话，对方已经看过一遍，不是你收到的消息）';
  let body;
  if (repeated) {
    const evidence = shared.length ? `骨架就是「${shared.join('、')}」` : `说的全是同一件事（${sceneWords}）`;
    body = `【同一个意思只讲一次】上面这几句已经把同一件事换着词说了 ${texts.length} 遍，${evidence}。`
      + '这一句不许再用这些字眼组句，也不要换个说法把同一件事再讲一遍——对方要听的是新的，不是同一段换个包装。';
    if (incomingUsable) {
      body += `\n对方最新那句是「${incomingClean.slice(0, 60)}」——只接它里面**新给的钩子**（他改了什么口、答应了什么、提到了什么新东西），直接回应那一处。真没有新东西可说就别说，硬凑一条比不说更糟。`;
    } else {
      body += '\n这轮要开口就说新的：新的观察、新的动作，或者干脆不说。';
    }
  } else if (drift) {
    // 强提示：对方明确换了新话题，而你刚发的一批跟它一个字都没搭上。弱提示「接它」压不住
    // 旧拍的续写惯性——社区方案要求前置硬钩子，把「只接新句、旧拍到此为止」写成硬约束。
    body = `【对方换了新话题，别再接旧拍】上面这几句你已经说过了，而对方最新那句「${incomingClean.slice(0, 60)}」是一个**全新的钩子**，跟你上面讲的一个字都没搭上。`
      + '这一轮只接这句新话里新给的东西——他改了什么、答应了什么、说了什么新情况，直接回应那一处；上面那几句话题到此为止，不许换个说法再讲一遍，也不许把它当没说完的继续接。真没新东西可说就别说。';
  } else {
    body = '【别复述自己】上面这些已经说出口了。这轮要开口就说新的，别把同一件事换个说法再讲一遍。';
    if (incomingUsable) body += ` 对方最新那句是「${incomingClean.slice(0, 60)}」，接它。`;
    // 2026-12-11 12:23 现场：12:22:30 她说过「中午好」，对方 12:22:44 也回了「中午好」，
    // 她 12:23:39 又说一遍；「在吗」27 秒内两次。两个字只有一组 bigram，骨架判据判不出重复，
    // 所以问候要单独点名——否则提示永远是「说新的」，而问候在她看来就是新的。
    const greetSaid = rows
      .map((r) => normalizeForRepeat(r.text))
      .filter((t) => GREETING_RE.test(t));
    if (greetSaid.length) {
      body += `\n你上面已经问过「${greetSaid[greetSaid.length - 1]}」了${isGreeting(incoming) ? '，对方也回了同样的问候' : ''}——别再问第二遍，直接接对方说的内容。`;
    }
    // 2026-12-11 12:20~12:24 现场：对方这轮没有新内容（或只回了同样一句问候），
    // 她连着几条都在「中午好 / 吃了吗 / 在吗」。微软 Copilot Studio 的重复消息指引把这类
    // 归为编排层的问题——「用户已经看到回复了，但继续跑的那个组件不知道这件事」，
    // 所以解不是再加一句措辞禁令，而是把「你已经说过话、对方没给新信息」这个事实摆到生成端。
    if (normalizeForRepeat(incomingClean).length < 6) {
      const lastAt = rows.reduce((mx, r) => Math.max(mx, Number(r.time) || 0), 0);
      if (lastAt && t0 - lastAt <= 5 * 60000) {
        body += '\n对方这轮没有新内容，而你几分钟前刚说过话：不许再问候、不许再问「吃了吗 / 在吗 / 睡了吗」，也别把同一个话题重开一遍。要么补一条真有信息量的，要么这轮就别说。';
      }
    }
  }

  const text = `${head}\n${listText}\n${body}`;
  // 工具返回里用的短句：原话已在模型自己的上下文里，这里只给结论，省 token。
  const warn = repeated
    ? (shared.length
      ? `这 ${texts.length} 句是同一个意思换了说法（骨架「${shared.slice(0, 4).join('、')}」）。下一句别再碰这些字眼，也别换词重讲同一件事。`
      : `这 ${texts.length} 句都在绕同一件事（${sceneWords}），只是换了词。下一句别再催/再等/再邀，也别换个说法重讲一遍。`)
    : '这几句已经说过了。下一句说新的，别复述自己。';

  return { text, warn, repeated, drift, shared, scene, saidTexts: texts };
}

/**
 * 场景族判据（2026-12-05 召回补救）：bigram / 单字 / burst 三个信号都漏掉的那批，
 * 用「邀约-等待-催促」语义族抓回来。
 *
 * ## 为什么不用词表 hardcode 现场那七句
 * 「等这么久 / 催两声 / 敲门三下 / 催命符 / 发个信儿 / 傻等着」字面零重合，
 * bigram 覆盖率 0.00~0.31，和正常接话分布完全重叠；但它们在**语义上**是同一件事：
 * 一方催另一方来/等，另一方用不同说法回应。把这一整类关系动作归成族，
 * 比逐个记现场词泛化得多——换个说法（「你怎么还不来」「我等半天了」）照样命中。
 *
 * ## 判据（四条同时成立）
 *   ① 一批里 ≥3 句命中同一族（2 句容易撞：一句「等你」一句「等你吃饭」不是同一拍）；
 *   ② 这 3 句归一化后互不相同（逐字相同的走 isDuplicateSend，不占这里的判定）；
 *   ③ 族词表只收**动作**词，不收宽泛的「来/去/门/等」单字——那是误伤源
 *      （19:42「等不及啦」、20:43「就等着这句」曾被宽表误命中）；
 *   ④ 只在传入的这一批内判定，跨批由调用方控制窗口（默认 10 分钟）。
 *
 * ## 实测（2026-12-05 私聊 200 条）
 * 命中：19:31 那批 4 句 arrive3、19:32 那批 3 句 wait3。
 * 放行：全场其余 40 个 burst —— 熬粥、看图、撒娇、贴贴，逐字列过。
 *
 * @param {Array<{text?:string,plain?:string}>} texts 同一批自己发言（旧的在前）
 * @returns {null | { scene: string, count: number, members: string[] }}
 */
const BEAT_SCENE_FAMILIES = {
  // 等待对方：只收带宾语/补足语的说法，裸「等」不算（「等不及」「等着这句」是正常接话）
  wait: ['等好', '等这么', '等半天', '等你', '等我', '等着你', '傻等', '久等', '等这么久', '等好久', '让你等'],
  // 催促对方给个准信：催命符/信儿/说一声都是「催你表态」，不是「催饭」
  urge: ['催', '信儿', '发个信', '催命', '怎么不催', '说一声', '给个准'],
  // 邀约到场：过去/过来才算动作，「来」单字太宽不收
  arrive: ['过来', '过去', '真过去', '到你这', '来我这', '让你来', '让我来', '让我去', '到这来'],
};

export function sameBeatScene(texts = []) {
  const list = (Array.isArray(texts) ? texts : [])
    .map((x) => ({ raw: String(x?.text ?? x?.plain ?? x ?? ''), norm: normalizeForRepeat(x?.text ?? x?.plain ?? x) }))
    .filter((x) => x.norm);
  if (list.length < 3) return null;
  const byScene = new Map();
  for (const row of list) {
    const hit = new Set();
    for (const [scene, words] of Object.entries(BEAT_SCENE_FAMILIES)) {
      if (words.some((w) => row.norm.includes(normalizeForRepeat(w)))) hit.add(scene);
    }
    for (const s of hit) {
      if (!byScene.has(s)) byScene.set(s, []);
      byScene.get(s).push(row);
    }
  }
  for (const [scene, members] of byScene) {
    if (members.length < 3) continue;
    if (new Set(members.map((m) => m.norm)).size < 3) continue; // 逐字重复不是本判据的活
    return { scene, count: members.length, members: members.map((m) => m.raw.slice(0, 30)) };
  }
  return null;
}

/**
 * 中途插话捕获（steer · 2026-12-05）——把「正在说话时对方插进来的话」交给当前回合。
 *
 * ## 来自社区的方案（不是自造）
 * 社区两种"中途打断"路子：abort+重发（丢上下文/丢 toolResult）；steer（turn 边界
 * 把新消息作为 user message 注入，不打断当前工具）。参考 earendil-works/pi-mono：
 * `agent-loop.ts` 在每个 turn_end 之后 poll steering 队列、作为 user message 写进
 * context，下一个 turn_start LLM 就能看到。本架构 agent loop 在 DSH 进程里，桥接
 * 控制不了 turn 边界——但**每个工具返回值都是模型继续生成的输入**，send 返回是
 * 最高频的那个（模型发完一批，紧接这个返回值生成下一句）。
 *
 * ## 现场（老大 20:41 回复错位）
 * 20:40:54 模型调 send 发 4 条，条间有间隔、整批耗 27s；20:41:09 老大插「怎么谢」
 * seq2638，到达时 send 还在途 → 这批 unread 没进快照、也没进 send 返回 → 模型发完
 * 只见自己的话，只能等下一轮 wait（又挂 90s）才看到。老大要的是「像做任务时那样
 * 中途插话当场接住」，不是补一轮。
 *
 * ## 判据
 * 传 unread 缓冲 + 本回合开始时的水位 baselineSeq：只取 seq 严格大于基线、非自己、
 * 未过期（默认 10 分钟）的对方消息，按 seq 升序、有上限。捕获后由调用方
 * `noteModelMessagesV2` 登记 seen，防止下一轮 wait/unread 重复投递。
 *
 * @param {object} p
 * @param {Array<{seq?:number,text?:string,plain?:string,time?:number,ts?:number,isSelf?:boolean}>} p.unread
 * @param {number} p.baselineSeq 本回合开始时模型已看到的水位（lastUnreadSeq/已读 seq）
 * @param {number} [p.now]
 * @param {number} [p.maxMessages=5]
 * @param {number} [p.windowMs=600000]
 * @param {number} [p.lastSelfSentAt=0] 本轮最后一条自己发言的时间；只收这之后到达的对方消息
 *        （answered：已回过的不再当插话重投，防同一拍回两遍）。不传则零侵入。
 * @returns {null | { messages: Array, seqs: number[], text: string }}
 */
export function captureSteeredMessages({
  unread = [],
  baselineSeq = 0,
  now = Date.now(),
  maxMessages = 5,
  windowMs = 10 * 60 * 1000,
  lastSelfSentAt = 0
} = {}) {
  const t0 = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const span = Math.max(1000, Number(windowMs) || 600000);
  const cap = Math.max(1, Math.min(50, Number(maxMessages) || 5));
  const base = Number.isFinite(Number(baselineSeq)) ? Number(baselineSeq) : 0;
  const picked = (Array.isArray(unread) ? unread : [])
    .map((m) => ({
      seq: Number.isSafeInteger(m?.seq) ? m.seq : 0,
      self: !!m?.isSelf,
      text: String(m?.text ?? m?.plain ?? '').trim(),
      time: Number(m?.time ?? m?.ts) || 0
    }))
    .filter((m) => m.seq > base && m.text && !m.self)
    .filter((m) => !m.time || t0 - m.time <= span)
    // 2026-12-06 seq2652 重复回（微软 answered 状态）：steer 的本意是"我说话期间
    // 插进来的新话"。已经在本轮自己发言之前到达的对方消息，模型大概率已经回过——
    // 再当插话投一遍，模型会以为对方又说了新话，于是在同一拍上再回一遍。
    // 只收"最后一条自己发言之后才到"的消息；没传 lastSelfSentAt 则零侵入（老行为）。
    .filter((m) => !lastSelfSentAt || !m.time || m.time > lastSelfSentAt)
    .sort((a, b) => a.seq - b.seq)
    .slice(0, cap);
  if (!picked.length) return null;

  const listText = picked.map((m) => `- ${m.text}`).join('\n');
  // 关键措辞：明说是"当前这一轮插进来的"，不是新唤醒；模型才会接着本回合回，
  // 而不是把这当成下一条消息、又走一遍"等 → 回"的老循环。
  const text = `【中途插话】你刚才发消息期间，对方又发了 ${picked.length} 条新话。这是在你当前这一轮里插进来的，不是下一轮——现在就接，别等新唤醒、也别当成没看见：\n${listText}\n接完再收尾。`;
  return { messages: picked, seqs: picked.map((m) => m.seq), text };
}

/**
 * 二次开口闸的 steer 豁免（2026-12-05 seq2647 现场）。
 *
 * 中途插话把对方最新一句（seq2647「下次就让你真看到了」）注入 send 返回后，模型
 * 23:35:34 明明接了它（"那我等着那天/别食言"），却被二次开口闸 findStaleTurnReply
 * 拦下——因为那个判据拿"对方最新一句"当锚点，而这批话跟它实词 bigram 零重合
 * （"等着那天"≈"真看到了"是换词接话，不是回旧梗）。根因：闸门不知道这句已经被
 * steer 投给模型、模型正在接它，误当成"对方说了新话而模型没看见"。
 *
 * 解药：判断对方最新一句的 seq 是否已在本回合投递账本（turnDeliveredSeqs）里。
 * 在 = 模型已经看过、正在接，二次开口闸必须放行；不在 = 仍是没接住的新钩子，
 * 照旧拦。这是最小豁免面，不动 findStaleTurnReply 的其它判据。
 *
 * @param {object} p
 * @param {number} p.incomingSeq 对方最新一句的 seq
 * @param {Set<number>|number[]|null} p.deliveredSeqs 本回合已投递给模型的 seq 集合
 * @returns {boolean} true = 已 steer 投递，二次开口闸放行
 */
export function isSteeredIncoming({ incomingSeq = 0, deliveredSeqs = null } = {}) {
  const seq = Number(incomingSeq);
  if (!Number.isSafeInteger(seq) || seq <= 0) return false;
  const set = deliveredSeqs instanceof Set
    ? deliveredSeqs
    : new Set((Array.isArray(deliveredSeqs) ? deliveredSeqs : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0));
  return set.has(seq);
}

/**
 * seen 收据保留（2026-12-05 seq2647 现场的第二处打架）。
 *
 * noteModelMessagesV2 原来每次都按"当前 unread 缓冲"重建 modelSeenSeqs：
 *   st.modelSeenSeqs = new Set([...旧].filter((seq) => unread.has(seq)))
 * 于是 23:36:07 mark_read 把 seq2647 推出 unread 后，下一次任何 noteModelMessages
 * 调用都把"模型见过 2647"这个收据清掉。折叠补发 replayPendingWakeReasonsV2 的
 * 私聊判据是 repliedAfter && seenByModel —— seenByModel 变 false → 判漏回 →
 * 23:36:27 又唤醒一次 → 23:37:19 重复回。
 *
 * 修法：seen 收据不再等于"当前 unread 的子集"，而是保留最近 retention 条的并集。
 * 已读的旧收据留着（证明模型见过、别再重唤醒），但超出 retention 的淘汰，防止
 * 无限增长（与 recentSelfSent / sendTimes  Same capped-ledger 口径一致）。
 * unread 里的 seq 无论多旧都强制保留——它们还没被处理，收据必须留着。
 *
 * @param {object} p
 * @param {Set<number>|number[]} p.seen 现有 seen 收据
 * @param {number[]} p.unreadSeqs 当前 unread 缓冲里的 seq
 * @param {number} [p.retention=200] 已读收据保留条数
 * @returns {Set<number>}
 */
export function retainSeenSeqs({ seen = [], unreadSeqs = [], retention = 200 } = {}) {
  const cap = Math.max(1, Number(retention) || 200);
  const source = seen instanceof Set ? Array.from(seen) : (Array.isArray(seen) ? seen : []);
  const unreadSet = new Set((Array.isArray(unreadSeqs) ? unreadSeqs : [])
    .map(Number).filter((n) => Number.isSafeInteger(n) && n > 0));
  const valid = source.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  // unread 里的永远保留（还没处理），其余按 seq 升序取最近 cap 条。
  const inUnread = valid.filter((n) => unreadSet.has(n));
  const read = valid.filter((n) => !unreadSet.has(n)).sort((a, b) => a - b).slice(-cap);
  return new Set([...read, ...inUnread]);
}
