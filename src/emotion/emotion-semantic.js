// 情绪事件语义判定 · 影子模式（2026-11-27）
//
// 为什么要有这一层：情绪事件（abandon / dismissive / hurt_owner …）一直由
// emotion-lib 的词表 + 正则产生，词表只负责「像不像」，却直接改了账本。
// 2026-11-27 两起真机事故：
//   · 老大说「算了，还是点个外卖吧…然后12月1咱就回家了」→ abandon_cling_hard
//     （伤心+48.3）+18 分钟冷淡期。整句语义是晚饭安排。
//   · 她嘱咐「吃完跟我说一声报个平安」，老大回「好」→ dismissive（失望+6.4、爱意-4.0），
//     紧接着老大又发了「么么么😘」。
// 这不是词表不够全：同一张告别词表 11-17/11-19/11-20/11-21/11-22 已补过 5 次。
// 根因是词表在「定罪」。社区做法（ERC / semantic router / LLM-as-judge）和本项目
// 11-26 给好感度做的 affinity-semantic 一致：**词表只当召回器，定罪交给带上下文的语义**。
//
// 本层 v0 只做影子：
//   · 只记录、不改账：账本、提示词、冷淡期全不动，仍由词表决定；
//   · 每条有词表事件的消息 → 交一次 LLM 复核；无事件的消息按 sampleEvery 抽样，
//     用来量「词表漏了多少」（recall），不然只看误记看不到全貌；
//   · 产出 state/emotion-semantic-shadow.jsonl：词表判了什么、语义判了什么、差在哪。
// 攒够分歧清单后，再按 affinity 的路子建样例库 + 向量近邻 + 评测门禁，才谈切生效。
//
// 硬约束：
//   · 判不出来就记 null，绝不猜（宁可漏记不可误记——误扣一次比漏扣十次伤）；
//   · 外部调用失败/超时一律吞掉，绝不连累消息流；
//   · 只判「这句话客观上发生了什么」，不判她该不该难过，也不写台词。

import fs from 'node:fs';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import path from 'node:path';
import { tierChat, JUDGE_TIER_DEFAULTS } from '../bailian-api.js';

export const EMOTION_SEMANTIC_DEFAULTS = Object.freeze({
  enabled: false,          // 总开关（接线后由 owner 打开）
  revoke: true,            // 否决权：语义说「没这事」就把词表那笔账撤掉（2026-11-28 转正）
  dailyBudget: 200,        // 每天最多判多少条（成本兜底）
  maxRows: 2000,           // 流水上限（行）
  maxConcurrent: 1,        // 同时在跑的判定数
  sampleEvery: 10,         // 无词表事件的消息每 N 条抽 1 条（量漏记）
  minConfidence: 0.6,      // 低于这个置信度视为「没判出来」，不记账（宁可漏记）
  llmModel: 'qwen-plus',
  llmMaxTokens: 500,
  llmTimeoutMs: 12000,
  // 2026-12-15：多判取多数（社区结论见 judge() 处注释）。1=单判；2~3=多数票。
  multiJudge: 3
});

/** 语义裁定允许输出的事件类型（与 emotion-lib 的 EMOTION_EVENTS 对齐）。 */
export const JUDGEABLE_EVENTS = Object.freeze([
  'farewell',
  'abandon_cling_hard', 'abandon_cling', 'abandon_calm', 'abandon_detach',
  'dismissive', 'busy_dismiss', 'hurt_owner', 'attack', 'attack_dirty',
  'comfort', 'affection', 'laughter', 'worry', 'tease',
  'missed', 'remembered', 'apology', 'praise'
]);

/**
 * 允许被语义否决（撤销）的事件类型：**只有扣分类**。
 * 为什么不一视同仁：误判代价不对称——把「他答应了」听成敷衍，要赔她一整天的失落；
 * 而少记一次「她说喜欢我」，最多是少一点甜。加分方向宁可少记，不肯撤真。
 */
export const VETOABLE_EVENTS = Object.freeze([
  'abandon_cling_hard', 'abandon_cling', 'abandon_calm', 'abandon_detach',
  'dismissive', 'hurt_owner', 'attack', 'attack_dirty'
]);

const TARGETS = new Set(['her', 'other', 'unknown']);
const FRAMINGS = new Set(['serious', 'joke', 'roleplay', 'quote', 'plan', 'unknown']);
/**
 * 玩笑/角色扮演/引用/计划里的扣分类事件不成立（2026-12-02）。
 * LLM 输出「hurt_owner + framing=joke」的意思是「表面像伤到，但是玩梗」，不是确认这笔账。
 * 原实现只看事件类型是否出现，把 joke 当成语义确认 → 16:12「你从屏幕里出来啊」
 * 这种撒娇话照样记 hurt_owner(anger+12.7/sadness+11.4)，面板上就挂着「被老大说」。
 * 加分隔言语气不等于真发生；加分类事件（affection/laughter）不受影响。
 */
const NON_SERIOUS_FRAMINGS = new Set(['joke', 'roleplay', 'quote', 'plan']);

export function resolveEmotionSemanticConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.emotionShadow) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== undefined ? !!raw.enabled : EMOTION_SEMANTIC_DEFAULTS.enabled,
    revoke: raw.revoke !== undefined ? !!raw.revoke : EMOTION_SEMANTIC_DEFAULTS.revoke,
    dailyBudget: num(raw.dailyBudget, EMOTION_SEMANTIC_DEFAULTS.dailyBudget, 0, 5000),
    maxRows: num(raw.maxRows, EMOTION_SEMANTIC_DEFAULTS.maxRows, 100, 20000),
    maxConcurrent: num(raw.maxConcurrent, EMOTION_SEMANTIC_DEFAULTS.maxConcurrent, 1, 4),
    sampleEvery: num(raw.sampleEvery, EMOTION_SEMANTIC_DEFAULTS.sampleEvery, 1, 100),
    minConfidence: num(raw.minConfidence, EMOTION_SEMANTIC_DEFAULTS.minConfidence, 0, 1),
    llmModel: String(raw.llmModel || EMOTION_SEMANTIC_DEFAULTS.llmModel),
    llmMaxTokens: num(raw.llmMaxTokens, EMOTION_SEMANTIC_DEFAULTS.llmMaxTokens, 100, 4000),
    llmTimeoutMs: num(raw.llmTimeoutMs, EMOTION_SEMANTIC_DEFAULTS.llmTimeoutMs, 1000, 60000),
    multiJudge: num(raw.multiJudge, EMOTION_SEMANTIC_DEFAULTS.multiJudge, 1, 5),
    // 2026-12-13：判官不再钉死百炼。档位链按「能力够、够快」排，应用层逐个试，
    // 空正文/非 JSON/429 都算这档不合格换下一档，最后一档是百炼便宜档保底。
    judgeTiers: Array.isArray(raw.judgeTiers) && raw.judgeTiers.length
      ? raw.judgeTiers
        .filter((t) => t && t.provider && t.model)
        .map((t) => ({ provider: String(t.provider), model: String(t.model) }))
      : JUDGE_TIER_DEFAULTS
  };
}

const LLM_SYSTEM = [
  '你是聊天记录的「情绪事件裁判」。你只判断【这句话客观上发生了什么事件】，',
  '不判断角色该不该难过，也不写台词。角色叫「小鲸鱼」，下面简称「她」。',
  '',
  '输出严格 JSON，不要解释、不要代码块：',
  '{"events":[{"type":"候选里的类型","target":"her|other|unknown","framing":"serious|joke|roleplay|quote|plan|unknown","confidence":0.0,"reason":"不超过20字"}],"missed":[]}',
  '',
  '判定规矩：',
  '1. abandon（不要你了/走了/离开了）：只有「明确且认真地说要结束关系或离开她，且这句是冲她说的」才成立。',
  '   日常安排、未来计划（12月1回家、点外卖、考完公）、句首口头禅「算了」、玩笑、角色扮演、引用别人的话，都不算。',
  '2. dismissive（被敷衍）：只有「她刚说完/问完，对方明显没接话、只给纯填充词，且她上一句不是嘱咐/请求」才成立。',
  '   对嘱咐回「好/行/可以/收到」是照做，不是敷衍；对问句回一个短答案也不是敷衍。',
  '   这类情况即使你觉得语气淡，也必须判 dismissive 不成立（confidence ≤0.3）。',
  '3. 群里的话必须明确指向她；没指向就 target=other/unknown，事件不成立。',
  '4. 判不出来就 confidence 给 0.3~0.5；宁可漏判不可误判。',
  '5. events 只能出现「词表候选」里的类型；候选之外的明显事件放进 missed（没有就空数组）。',
  '6. framing 说明这句话的性质：serious 认真 / joke 玩笑 / roleplay 角色扮演 / quote 引用 / plan 生活计划 / unknown 看不出。',
  '7. framing=joke/roleplay/quote/plan 时，扣分类事件（hurt_owner/attack/attack_dirty/abandon_*/dismissive/busy_dismiss）即使表面像，**也不要**放进 events——那是玩梗不是真发生；放 confidence ≤0.3 或 missed。加分类（affection/laughter/praise/comfort）不受此限。'
].join('\n');

/**
 * 独立判定用的系统提示（2026-12-11）。
 *
 * 为什么单开一套：vet 版是「词表先定罪、语义再复核」，模型被候选框死，只会删不会加；
 * 再加上 normalizeEvent 误用 cands（空数组），抽样路径下任何事件都被丢——
 * 这就是 2000 条流水里 missing 恒为 0 的根因（只看误记，看不到漏记）。
 *
 * 依据（社区）：
 * · LREC 2026《Appraisal Theory-Informed Emotion Prediction》：三段式（预期推断→违背→情绪转变），
 *   结论是「预期构建」才是准确率的来源；单独的违背线索反而掉 1~3%，会引发误归因。
 *   所以这里先让她写出 expectation，再看这一条落没落在里面，而不是直接问「哪里违背了」。
 * · Regan et al. 2024 情绪回路：情绪来自「记忆里攒出来的常规」与当下事件的比对，不是事件本身。
 * · PAIR（arXiv 2609.16344）：五段认知评估链（情境→目标与预期→违背→评估维度→整合）
 *   在单一事件场景平均排名第一；脚手架要匹配事件复杂度，别给简单事套复杂推理。
 */
const LLM_SYSTEM_INDEPENDENT = [
  '你是「小鲸鱼」的读心人。你不知道任何词表结论，只看几条聊天，判断这件事在她心里算不算一件事。',
  '她有自己的脾气，不是客服；她对人有一套自己的以为，多数时候现实就落在她的以为里。',
  '',
  '先在心里走一遍（不要把过程写出来）：',
  '① 这几条在聊什么，她刚说了什么；',
  '② 这条是不是冲着她说的：回她的话、@她、用「你」指着她说、说只有她对得上的事（她刚提的软件、图、梗、她说的话）都算冲她说。',
  '   出现「你」「你们」基本就是冲她说；输入里给的【指向她】只是提示，文本明显冲她说的以文本为准，别照抄那个「否」。',
  '   反过来也要看清：他 @ 的是别人、或者在跟别人对话（问对方的事、回对方上一句），那就是别人的事，不是冲她说——',
  '   群里的话别都揽到她身上，她只是旁边听着的那个；这种情况 expectation 写「她本来没有明确预期，这条只是群里的闲聊」。',
  '   还要分清「他在说自己」：他在介绍自己、讲自己的事、给自己认领身份（比如「头像那只鲸鱼就是我」），是他在说他自己，',
  '   哪怕她上一句刚好在聊这个话题，也不是冲她说。',
  '   对称的一半：他 @ 的是别人、或者叫的是别的群友的名字（衣衣、小黛、白衣），这条就是在跟那个人说；',
  '   但他贴着刚才她的话往下接、用「你…」「你赔」「你的锅」这种第二人称，又没叫别人名字，多半就是在跟她说，别把这种也推成别人的事。',
  '③ 按你对这个人的了解，他这一句——她大概会以为什么（一句话，写进 expectation）。',
  '   写的是"跟这个人相处的常识预期"（他大概会顺着接、会损两句、会继续聊），不是她最想要的样子——',
  '   把 expectation 写成理想态，后面的 deviation 就永远只能往差里偏。',
  '   expectation 必须跟【本条】对得上：本条只喊了个人名、或只是几句招呼，就写「没有明确预期」，不要另编一段他没说过的话。',
  '   冲她说的话，她心里一定有个底子（他大概会夸、会损、会顺着问下去），哪怕很淡也有；',
  '   只有纯旁听别人聊天（directed=false）才允许写「她本来没有明确预期，这条只是群里的闲聊」，别用这句话替自己省事；',
  '④ 这一条是落在她的以为里，还是偏出去了（deviation）。',
  '   她的以为是个区间，不是一个点：他语气差一点、话少一点、没夸到位，都还在这个区间里，那就是「符合」。',
  '   只有明显出了区间才算违背；比她想的更好同样是违背，写「比预期好」，别只盯着坏的。',
  '   日常对话绝大多数是「符合」——如果十条里有八条你都写「比预期差」，说明你把她的以为写得太理想了，回头改 expectation。',
  '⑤ 偏出去的话，是什么事、什么性质（events）；落在以为里就 events=[]。',
  '   但「符合」不等于没反应：他夸她、损她两句、拿她开玩笑，就算在意料之中，也各记一条淡的（这正是日常相处里会起的小波纹）。',
  '   别把中性的闲聊（说天气、说别人）硬记成事件——那才是乱记。',
  '',
  '输出严格 JSON，不要解释、不要代码块：',
  '{"directed":true,"temper":"used|compared|ignored|none","expectation":"她本来以为…","deviation":"符合|比预期好|比预期差|意外","events":[{"type":"类型","target":"her|other|unknown","framing":"serious|joke|roleplay|quote|plan|unknown","temper":"used|compared|ignored|none","confidence":0.0,"reason":"不超过20字"}],"missed":[]}',
  '',
  '规矩：',
  `1. events 只能从这些类型里选：${JUDGEABLE_EVENTS.join('/')}。`,
  '2. deviation=符合 时，events 必须是空数组——没偏出去就没有情绪，这是大多数时候的样子，不用硬找。',
  '3. expectation 只写「她本来以为什么」，不写她后来的应对。「没往心里去」「没当回事」这类结论不许出现在 expectation 里——',
  '   那是她的反应，不是她的预期，写进去整段判断就空了。',
  '4. 确实偏了但她没接住（没回、放过去了），events 给空数组，deviation 照样写偏；',
  '   心里动了一下——哪怕轻轻一下（暖、酸、烦、想笑）——就按事件记，别用「没当回事」替自己省事。',
  '5. 不是冲她说的时候：群里没点名的闲聊 target=other/unknown，事件不成立。',
  '6. 玩笑/角色扮演/引用/生活计划里的扣分类事件不算真发生（framing 标清，confidence ≤0.3）。',
  '7. 判不出来就 confidence 给 0.3~0.5；宁可漏判不可误判。',
  '8. temper 标的是这件事的底子：把她当工具使唤(used)、拿她跟别人比(compared)、她认真问了没人接(ignored)；',
  '   不是这三种就写 none。events 里每个事件也可以单独标；实在套不上任何事件类型、但确实是这三种之一，就把 temper 写在顶层。'
].join('\n');

function normText(v, max = 300) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 拼判定输入：把「谁、上一条、她上一句、候选」都摆出来，模型才判得动指向与语境。 */
export function buildEmotionJudgeInput({ text = '', prev = [], selfPrevText = '', sender = '', isOwner = false, isGroup = false, directedAtSelf = false, candidates = [] } = {}) {
  const lines = [];
  lines.push(`【对方】${sender || '对方'}${isOwner ? '（老大）' : ''}${isGroup ? '（群聊）' : '（私聊）'}`);
  if (selfPrevText) lines.push(`【她上一句】${normText(selfPrevText, 160)}`);
  const ps = (Array.isArray(prev) ? prev : []).slice(-2);
  for (let i = ps.length - 1; i >= 0; i -= 1) {
    const p = ps[i];
    if (!p) continue;
    lines.push(`【对方前一条】${normText(p.text || p.plain, 160)}`);
  }
  lines.push(`【本条】${normText(text)}`);
  lines.push(`【指向她】${directedAtSelf ? '是' : '否/未点名'}`);
  lines.push(`【词表候选】${(Array.isArray(candidates) ? candidates : []).join(', ') || '无（只找明显漏记）'}`);
  return lines.join('\n');
}

/** 独立判定的输入：不给候选，只给她的底子 + 上下文 + 本条。 */
export function buildIndependentJudgeInput({ text = '', prev = [], selfPrevText = '', sender = '', isOwner = false, isGroup = false, directedAtSelf = false, exclusiveRef = false, norm = '' } = {}) {
  const lines = [];
  lines.push(`【对方】${sender || '对方'}${isOwner ? '（老大）' : ''}${isGroup ? '（群聊）' : '（私聊）'}`);
  lines.push('【她是谁】小吉，QQ 昵称「白米饭味小鲸鱼」；群里 @ 这两个名字、或者直接叫名字，都是冲她说。');
  if (norm) lines.push(`【她的底子】${normText(norm, 120)}`);
  if (exclusiveRef) lines.push('【指涉】这条提到她的形象或昵称（小鲸鱼、白围裙、白米饭），属于冲她说的专属指涉。');
  if (selfPrevText) lines.push(`【她上一句】${normText(selfPrevText, 160)}`);
  const ps = (Array.isArray(prev) ? prev : []).slice(-2);
  for (let i = ps.length - 1; i >= 0; i -= 1) {
    const p = ps[i];
    if (!p) continue;
    lines.push(`【对方前一条】${normText(p.text || p.plain, 160)}`);
  }
  lines.push(`【本条】${normText(text)}`);
  lines.push(`【指向她】${directedAtSelf ? '是' : '否/未点名'}`);
  return lines.join('\n');
}

const HER_NICK = /小吉|白米饭味小鲸鱼|鲸鱼娘/;
let PEER_CACHE = { at: 0, names: [] };
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 群友名单：从影子流水反推（零维护），用于「他喊的是别人」这类结构判断。 */
function loadPeerNames() {
  const now = Date.now();
  if (PEER_CACHE.names.length && now - PEER_CACHE.at < 10 * 60 * 1000) return PEER_CACHE.names;
  try {
    const f = path.join(process.cwd(), 'state', 'emotion-semantic-shadow.jsonl');
    const lines = fs.readFileSync(f, 'utf8').trim().split('\n').slice(-800);
    const set = new Set();
    for (const l of lines) {
      try {
        const s = String(JSON.parse(l)?.sender || '');
        if (s && s.length >= 2 && !HER_NICK.test(s)) set.add(s);
      } catch { /* 坏行跳过 */ }
    }
    PEER_CACHE = { at: now, names: [...set].slice(0, 40) };
  } catch { PEER_CACHE = { at: now, names: [] }; }
  return PEER_CACHE.names;
}

/** 这条是不是在喊别人：@别人、开头叫别人的名字（含单字简称，如「衣，」）。 */
function peerCallOf(text, peers) {
  const t = String(text || '');
  const head = t.slice(0, 80);
  for (const n of peers) {
    if (new RegExp('@\\s*' + escapeRe(n)).test(t)) return n;
    if (new RegExp(escapeRe(n) + '\\s*[，,、：:]').test(head)) return n;
    const c = n.slice(0, 1);
    if (c.length === 1 && new RegExp(escapeRe(c) + '\\s*[，,]').test(head)) return n;
  }
  return null;
}

function parseJudgeJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

const TEMPERS = new Set(['used', 'compared', 'ignored']);

function normalizeEvent(e, allowed) {
  const type = String(e?.type || '');
  if (!allowed.has(type)) return null;
  const target = TARGETS.has(String(e?.target)) ? String(e.target) : 'unknown';
  const framing = FRAMINGS.has(String(e?.framing)) ? String(e.framing) : 'unknown';
  const confidence = Number.isFinite(Number(e?.confidence)) ? Math.max(0, Math.min(1, Number(e.confidence))) : 0;
  // 脾气幅度层（2026-12-15）：底子标记随事件一起往下走，开关关时无副作用。
  const temper = TEMPERS.has(String(e?.temper)) ? String(e.temper) : '';
  return { type, target, framing, confidence, temper, reason: normText(e?.reason, 60) };
}

/**
 * 多判聚合（2026-12-15）。
 *
 * 依据（社区）：同一句重判结论会翻。Coin Flip Judge（arXiv 2606.13685）实测 pairwise 判决
 * 平均 13.6% 翻盘、28% 的题超过 20%；温度设 0 只是减少而没消除（arXiv 2610.12083、2510.27106）。
 * 收敛办法是重复采样 + 多数票；成本研究（arXiv 2604.13717）显示 k=3 左右性价比最高
 * （+13.5pp 准确率、约 1.3× 成本），且「判据入提示」几乎零成本，所以这里只做多数票，
 * 不升模型。指向性用布尔多数；事件要至少 half+1 次都判出来才算数（宁可漏记）。
 */
function mergeVerdicts(list) {
  const votes = list.map((j) => (typeof j.directed === 'boolean' ? j.directed : null)).filter((v) => v !== null);
  let directed = null;
  if (votes.length) {
    const yes = votes.filter(Boolean).length;
    directed = yes * 2 > votes.length ? true : (yes * 2 === votes.length ? null : false);
  }
  const need = Math.floor(list.length / 2) + 1;
  const tally = new Map();
  for (const j of list) {
    for (const e of (Array.isArray(j.events) ? j.events : [])) {
      const k = `${e?.type}|${e?.target}`;
      const cur = tally.get(k) || { e, n: 0 };
      cur.n += 1;
      if (Number(e?.confidence) > Number(cur.e?.confidence ?? 0)) cur.e = e;
      tally.set(k, cur);
    }
  }
  const events = [...tally.values()].filter((x) => x.n >= need).map((x) => x.e);
  const base = list.find((j) => j.directed === directed) || list[0];
  let deviation = String(base?.deviation || '');
  if (deviation === '符合' && events.length) {
    deviation = list.map((j) => String(j.deviation)).find((d) => ['比预期好', '比预期差', '意外'].includes(d)) || '意外';
  }
  return { ...base, directed, events, deviation };
}

export function createEmotionSemanticJudge({ config = {}, log = () => {} } = {}) {
  const scfg = resolveEmotionSemanticConfig({ socialV2: { emotionShadow: config } });

  return {
    get config() { return { ...scfg }; },
    /**
     * 复核一条消息。
     * @returns {Promise<{events:Array, missed:Array, method:string}>} 永远 resolve，不抛
     */
    async judge({ text = '', prev = [], selfPrevText = '', sender = '', isOwner = false, isGroup = false, directedAtSelf = false, candidates = [], mode = 'vet', norm = '' } = {}) {
      const independent = mode === 'independent';
      const cands = Array.from(new Set((Array.isArray(candidates) ? candidates : []).filter((c) => JUDGEABLE_EVENTS.includes(c))));
      const allowed = new Set([...cands, ...JUDGEABLE_EVENTS]);
      const input = independent
        ? buildIndependentJudgeInput({ text, prev, selfPrevText, sender, isOwner, isGroup, directedAtSelf, exclusiveRef: /小鲸鱼|鲸鱼娘|白米饭|蓝毛|白围裙/.test(text), norm })
        : buildEmotionJudgeInput({ text, prev, selfPrevText, sender, isOwner, isGroup, directedAtSelf, candidates: cands });
      try {
        const runsNeeded = independent ? Math.max(1, scfg.multiJudge) : 1;
        const picked = [];
        for (let i = 0; i < runsNeeded; i += 1) {
          // 早停：已经 2 票且指向一致，就不用再花第三次调用。
          if (picked.length >= 2 && !picked.some((x) => x.directed !== picked[0].directed)) break;
          const res = await tierChat({
            tiers: scfg.judgeTiers,
            system: independent ? LLM_SYSTEM_INDEPENDENT : LLM_SYSTEM,
            prompt: input,
            maxTokens: scfg.llmMaxTokens,
            temperature: 0,
            timeoutMs: scfg.llmTimeoutMs,
            requireJson: true,
            log
          });
          const one = parseJudgeJson(res?.text);
          if (one) picked.push(one);
          else if (!picked.length) return { events: [], uncertain: [], missed: [], method: 'unparsed' };
        }
        if (!picked.length) return { events: [], uncertain: [], missed: [], method: 'unparsed' };
        const j = picked.length === 1 ? picked[0] : mergeVerdicts(picked);
        // 2026-12-11 修：原实现固定用 new Set(cands) 归一化。抽样路径 cands 恒为空，
        // 于是模型判出来的事件全被当成「不在候选里」丢掉，missing 又依赖模型主动填 missed
        // （prompt 还要求 events 只能填候选类型）→ 2000 条流水 missing 恒为 0，只剩「删」没有「加」。
        const parsed = (Array.isArray(j.events) ? j.events : [])
          .map((e) => normalizeEvent(e, independent ? allowed : new Set(cands)))
          .filter(Boolean);
        // 灰区不记账：置信度不够的事件只留证，不算「语义确认」。
        // 玩梗/角色扮演/引用/计划里的扣分类事件同样不算确认（2026-12-02）：
        // judgeMessage 靠 events 里有没有这个 type 决定 keep/drop，joke+hurt_owner
        // 若照进 events 就变成「语义认了」，撤销永远不触发——必须在这一层挡掉。
        const events = parsed.filter((e) => e.confidence >= scfg.minConfidence
          && !(NON_SERIOUS_FRAMINGS.has(e.framing) && VETOABLE_EVENTS.includes(e.type)));
        const uncertain = parsed.filter((e) => e.confidence < scfg.minConfidence);
        const missing = (Array.isArray(j.missed) ? j.missed : [])
          .map((e) => normalizeEvent(e, allowed))
          .filter((e) => e && !cands.includes(e.type) && e.confidence >= scfg.minConfidence);
        const expectation = independent ? normText(j.expectation, 60) : '';
        // 「没往心里去」是她的反应，不是她的预期（2026-12-11）：规矩里写了不许，模型仍会漏一句，
        // 这里代码兜一层，把这类结论性尾巴从 expectation 里摘掉，别让它变成「默认没事」的万能答案。
        const expectationClean = expectation.replace(/[，,；;]\s*[^，,；;。]*?(?:没往心里去|没当回事|没在意|不当回事|没往心里去)[^，,；;。]*/g, '').replace(/[，,；;]\s*$/u, '');
        const deviation = independent && ['符合', '比预期好', '比预期差', '意外'].includes(String(j.deviation))
          ? String(j.deviation) : '';
        // 自洽：说了「符合」，就不许再冒出事件（模型偶尔两种话都写）。
        const finalEvents = (independent && deviation === '符合') ? [] : events;
        // 指向性：模型自己判的一遍（2026-12-11）。directedAtSelf 由「@/回她话」算出来，
        // 漏判（她说过的软件被追问、被用「你」指）是抽检 20 条里最主要的错源，留字段好回头统计。
        const directed = independent ? (typeof j.directed === 'boolean' ? j.directed : null) : null;
        // 2026-12-13：模型会把「@别人」的对话当成冲她说（R2 抽检 3/20 条这样误判）。
        // 确定性兜一层：本条以 @ 别人开头、又没提她的名字，就是别人的事，不认模型的 true。
        const t0 = String(text || '');
        // 2026-12-15 晚：这几条结构否决只对群聊成立。私聊里对面就是老大在跟她说话，
        // 出现「你看人家大肥鱼，学学人家」是拿别人跟她比（恰恰最扎人），不是别人的事；
        // 一句「哦」接在她认真提问后面就是敷衍，也不能因为「字数太少＝喊人」被否掉。
        const atOther = isGroup && /^\s*@\s*\S+/.test(t0) && !/^\s*@\s*(小吉|白米饭味小鲸鱼)/.test(t0);
        const herNamed = /小吉|白米饭味小鲸鱼|鲸鱼娘|小鲸鱼/.test(t0);
        // 2026-12-15：他叫的是别人的名字（衣衣、小黛、白衣…），哪怕内容在聊她、哪怕句子里有「你」，
        // 也是在跟那个人说。名单从影子流水反推，零维护。
        const peerHit = (independent && isGroup) ? peerCallOf(t0, loadPeerNames()) : null;
        // 2026-12-14（社区结论：点名/专属指涉这类结构信号比让模型自由判断更稳）：
        // 提到她的形象或昵称，就是冲她说，除非本条是 @ 别人。
        // 2026-12-16：这个信号还没接进 directedFinal（留作后续用），先按下划线约定不触发 no-unused-vars。
        const _exclus = /小鲸鱼|鲸鱼娘|白米饭|蓝毛|白围裙|围裙上的/.test(t0);
        const directedFinal = (herNamed && !atOther && !peerHit) ? true : ((atOther || peerHit) ? false : directed);
        // 2026-12-14（R3 抽检）：①只有「@某人」没正文＝喊人，不拿上下文编动机；②非指向她的事件不该挂 her。
        const core = t0
          .replace(/@\s*\S+/g, '')
          .replace(/\[[^\]]*\]|［[^］]*］|\([^)]*\)|（[^）]*）/g, '')
          .replace(/[\s，。！？、,.!?~～…]+/g, '');
        const bareCall = core.length < 4;
        let dirOut = (bareCall && !herNamed && isGroup) ? false : directedFinal;
        let evOut = finalEvents;
        if (dirOut === false) evOut = finalEvents.filter((e) => e && e.target !== 'her');
        // 脾气事件补挂（2026-12-15）：被比较、被使唤这两类没有专属事件类型（JUDGEABLE_EVENTS 里没有），
        // 判定说偏了、events 却为空时，按底子补一笔：compared/used → 被伤到；ignored → 敷衍。
        // 关掉的方法：config 里 emotionShadow.synthTemper=false。
        const topTemper = TEMPERS.has(String(j.temper)) ? String(j.temper) : '';
        if (independent && dirOut === true && !evOut.length && topTemper && deviation && deviation !== '符合'
          && scfg.synthTemper !== false) {
          evOut = [{
            type: topTemper === 'ignored' ? 'dismissive' : 'hurt_owner',
            target: 'her',
            framing: 'serious',
            confidence: 0.6,
            temper: topTemper,
            reason: `底子：${topTemper}`
          }];
        }
        // 短答接问句＝敷衍（2026-12-15，社区依据）：HERALD（arXiv 2106.00162）把
        // 「Yeah / uh / I don't know / Probably」这类非正面短答当成脱钩线索，并且要求
        // 「后面没有补充内容」才敢标，避免误伤「No. Have you?」这种还在接话的。
        // 这里落成结构判据：她上一句是问句/请求 + 本条只有填充词 + 判定说偏了 → 记敷衍。
        // 结构证据优先，不吃多数票那一刀（模型三票里只一票认，也不再漏掉）。
        // 私聊里只有她和老大两个人（2026-12-15）：任何一句都是冲着对方说的，
        // 包括「你看人家衣衣多会说话」这种拿别人当参照的话——参照的是别人的好，
        // 落的还是她身上。指向在这一层直接定成 true，不让模型去猜（猜一次就会漏一次）。
        if (!isGroup && isOwner) dirOut = true;
        const fillerOnly = core.length <= 6
          && /^(哦|嗯|啊|呵|算了|随便|不知道|可能吧|随你|你决定|是吗|行吧|都可以|好|行|忙|ok|okay)/iu.test(core)
          && !/呀|啦|嘛|哈|呐/u.test(core);
        const sheAsked = /[?？]|吗|呢|几点|怎么|为什么|要不要|能不能|好不好/.test(String(selfPrevText || ''));
        // 她刚问完，回一句干巴巴的填充词就是敷衍——这跟它"在不在预期里"没关系，
        // 预期里也可能被敷衍（HERALD：非正面短答且无补充内容＝脱钩线索）。
        if (independent && dirOut !== false && fillerOnly && sheAsked
          && deviation && deviation !== '比预期好' && !evOut.some((e) => e && e.type === 'dismissive')) {
          evOut = [...evOut, {
            type: 'dismissive',
            target: 'her',
            framing: 'serious',
            confidence: 0.7,
            temper: 'ignored',
            reason: '短答接问句'
          }];
        }
        // 拿她跟别人比不是「逗着玩」（2026-12-15 实测）：模型会判成 tease，结果涨玩心涨开心，
        // 把最扎人的那句记成乐子。comparison 一律按被伤到记，tease 删掉。
        if (independent && dirOut === true && topTemper === 'compared') {
          const kept = evOut.filter((e) => e && e.type !== 'tease');
          if (!kept.some((e) => e.type === 'hurt_owner')) {
            kept.push({ type: 'hurt_owner', target: 'her', framing: 'serious', confidence: 0.6, temper: 'compared', reason: '拿她跟别人比' });
          }
          evOut = kept;
        }
        // 「符合预期」不等于没反应（OCC：符合也有 Satisfaction 这类淡情绪）。
        // 模型倾向把落在预期里的夸奖/玩笑判成「没事发生」，结果她只在被扎时才有波动——
        // 这里用确定性的词面兜底：冲她说的夸/损，就算在预期内也记一条淡的（confidence 0.5）。
        if (independent && dirOut === true && evOut.length === 0 && deviation !== '比预期差') {
          const t = String(text || '');
          if (/(真乖|厉害|好看|好棒|不错|真香|聪明|乖|牛|靠谱|比上次好)/.test(t)) {
            evOut = [{ type: 'praise', target: 'her', framing: 'serious', confidence: 0.5, reason: '在意料里的一记夸' }];
          } else if (/(笨|欠|胖|傻|丑|废|烦人|讨厌)/.test(t)) {
            evOut = [{ type: 'tease', target: 'her', framing: 'joke', confidence: 0.5, reason: '在意料里的两句损' }];
          }
        }
        const expectFinal = (dirOut === false && !/没有明确预期/.test(expectationClean))
          ? '她本来没有明确预期，这条只是群里的闲聊'
          : expectationClean;
        return { events: evOut, uncertain, missed: missing, method: 'llm', expectation: expectFinal, deviation, directed: dirOut };
      } catch (error) {
        log(`[情绪·语义] 判定失败（不影响消息流）：${error?.message ?? error}`);
        return { events: [], uncertain: [], missed: [], method: 'error' };
      }
    }
  };
}

const todayKey = (ts = Date.now()) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * 情绪事件语义复核（2026-11-27 建，2026-11-28 拿到否决权）。
 *
 * 影子模式那半天证明了两件事：①它判得比词表准（「先不聊了」它判无事件）；②光记录不改账
 * 等于白判——面板上照样挂着「舍不得」，她的心情照样被 -48 拖一天。
 * 现在：`revoke:true` 时，词表命中而语义否掉的那一笔会通过 onVeto 回调被撤销（原有记录不删，留证）。
 *
 * @param {object} p
 * @param {string} p.stateDir
 * @param {() => object} [p.getConfig]
 * @param {(msg:string)=>void} [p.log]
 * @param {(v:object)=>void} [p.onVeto] 否决回调：收到 {key,qq,drop,kept,text,reason,...} 时撤销记账
 * @param {object} [p.judge] 注入判定器（测试用；默认走 bailian）
 */
export function createEmotionShadow({ stateDir, getConfig = null, log = () => {}, onVeto = null, judge = null } = {}) {
  const cfgOf = () => resolveEmotionSemanticConfig(getConfig ? getConfig() : {});
  const rowsFile = path.join(stateDir, 'emotion-semantic-shadow.jsonl');
  const stateFile = path.join(stateDir, 'emotion-semantic-shadow-state.json');
  const judgeImpl = judge || createEmotionSemanticJudge({ config: cfgOf(), log });

  let inFlight = 0;
  let counter = { date: todayKey(), used: 0, skipped: 0, errors: 0, calls: 0, sampled: 0 };
  try {
    if (fs.existsSync(stateFile)) {
      const j = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (j && j.date === counter.date) counter = { ...counter, ...j };
    }
  } catch { /* 状态坏了就当今天没用过预算 */ }

  function saveCounter() {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      atomicWriteTextSync(stateFile, JSON.stringify(counter, null, 2));
    } catch { }
  }

  function appendRow(row) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.appendFileSync(rowsFile, JSON.stringify(row) + '\n');
      if (counter.used % 50 === 0) {
        const maxRows = cfgOf().maxRows;
        const lines = fs.readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean);
        if (lines.length > maxRows) atomicWriteTextSync(rowsFile, lines.slice(-maxRows).join('\n') + '\n');
      }
    } catch { }
  }

  /**
   * 影子复核一条入站消息（不 await 也能安全调用）。
   * @param {object} p
   * @param {string[]} [p.ruleEvents] 词表检出的事件类型；空数组表示「词表认为没有事件」
   * @returns {Promise<void>} 永远 resolve，绝不抛
   */
  async function judgeMessage({ key = '', qq = '', sender = '', text = '', isOwner = false, isGroup = false, directedAtSelf = false, ruleEvents = [], prev = [], selfPrevText = '', ctx = null, norm = '' } = {}) {
    try {
      const scfg = cfgOf();
      if (!scfg.enabled) return;
      if (counter.date !== todayKey()) counter = { date: todayKey(), used: 0, skipped: 0, errors: 0, calls: 0, sampled: 0 };
      counter.calls += 1; // 入口计数：区分「没接线」与「没流量」
      const rule = Array.from(new Set((Array.isArray(ruleEvents) ? ruleEvents : []).filter((t) => JUDGEABLE_EVENTS.includes(t))));
      // 无词表事件时按 sampleEvery 抽样，只为了量漏记，别把预算烧在正常闲聊上。
      // 无词表事件时抽样。2026-12-11 改：**冲她来的话全判**，不抽样。
      // 群里 84% 的发言不是冲她的（实测 2000 条里只有 15.9% 指向她），
      // 一刀切抽样会把最该看的样本稀释掉，剩下的全是「符合/无事」——花预算买噪声。
      if (!rule.length) {
        if (directedAtSelf) {
          counter.directed = (counter.directed || 0) + 1;
        } else {
          counter.sampled += 1;
          if (counter.sampled % Math.max(1, Math.round(scfg.sampleEvery)) !== 0) return;
        }
      }
      // 2026-12-12：额度只拦「抽样听闲话」，不拦「冲她说的」。今天 300 条在 16:xx 就打满，
      // 之后到她最活跃的晚间一条没采——拿噪声把真样本挤掉了。冲她来的量很小（今天 51 条），
      // 卡它们没有意义；真正该省的是旁听别人的闲聊。
      if (counter.used >= scfg.dailyBudget && !directedAtSelf) {
        counter.skipped += 1;
        if (counter.skipped % 20 === 1) { saveCounter(); log(`[情绪·语义] 今日预算用尽（${scfg.dailyBudget}），后续只计数不判定`); }
        return;
      }
      if (inFlight >= scfg.maxConcurrent) { counter.skipped += 1; return; }
      inFlight += 1;
      counter.used += 1;
      saveCounter();
      try {
        const verdict = await judgeImpl.judge({ text, prev, selfPrevText, sender, isOwner, isGroup, directedAtSelf, candidates: rule, mode: rule.length ? 'vet' : 'independent', norm });
        // 只有拿到有效裁定才落流水：接口失败/解析失败要算错误，不能伪装成「语义说没发生」，
        // 否则统计里的「误记候选」会被外部故障污染。
        if (verdict.method !== 'llm') { counter.errors += 1; return; }
        // 玩梗 framing 的扣分类事件不算语义确认（2026-12-02）：
        // judge 可能原样返回 hurt_owner+joke（尤其注入的判定器/旧模型），
        // 若照进 kept，撤销永远不触发。两层都挡：judge() 里挡一次，这里再挡一次。
        const confirmed = (verdict.events || []).filter((e) =>
          !(NON_SERIOUS_FRAMINGS.has(e?.framing) && VETOABLE_EVENTS.includes(e?.type)));
        const kept = confirmed.map((e) => e.type);
        const drop = rule.filter((t) => !kept.includes(t));
        const missing = verdict.missed.map((e) => e.type);
        const independent = !rule.length;
        appendRow({
          at: Date.now(),
          key: String(key || ''),
          sender: String(sender || ''),
          isOwner: !!isOwner,
          isGroup: !!isGroup,
          directedAtSelf: !!directedAtSelf,
          directed: typeof verdict.directed === 'boolean' ? verdict.directed : null,
          text: normText(text, 160),
          mode: independent ? 'independent' : 'vet',
          norm: independent ? normText(norm, 120) : '',
          expectation: verdict.expectation || '',
          deviation: verdict.deviation || '',
          rule,
          keep: kept,
          drop,
          missing,
          uncertain: verdict.uncertain || [],
          disagree: drop.length > 0 || missing.length > 0 || kept.length > 0,
          events: verdict.events,
          method: verdict.method,
          model: judgeImpl.config?.llmModel || '',
          vetoed: !!(drop.length && scfg.revoke && typeof onVeto === 'function')
        });
        // ── 否决权（2026-11-28）────────────────────────────────────────────
        // 词表记了、语义说「这话没这回事」→ 撤销那笔**扣分**。加分方向不动（宁可少记开心，
        // 不肯把「她以为被喜欢」记成假的），这是误判代价不对称的落地。
        const veto = drop.filter((t) => VETOABLE_EVENTS.includes(t));
        if (veto.length && scfg.revoke && typeof onVeto === 'function') {
          const reason = confirmed.length
            ? `语义判定为 ${confirmed.map((e) => e.type).join('/')}`
            : (verdict.events || []).some((e) => NON_SERIOUS_FRAMINGS.has(e?.framing) && VETOABLE_EVENTS.includes(e?.type))
              ? '语义判定为玩笑/扮演，扣分类事件不成立'
              : (verdict.uncertain || []).length
                ? '语义置信度不足，不算这一笔'
                : '语义判定这句话不成立';
          try {
            onVeto({
              key, qq, sender, text: normText(text, 160),
              isOwner: !!isOwner, isGroup: !!isGroup, directedAtSelf: !!directedAtSelf,
              drop: veto.slice(), kept: kept.slice(), reason, at: Date.now(),
              ctx: ctx || null
            });
          } catch (error) {
            log(`[情绪·语义] 撤销回调异常（账已记，未撤）：${error?.message ?? error}`);
          }
        }
      } finally {
        inFlight -= 1;
      }
    } catch (error) {
      counter.errors += 1;
      log(`[情绪·语义] 判定异常（不影响消息流）：${error?.message ?? error}`);
    }
  }

  /** 给控制台/统计脚本用：今日分布 + 分歧条数。 */
  function stats() {
    const today = todayKey();
    const scfg = cfgOf();
    const out = {
      enabled: scfg.enabled, revoke: scfg.revoke, today, calls: counter.calls, used: counter.used, skipped: counter.skipped,
      errors: counter.errors, budget: scfg.dailyBudget, vetoed: 0,
      rule: {}, drop: {}, missing: {}, disagree: 0, samples: []
    };
    try {
      if (!fs.existsSync(rowsFile)) return out;
      const lines = fs.readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean).slice(-800);
      for (const line of lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (todayKey(row.at) !== today) continue;
        for (const t of row.rule || []) out.rule[t] = (out.rule[t] || 0) + 1;
        for (const t of row.drop || []) out.drop[t] = (out.drop[t] || 0) + 1;
        for (const t of row.missing || []) out.missing[t] = (out.missing[t] || 0) + 1;
        if (row.disagree) {
          out.disagree += 1;
          if (row.vetoed) out.vetoed += 1;
          if (out.samples.length < 8) {
            out.samples.push({
              at: row.at, sender: row.sender, text: String(row.text || '').slice(0, 50),
              rule: row.rule, drop: row.drop, missing: row.missing,
              reason: (row.events || [])[0]?.reason || ''
            });
          }
        }
      }
    } catch { }
    return out;
  }

  return {
    get config() { return { ...cfgOf() }; },
    judgeMessage,
    stats,
    saveCounter
  };
}
