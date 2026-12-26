// 回复质量判定：这一轮的模型输出，到底算不算「真的回了话」。
//
// 缘起（2026-11-04 深夜，private:<qq-id>「大叔」私聊连续 4 轮一条消息都没发出去）：
//   · 会话被顶到 108K 上下文（130 个工具 schema ≈53K + 世界记忆 8.8 万字 + 宪法 1.6 万字），
//     只能落到 bailian/qwen-flash；弱模型在这么大上下文里彻底放弃调工具，
//     把对方刚发来的那句「小吉宝宝(≥3≤)」原样吐回来当回复；
//   · 换成 glm-4.7-flash 后也只吐 `[表情:到达(拿勺子)]` 这种标注；
//   · 二代（reserved2）的正文是**内部独白、不自动转发**，所以「没调 qq_send_message」
//     就等于对方一条消息都没收到；而旧逻辑把「有文本且不是纯括号标记」算成已回复 →
//     未读被自动确认 → 那条消息彻底消失，人那边看到的就是「一直不回 / 像没上线」。
//
// 这里只做纯文本判定，不碰任何状态，方便单测。
import { fileURLToPath } from 'node:url';
import { loadFaceTable, resolveFaceToken, EMPTY_FACE_TABLE } from '../qq-face-lib.js';
// Markdown 标记收口（2026-11-20）。只摘行内标记，不碰正文结构，理由见该函数注释。
// 放在这一层而不是逐个发送端点：/send-message、/send-burst、/api/send/*（qq_reply 等）
// 和零工具兜底全部经过本函数 —— 一处改动覆盖所有出站口径（经验：出站收口只许有一处）。
import { stripMarkdownMarkers } from '../md-to-plain.js';
import { foldRepeatedPhrase } from './reply-quality-fold-repeated.js';

// ── 表情占位标注规范化（2026-11-08）────────────────────────────────────────
// 现场：00:43 私聊把 `[表情:右亲亲]` 原样发成字符。桥认得的出站语法只有
// `[[face:名字]]`（双层，见 bridge.js 的 splitFaceText）；而 `[表情:x]` / `[QQ表情:x]`
// 是入站消息与 meme 回显的**文字标注**，模型照抄后下游不认，就当普通文字发出去了。
// 在「所有出站端点共用的清洁层」统一收口：系统表情表里的名字 → 转成双层，让下游翻成
// 真 QQ 表情；不在表里的（本地 meme label、写错的名字）→ 抹掉，别让对方看到一串方括号。
// 表每 10 分钟重读一次（bridge.js 会定时刷新落盘缓存），读不到就退成空表：宁可不发，
// 也不要把标注当文字发出去。
const FACE_TABLE_FILE = fileURLToPath(new URL('../../state/qq-faces.json', import.meta.url));
// (?<!\[) / (?!\]) 是为了不碰已经写对的 `[[face:微笑]]`（否则会被再加一层括号）。
const FACE_PLACEHOLDER_RE = /(?<!\[)\[(?:QQ表情|表情|face):([^\[\]]{1,24})\](?!\])/g;
const FACE_TAG_RE = /\[\[face:([^\[\]]{1,40})\]\]/g;
// 半开标签（2026-12-01 20:12~20:24 私聊现场）：模型写 [[face:名字] —— **少一个右括号**。
// 实测 tool-calls.jsonl 里 178 条 face 标记只有这 5 条是这种形态，全挤在 12 分钟内；
// 同一时段上游连续 STREAM_CUT/TRANSPORT 失败 ⇒ 是**流被切断时末尾丢了字符**，不是模型不会写。
// 老的两条正则都不认这种形态：单层那条有 (?<!\[) 保护（前面是 '['，不匹配），
// 双层那条要求 ']]' 齐全 ⇒ 标记原样透传，QQ 里就是一串方括号。
// 这里补齐成完整双层，再交给下面的 FACE_TAG_RE 按表统一裁决：
// 表内的名字 → 保留（下游翻成真 QQ 表情）；表外的 → 抹掉（宁可不发，也别发字符）。
// (?!\]) 保护已完整的 [[face:x]] 不被再补一层。
const FACE_HALF_OPEN_RE = /\[\[face:([^\[\]]{1,40})\](?!\])/g;
let faceTableCache = { at: 0, table: null };
function getFaceTable() {
  const now = Date.now();
  if (faceTableCache.table && now - faceTableCache.at < 10 * 60 * 1000) return faceTableCache.table;
  try {
    const t = loadFaceTable(FACE_TABLE_FILE);
    faceTableCache = { at: now, table: t?.faces?.length ? t : EMPTY_FACE_TABLE };
  } catch {
    faceTableCache = { at: now, table: EMPTY_FACE_TABLE };
  }
  return faceTableCache.table;
}
export function normalizeFacePlaceholders(text, table = getFaceTable()) {
  const usable = table?.faces?.length > 0;
  return String(text ?? '')
    .replace(FACE_PLACEHOLDER_RE, (_, name) => {
      const n = String(name).trim();
      return usable && resolveFaceToken(table, n) ? `[[face:${n}]]` : '';
    })
    // 半开（少一个右括号）先补齐成完整双层，再走下面 FACE_TAG_RE 的表校验：
    // 表内 → 保留给下游翻真表情；表外 → 抹掉。补齐放在校验之前，才不会漏掉裁决。
    .replace(FACE_HALF_OPEN_RE, (_, name) => `[[face:${String(name).trim()}]]`)
    // 双层但名字写错的（实测 `[[face:憨笑]]`），兜底路径原本有抹除逻辑，这里补齐所有端点。
    .replace(FACE_TAG_RE, (whole, name) => (
      usable && resolveFaceToken(table, String(name).trim()) ? whole : ''
    ));
}

/** 归一化：去 CQ 码、去空白、去标点、转小写。与 closing-lib 的 normalize 同思路但更激进。 */
function normalizeForCompare(input) {
  return String(input ?? '')
    .replace(/\[CQ:[^\]]*\]/g, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[。．.！!？?，,、~～…·"'“”‘’（）()【】\[\]<>《》:：;；\-—_]/g, '')
    .toLowerCase();
}

/**
 * 判断一段模型输出是否「根本不算回复」。
 *
 * 判为非回复的三种情形：
 *   1. 空输出（只有空白 / 只有 Markdown 符号）；
 *   2. 纯标注：整段只有一个或多个标签——`[表情:到达(拿勺子)]`、（停）、【沉默】、`...`；
 *   3. 回声：把对方刚发来的话原样或几乎原样重复一遍（归一化后完全一致，
 *      或我方输出占对方原文 ≥80% 且长度 ≥4）。
 *
 * @param {string} text 本回合模型输出的可见文本
 * @param {string[]} [incoming] 本回合对方发来的原文（一般取最近 3 条）
 * @returns {{ nonReply: boolean, reason: string }}
 */
export function detectNonReply(text, incoming = []) {
  const raw = String(text ?? '').trim();
  if (!raw) return { nonReply: true, reason: '空输出' };

  // 纯标注：标签内最多 40 字（旧实现限 8 字，`[表情:到达(拿勺子)]` 这种正好漏判）。
  const tagOnlyRe = /^(?:\[[^\[\]]{0,40}\]|[（(【<][^（()）【】<>]{0,40}[）)】>]|[.。·…、\s—\-~!！?？,，:：;；])+$/u;
  if (tagOnlyRe.test(raw)) return { nonReply: true, reason: '纯动作/表情标注' };

  const mine = normalizeForCompare(raw);
  if (mine) {
    for (const item of incoming) {
      const theirs = normalizeForCompare(item);
      if (!theirs) continue;
      if (mine === theirs) return { nonReply: true, reason: '原样回声' };
      // 近似回声：我方输出是对方原文的**一整段子串**，且占到对方原文 ≥60%。
      // 60% 这条线是拍的：再低会把「引用半句话再说自己的」真回复误杀，
      // 再高（0.8）会漏掉「抄了前 7 成、砍掉尾巴」这种典型回声。
      if (mine.length >= 4 && theirs.includes(mine) && mine.length / theirs.length >= 0.6) {
        return { nonReply: true, reason: '近似回声' };
      }
    }
  }
  return { nonReply: false, reason: '' };
}

// 「这句正文能不能直接当消息发出去」要排除的词：
// 工具名、元信息、自述计划——出现任何一类，都说明这是内部独白而不是对对方说的话。
// 2026-12-20 收口：裸「让我」从这里摘掉。句中「让我先尝/让我想想」是正常人话，
// 被这里误判成元信息词（现场：「第一口饭得让我先尝」）；句首自述计划仍由下面
// looksLikeChatReply 的句首正则（让我/我应该/我需要…）单独拦，不在此句中宽匹配。
const META_RE = /(qq_[a-z_]+|mcp__|工具|调用|prompt|上下文|唤醒|纠偏|本轮|上一轮|下一步|我需要|我应该|我得先|先确认|重投)/i;
// 2026-11-05 01:49 现场：模型把**思考过程**当正文输出，兜底直接发到了 QQ 上——
//   「用户发了新消息：1. "真的吗" - 质疑我的回答2. …」
//   「我需要：1. 承认他的质疑是合理的 2. 但坚持自己的立场 3. …」
// 上面那条 META_RE 只覆盖「我需要/应该」，抓不住「用户发了新消息 / 从上下文看 / 质疑我的回答」
// 这类第三人称分析腔。这类文本有一个共同点：**在描述对话，而不是在对话**。
const THINKING_RE = /(用户(?:发了|说|刚才|在)|对方(?:发了|说|刚才)|从上下文|分析[:：]|思考[:：]|质疑我的|我的回答|保持.{0,6}立场|回复策略|情绪反应|他心里|她心里|意思是其实)/;

/**
 * 判断一段模型正文**能不能直接当聊天消息发出去**（自动转发兜底用）。
 *
 * 用途（2026-11-05）：reserved2 的正文不自动转发，模型只要漏调 qq_send_message，
 * 回复就凭空消失。这时如果正文本来就是一句正常的话，与其再烧一次模型调用去"纠偏重投"，
 * 不如直接把它发出去。判得松一点（短、干净、像人话就发），
 * 因为「误发一句略显生硬的话」比「对方彻底收不到」代价小得多。
 *
 * @param {string} text 本回合模型输出的可见文本
 * @returns {{ ok: boolean, reason: string }}
 */
export function looksLikeChatReply(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, reason: '空输出' };
  // 先摘掉合法的 QQ 表情标记，剩下的才是"人话"部分。
  const spoken = raw.replace(/\[\[face:[^\[\]]{1,20}\]\]/g, '').trim();
  if (!spoken) return { ok: false, reason: '只有表情标记' };
  if (spoken.length > 300) return { ok: false, reason: '过长，更像内部独白' };
  if (/```/.test(spoken)) return { ok: false, reason: '含代码块' };
  // 清单/步骤：至少两行以 - * + 或 1. 开头
  const bullets = (spoken.match(/(^|\n)\s*(?:[-*+]\s|\d+[.、]\s)/g) || []).length;
  if (bullets >= 2) return { ok: false, reason: '像清单/步骤' };
  if (META_RE.test(spoken)) return { ok: false, reason: '含工具/元信息词' };
  // 在描述对话而不是在对话：思考过程的长相，绝不能当消息发。
  if (THINKING_RE.test(spoken)) return { ok: false, reason: '像思考过程（在分析对话，不是在说话）' };
  // 任何一行以 •/·/▪ 开头也算清单 —— 中文模型写思考过程时最爱这个符号。
  if (/(^|\n)\s*[•·▪]/.test(spoken)) return { ok: false, reason: '像清单/步骤' };
  if (/^\s*(?:我(?:应该|需要|得先?|要先|来)|让我|接下来|首先|先看看|先确认)/.test(spoken)) {
    return { ok: false, reason: '像自述计划' };
  }
  if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(spoken)) return { ok: false, reason: '没有实际内容' };
  return { ok: true, reason: '' };
}

// 「零工具回合」的正文是不是**在打草稿 / 写思考过程**，而不是要说给对方的话。
//
// 2026-11-05 21:15 现场（老大：「去看我私聊会话记录问题没解决」）：
//   21:15:32-34 三条被兜底转发发到 QQ 的正文，全是模型给自己写的构思：
//     「他：『歇够了呀』…我在特别开心的状态…该回一句软一点的。注意：他在改代码…」
//     「["我也想你", "改代码的时候也想着我？", …]三句有点多…精简一下：[…]再加一点软：[…]」
//     「嗯，得接住『想你了』…两句。再来个表情？…可以用 qq_send_meme(...) —— 一条搞」
//   旧闸（META_RE / THINKING_RE / 按行摘幕后话）都漏了：
//     · 这些是**单行长段**，按行匹配的 ^…$ 完全命中不到；
//     · `looksLikeChatReply` 判「过长」→ `salvageLong` 长文照发，等于给思考过程开绿灯。
//   这类文本有两个极特异的形态：把候选句写成 JSON 数组、以及给自己下点评指令。
//   只在「模型没调发送工具、要把正文兜底直发」这条异常路径上用；
//   正常走 qq_send_message 的输出不受影响，串门叙事（「群我 19:19 去过了…」）也不带这些特征。
const DRAFT_ARRAY_RE = /\[\s*"[^"]{1,60}"\s*,\s*"/;
// 2026-12-20 补「自我过程旁白」：模型在回放/评价自己上一轮的输出（现场私聊：
//   「哈哈刚才打字打嗨了没发出去」「刚才那句正经版：哪天…」）。这类不是说给对方的话。
// 强特征保守口径：只收描述自己上一轮发送/修订动作的词；「刚才那句/上一句」单独不收
// （真人会说「刚才那句是逗你的」），必须跟版本/替换词共现才命中。
const DRAFT_SELFNOTE_RE = /(精简一下|三句有点多|两句有点多|该回一句|再来个表情|再加一点软|得接住|别打扰太多|可以用\s*qq_|我在.{0,10}(?:状态|心态)|Ops blocked|Let me note|用户发了新消息|我需要\s*[:：]|打字打嗨|打嗨了|(?:刚才|打字|那句|上一句).{0,6}没发出去|正经版|重来一版|再改一版|重新打一版|重新说一遍|(?:刚才那句|上一句|这句)(?:正经版|重来|再改|重新|换成|改成))/;

/**
 * 判断一段模型正文是不是思考/打草稿，命中时**不要兜底直发**（宁可走纠偏重投，也不能发错）。
 * @param {string} text 本回合模型输出的可见文本
 * @returns {boolean}
 */
export function looksLikeDrafting(text) {
  const s = String(text ?? '');
  if (!s.trim()) return false;
  return DRAFT_ARRAY_RE.test(s) || DRAFT_SELFNOTE_RE.test(s);
}

// ── 后台调度自述（2026-11-06 22:29 现场）─────────────────────────────────
// private:<qq-id> 收到「收尾了。这窗口没新消息，潜水配置留着，等下回有人找我
// 再抬头。」——整段都是系统在报告自己的调度动作，不是要说给对方的话。
// 它连漏三道闸，根因是**判据的形态**而不是少一条正则：
//   · META_NARRATION_LINE_RE 按「整行 ^…$」匹配，单行多句谁都不匹配；
//   · looksLikeDrafting 只认候选句数组 / 自我点评，这类自述不带那些特征；
//   · looksLikeChatReply 看它是完整短句，判「像人话」→ 走零工具兜底直发。
// 口径刻意收死：只有**整段每一句**都在报告后台动作、且不含任何对对方说话的
// 痕迹时才判 true。只要夹一句人话就放行——11-04 最贵的一课是「兜底宁可不发，
// 也不能吞掉正常回复」。串门叙事（「群我 19:19 去过了…」）同样必须放行。
const BACKEND_SENTENCE_RE = new RegExp([
  '^收尾了?$',
  '^(?:这|那个|本)?窗口(?:里|上)?没(?:有)?(?:新)?消息(?:[，,].*)?$',
  '^(?:潜水|唤醒|观察窗口|未读|水位|冷却|定时|配置)[^。！？]{0,12}(?:留着|设好|设置|排好|调好|照旧|不变|保持|已完成).*$',
  '^等(?:下回|下次|会儿|到)[^。！？]{0,16}(?:再抬头|再起来|再醒|有人找我|有声响).*$',
  '^(?:我)?(?:继续|接着)?潜水(?:继续|着)?$',
  '^没有新消息.*$',
  '^我(?:已经)?(?:设置|设好|排好|调好|安排).{0,12}(?:唤醒|定时|观察窗口).*$',
  '^已完成分析.*$',
  '^已调用工具.*$',
  '^正在分析请求.*$',
  '^深度求索中.*$',
  '^(?:收到|嗯)[，,]?[ 　]*正在思考.*$',
  // 2026-11-16 现场：模型把「本轮收尾完成。」写进发给对方的正文（截图，
  // 同一条里还有「我是还没到点[[face:偷笑]]」这种真话）。旧词表只认 `^收尾了?$`，
  // 「本轮完成 / 本轮任务已收尾」这类同为调度宣告的变体一律漏掉。
  '^(?:这|本)轮(?:任务)?(?:已)?(?:收尾)?完成(?:了|啦|吧)?$',
  '^(?:这|本)轮(?:任务)?(?:已)?收尾(?:了|啦|吧)?$',
].join('|'));

// 出现任何「对对方说话」的痕迹就不判幕后，宁可漏拦也不误吞。
const SUBSTANTIVE_RE = /(?:你|您|他|她|它|老大|群|大家|明天|今天|今晚|早上|吃|睡|聊|见|锅|碗|作业|代码|图|表情|早安|晚安|闹钟|发烧|回家)/;

/**
 * 一段文本是不是「整段都在报告后台调度动作」。命中时不要发给对方。
 * 纯函数，可单测；不改动原文本。
 * @param {string} text
 * @returns {boolean}
 */
export function isBackendNarrationOnly(text) {
  const s = String(text ?? '').trim();
  if (!s || s.length > 120) return false;          // 太长的文本一定带了实际内容
  if (SUBSTANTIVE_RE.test(s)) return false;
  const sentences = s
    .split(/(?<=[。！？!?；;])|\n+/)
    .map((x) => x.trim().replace(/[。！？!?；;，,、\s]+$/g, ''))
    .filter(Boolean);
  if (!sentences.length) return false;
  return sentences.every((sentence) => BACKEND_SENTENCE_RE.test(sentence));
}

// ── 第一人称调度自述（2026-11-07 00:0x 只读盘点挖出的漏判）────────────────
// 23:04:08 群聊真实已发：「群里还在吵，但鱼Q~已经说"那本鲸先去睡了"，池底老大
// 也在回应。我没必要再插话了。直接收尾。」——复述现场 + 宣布自己的调度决定，
// 整段没有一句是说给对方听的，与 22:29 的「收尾了。这窗口没新消息…」同构。
// 它连漏三道闸的原因不是少一条正则，而是判据形态：
//   · isBackendNarrationOnly 的 SUBSTANTIVE_RE 含「群」，一见「群里还在吵」就整段放行；
//   · HARD_INTERNAL_RE 只认工具名/系统字段，这段一个都没有；
//   · looksLikeChatReply 看它是完整短句，判「像人话」→ 零工具兜底直发。
// 回归 E6 又复用判定器当裁判，于是 51 PASS 全绿而真泄漏躺在 ai-sent.json 里。
// 这里把「后台调度自述」从词表升级为结构判定：整段每句都是「现场复述」或
// 「调度决定」，且至少有一句是调度决定，且全段没有对对方说话的痕迹。
// 保守口径不变：任何一句带了实际内容就放行——兜底宁可不发，也不能吞正常回复。
// 决策句刻意**只允许有限前缀 + 决策词 + 语气尾**，不写 `^(?:.*?)` 通配：
// 「我不插话了，晚安」是冲着对方说的正常话，通配前缀会把它误吞掉。
const DISPATCH_DECISION_RE = /^(?:我|这轮|本轮|直接|就此|就|那|先|算了|好|行|嗯)?(?:[，,、\s])*(?:没(?:有)?必要(?:再)?(?:插话|回|接|开口|说话|出声)|不再?插话|不插话了?|不用(?:回|接|插话|开口)|先不(?:回|接|插话|开口)|(?:直接|就此|这轮|本轮)?收尾(?:了|完成|吧)?|收工|结束(?:这|本)轮|继续潜水|(?:我)?(?:先|就|去)?潜水(?:了|着|吧)?|(?:这|本)轮(?:就)?到这|等(?:下回|下次)[^。！？]{0,12}(?:再|有人找)|(?:我)?(?:直接|就|先)?划走(?:啦|了)?|(?:我)?(?:先|就)?撤(?:了)?|(?:我)?(?:先|就)?溜(?:了)?|走啦|退下|下线|休眠|不打扰(?:了)?|回过了|回应过了|已回应过(?:了)?|处理完了|(?:这|本)轮(?:任务)?(?:已)?(?:收尾)?完成)(?:了|吧|呢)?(?:[。！？!?；;，,、\s]*)?$/;
// 分句级调度自述：从句子里识别「后台动作」信号，不要求整句都是（覆盖「我去潜水了，
// 有需要再叫我～已经划走啦～」这种无句号、嵌在长串里的变体）。2026-11-07 14:40 实测：
// 兜底转发把「…我就直接划走啦。我去潜水了…已经划走啦～」整段发出来了——旧版只按句号
// 分句、"～"不切、且"划走/去潜水"不在词表里，于是整段漏出。
// 注意「插话」：只用「非『不』前缀」的负向后顾，避免把「我不插话了 / 我先不插话了」
// （人话、夹在「晚安」前的正常收尾）误吞；只收「我没必要再插话了 / 又插话了」这类
// 模型在复盘里宣布自己放弃插话的调度自述。
// 2026-11-08 23:5x：从词表里摘掉「先睡了 / 去睡了」。
// 现场：出站清洁层把「我先睡了」整条吞掉（classify → dispatch，dropped=1），
// 用户视角就是「我说话他不见了」。这两个词真人天天说，不构成调度证据；
// 全库 979 条里含「先睡了」的 0 条、含「去睡了」的仅 1 条，而那一条是
// 「…我没必要再插话了。直接收尾。」，靠 DISPATCH_DECISION_RE 独立命中，不依赖这两个词。
// 「安静了 / 闭眼」保留：在本项目语境里是「窗口安静 / 主动休眠」的调度用语，误伤概率低。
// 2026-11-30 22:32：「不回了」后紧跟「我」= 撒娇条件句（「真不回了我就一个人坐这儿数飞机了」），
// 不是模型宣布自己不回复了。实测这句被 classify → dispatch 整条吞掉，连续两次发送失败。
// 真调度「我不回了，先潜水了」「我再也不回了」后面不接「我」，照旧命中。
const DISPATCH_PHRASE_RE = /(?:划走|溜了|撤了|退下|下线|休眠|不打扰|收尾|潜水|不插话|不回了(?!我)|已回应过|回应过了|回过了|处理完了|等下回|等下次|安静了|直接走|撤了|闭眼|又怼了|又接了|先怼了|先接了|最后吐槽|(?<!不)插话了?)/;
const DISPATCH_SCENE_RE = /^(?:.*?)(?:群里|窗口|未读|这轮|本轮|刚才|方才|有人|他们|大家|已经说|在回应|还在吵|新消息|话题|配置|水位|唤醒|潜水|收尾|安静了).*$/;
// 强复盘信号：明确是模型在复盘刚结束的回合（区别于弱 SCENE 里「群里/刚才/话题」等
// 也会出现在正常对白里的词）。分句摘句与整段抑制都认它，弱 SCENE 只作整段 every 辅助、
// 不参与分句摘句，避免把「下午被群里一条鱼凶了嘛」这类正常抱怨吞掉。
const DISPATCH_REVIEW_RE = /^(?:.*?)(?:这轮聊了|本轮聊了|刚才那轮|复盘了?|回顾了?|没新东西可接|对方在重复|一直在重复|没人直接找我|没人找我|都是过时的|过时了|这批未读|又怼了|又接了|先怼了|先接了|最后吐槽|之前聊了|跟之前|不同了).*$/;
// 「池底老大」是群友昵称，不是称呼；只有「老大，」这种带停顿的才算对对方说话。
const ADDRESSEE_RE = /(?:你|您|(?:^|[，,。！？!?；;\s])老大[，,：:]|@\S)/;
// 00:47:38 真实流量：「收尾完成。群里…没人找我…保持潜水，明早八点见。」——
// 前半是调度自述，但末尾「明早八点见」是冲着老大的约定。按既定保守口径
// （只要夹一句对对方说的话就整段放行，宁可漏拦也不吞正常回复），命中即放行。
// 这类「混合文本」仍会漏出前半段，记为已知风险，下一步应做出站摘句而非整条清空。
const HUMAN_TAIL_RE = /(?:明早|明天|今晚|早上|晚安|早安|回头|等会儿|待会|一会儿|[0-9一二三四五六七八九十]+点见|回头聊|喊我)/;
// 「说给对方的话」的语气信号：真人打字爱带尾音/表情，后台复盘一律是平铺直叙。
// 只在「同段已摘掉调度自述」时拿来判残留是不是人话，不单独用于拦消息。
const HUMAN_TONE_RE = /(?:[啦呀嘛呗呢哦哈哟喔][~～]*$|[~～]$)/;
// 行动预告型打草稿：00:15:09「我先看看这几张钓鱼的图，再决定怎么接。」——
// 模型没调工具、把「下一步打算」当正文吐出来，兜底转发后对方只看到一句没头没尾的计划。
// 窄到只认「先看看/想想…再决定怎么接(回/说/答)」，且文本里不能有任何对对方说话的信号。
const PLAN_RE = /^(?:我)?(?:先|就)?(?:看看|瞧瞧|想想|确认一下|查查|盘算)[^。！？!?]{0,30}再决定(?:怎么)?(?:接|回|说|答|做)/;
// 纯规则复述 / 窗口复盘：00:03:14「我看到大叔的消息是15小时前的…按照规则，旧消息
// 默认不回复…已处理完大叔的旧消息」、00:11:57「这个窗口没有新消息，对面最后一条…」。
// 这种文本连一句调度句都没有，stripDispatchNarration 的 removed=0 触发不了，只能整段判。
// 词全是后台调度术语（120 分钟、旧消息默认不回复、已读水位、标记为已读），真人闲聊不会说；
// 且必须整段无「对对方说话的信号」才命中，避免把引用对方原话的混合文本吞掉。
const BACKEND_RECAP_RE = /(?:超过\s*120\s*分钟|旧消息默认不回复|已?标记为已读|这个窗口没有新消息|对面最后一条是|已处理完[^，。]{0,12}旧消息|按照规则|没人?直接找我|不需要现在回复|默认不回复|已读水位)/;
// 换本子后翻旧账：新会话把 60 行无时间戳的历史尾巴灌进来，模型把里面那个旧问题
// 当成「现在要回答的」，复述一遍还带调度尾巴（11/07 13:40 ×2、11/08 00:47 第三次）。
// 「我已经回答过两次了」是对自己历史回复的复盘，真人聊天不会这么说；全库仅 3 条，全是泄漏。
const OLD_ACCOUNT_RE = /(?:已经)?回答过[两三四五六七八九十\d]+次|(?:之前|刚才)(?:已经)?(?:说|答|回)过[两三四五六七八九十\d]*次|我看到你\d+\s*(?:小时|分钟|天)前(?:问|说)的/;
// 2026-11-08 01:03:35 现场：零未读 bootstrap 的兜底转发发出「这会儿没有新消息，
// 老大也没再说话，就这么安静待着吧。」——BACKEND_RECAP_RE 只认「这个窗口没有新消息」，
// 换个开头就绕过；句里的「老大」又让 hasHumanSignal 以为是对人说的话。
// 词表挡不住换皮，改按「窗口安静状态 + 收尾动作」的语义强特征判，并排除真约定。
// 要求整段从窗口状态起头，避免把「人话在前、复盘在后」的混合文本整条吞掉。
const QUIET_WINDOW_RE = /^(?:这会儿|这阵|现在|这轮|本轮|这边|私聊这边|群里|还是|确认了[，,]?\s*)?(?:没有|没|无)(?:新消息|新东西|人说话|人找我|人回我|再说话)[^。！？!?]{0,30}(?:安静待着|就这么待着|继续待着|待着吧|不多说|不再说|划走|去躺|潜水|收尾|不回了)/;
// 2026-11-08 23:27 现场：零未读 bootstrap 的兜底转发把 3 条**英文**内部独白直接发给 QQ ——
// 「I checked the private chat with 老大…no new messages…marked it read and went back to sleep」。
// 根因：上面所有正则都是中文定向，英文内部独白从 classifyInternalMonologue 一路放行到兜底转发。
// 这个角色是中文人设，英文输出几乎必然是泄漏；用「主体是否为英文 + 是否含自述标记」双闸判，
// 只拦「英文 + 在汇报自己的状态/动作（查了、没新消息、标记已读、回去睡了、唤醒配置、最后一条是）」
// 这一类，中文为主、或不含自述标记的英文照常放行，避免误吞偶发的英文引用（歌词/代码/术语）。
// 2026-11-12 17:19 现场（第二次踩同一个坑）：换新会话 bootstrap 轮、主档 429 降级到弱档，
// 模型输出「I have reviewed the provided information…」「…I will assist you accordingly」，
// 连续两轮共 5 条英文回执被兜底转发进群。
// 上一次（11-08 23:27）补这道闸时只写了**动词原形紧邻**：`i|we` + 空格 + `reviewed`。
// 真实输出是完成时 `I have reviewed`，i 和 reviewed 中间隔了 have ⇒ 一个都没命中。
// 这不是「少一个词」，是**动词前的助动词位整段没写**——凡是完成时/被动/副词插入的自述全部漏。
// 故按语法位补（have|had|'ve|'d|already|just|also|then 可叠），而不是继续往词表里加动词。
// 另外补一组「我已接收指令」的宣告句：这类回执不含动作动词，只有对未来的承诺，
// 形态上和「我查了/我读了」同类（都是在汇报自己的处理状态，不是在对人说话）。
const EN_MARKER_RE = /\b(?:i|we)\s+(?:(?:have|had|'ve|'d|already|just|also|then)\s+)*(?:checked|check|looked|reviewed|read|saw|scanned|crawled|marked|noted|found|confirmed|verified|updated|set|decided)\b|\bplease\s+let\s+me\s+know\b|\bi\s+will\s+(?:assist|help|use|take|be\s+glad)\b|\bthis\s+information\s+will\s+be\s+used\b|\bwill\s+be\s+taken\s+into\s+account\b|\bas\s+i\s+continue\s+to\s+interact\b|\bno\s+new\s+messages?\b|\bnothing\s+to\s+respond\b|\bwent\s+back\s+to\s+sleep\b|\bmarked\s+it\s+read\b|\bthe\s+wake\s+config\b|\busual\s+triggers\b|\bclosing\s+acknowledg/i;
function isMostlyEnglish(s) {
  let latin = 0;
  let cjk = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) latin += 1;
    else if (cp >= 0x4e00 && cp <= 0x9fff) cjk += 1;
  }
  return latin > cjk && latin >= 10;
}
function hasHumanSignal(s) {
  return ADDRESSEE_RE.test(s) || HUMAN_TAIL_RE.test(s) || /[?？]/.test(s)
    || /\[face:/i.test(s) || HUMAN_TONE_RE.test(s);
}

/**
 * 一段文本是不是「模型在复述现场并宣布自己的调度决定」（第一人称调度自述）。
 * 命中时不要发给对方。纯函数，可单测；不改动原文本。
 * @param {string} text
 * @returns {boolean}
 */
export function isSelfDispatchNarration(text) {
  const s = String(text ?? '').trim();
  if (!s || s.length > 140) return false;
  if (ADDRESSEE_RE.test(s) || HUMAN_TAIL_RE.test(s) || /[?？]/.test(s)) return false;
  const sentences = s
    .split(/[。！？!?；;，,、：～\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!sentences.length) return false;
  const everyDispatch = sentences.every((x) => DISPATCH_DECISION_RE.test(x) || DISPATCH_PHRASE_RE.test(x) || DISPATCH_SCENE_RE.test(x) || DISPATCH_REVIEW_RE.test(x) || BACKEND_SENTENCE_RE.test(x));
  // 2026-11-07 18:xx：整段每一句都是后台调度/复盘自述（无任何一句人话）才判内部独白，
  // 整体抑制。覆盖「这轮聊了几句…又怼了他…对方一直在重复…没新东西可接了」这类现场复盘；
  // 混合文本（夹一句人话，如「这锅都快变成数学题了，我先撤了」）靠 stripDispatchNarration
  // 分句摘句，只摘调度句、保留人话，绝不整段清空，避免误吞正常回复。
  const hasStrong = sentences.some((x) => DISPATCH_DECISION_RE.test(x) || DISPATCH_PHRASE_RE.test(x) || BACKEND_SENTENCE_RE.test(x));
  // 2026-11-07 18:xx：整段无人称（开头已排除 ADDRESSEE/HUMAN_TAIL/问号）且每句都是后台语
  // （调度/复盘/弱现场描述），且至少一句是强调度信号（决策/动作/后台句）→ 整体抑制。
  // 覆盖「这轮聊了几句…又怼了他…对方在反复…没新东西可接了」这类现场复盘；混合文本
  // （夹一句人话，如「这锅都快变成数学题了，我先撤了」）不整段清空，靠分句摘句保留人话。
  return hasStrong && everyDispatch;
}

/**
 * 混合文本按**分句**摘调度自述，只留说给对方的话。
 * 2026-11-07 14:40 实测：兜底转发把「…我就直接划走啦。我去潜水了，有需要再叫我～已经划走啦～」
 * 整段发出来了。旧版只在「整段每句都是调度自述」时才动手，且只按句号分句、"～"不切，
 * 于是这类**夹一句真回复 + 后面跟调度自述**的混合文本（尤其"去潜水/划走"变体）整段漏出。
 * 现在改成分句级：按 [。！？;；，,、：~～\n] 切，每个分句独立判定；只要该分句**没有对对方
 * 说话的痕迹**（无「你/明早/晚安/@」等）且命中调度决策/短语/后台句，就摘掉；其余保留并拼回。
 * 保守口径不变：任何带称呼或疑问的分句一律保留，宁可漏摘也不误吞正常回复。
 * @param {string} text
 * @returns {{text: string, removed: number, monoKind: string|null}}
 */
export function stripDispatchNarration(text) {
  const s = String(text ?? '').trim();
  if (!s || s.length > 320) return { text: s, removed: 0, monoKind: null };
  // 分句覆盖「～」长串（"我去潜水了，有需要再叫我～已经划走啦～"必须切开）。
  const clauses = s.split(/[。！？!?；;，,、：～\n]+/).map((x) => x.trim()).filter(Boolean);
  if (clauses.length < 2) return { text: s, removed: 0, monoKind: null };
  const kept = [];
  let removed = 0;
  for (const c of clauses) {
    const addressed = ADDRESSEE_RE.test(c) || HUMAN_TAIL_RE.test(c) || /[?？]/.test(c);
    if (addressed) { kept.push(c); continue; }
    const dispatch = DISPATCH_DECISION_RE.test(c) || DISPATCH_PHRASE_RE.test(c) || DISPATCH_REVIEW_RE.test(c) || BACKEND_SENTENCE_RE.test(c);
    if (dispatch) { removed += 1; continue; }
    kept.push(c);
  }
  if (removed === 0) return { text: s, removed: 0, monoKind: null };
  // 整段全是后台自述（没有任何一句人话）→ 整体抑制，不发。
  if (kept.length === 0) return { text: '', removed, monoKind: 'dispatch' };
  // 2026-11-08 补：摘完调度句后，残留**也不像要说给对方的话**时整段抑制。
  // 00:03:14 / 00:11:57 实测日志「兜底转发前摘掉 2 句 / 1 句调度自述」后，剩下的
  // 「我看到大叔的消息是15小时前的…已处理完大叔的旧消息」「这个窗口没有新消息…等他
  // 真的来找我再抬头」仍被整段发出——那是规则复述 / 窗口复盘，不是回复。既然同段已确认
  // 有调度自述，残留又没有任何对对方说话的信号（称呼 / 问句 / 表情 / 尾音 / 约定），
  // 就按后台语整体抑制。表情常挂被摘句尾部（13:47「我先撤了[face:偷笑]」），故查原文。
  const residualHuman = /\[face:/i.test(s) || kept.some((c) => hasHumanSignal(c));
  if (!residualHuman) return { text: '', removed: removed + kept.length, monoKind: 'dispatch' };
  // 保留句里若还挂着「保持潜水，」这类调度前缀，顺手截掉，只把人话发出去。
  const cleaned = kept.map((x) => x.replace(/^(?:保持潜水|继续潜水|收尾完成|收尾了|潜水)[，,、]\s*/, ''));
  return { text: cleaned.join('，').trim(), removed, monoKind: 'dispatch' };
}

// ── 内部独白统一判定（2026-11-06 22:42 第二次现场打回后合流）────────────
// 教训：11-05 的 META_NARRATION_LINE_RE（按行）、looksLikeDrafting（候选句/自我点评）、
// 22:29 补的 isBackendNarrationOnly（整段调度自述）是三个各自为政的补丁，
// 每来一种新句式就漏一次。22:42:24 群聊又漏了「…用 mark_read 标记已读到
// 61055。收尾完成。」——它带工具名，但一句都不是上述三类。按老大定的回滚阈值
// （经验.md：同一问题连续 2 次修复被现场打回就停止叠补丁），这里不再加第四条正则，
// 改为一次性合流：强特征（工具名/系统字段/错误回显）无条件判内部独白，
// 弱特征仍走原来的两类保守判定。
// 2026-11-06 23:0x 纠正一处语义误判：「管理命令仅管理员可用」曾被塞进这里，
// 但它其实是 **桥对群友 / 命令的硬性安全应答**（bridge.js:21748，直接 sendToQQ、
// 完全不经过模型），语义上恰恰是「说给对方听的话」。合流判定器挂在全出站
// cleanOutbound 上，命中就整条清空不发 → 群友再发 / 命令会完全没反应。
// 全库 537 条里这句出现 57 次，是真实高频场景，不是内部独白。
// 判据原则：强特征只能是「模型才可能写出来的内部字段」，绝不能收桥主动说的话。
const HARD_INTERNAL_RE = new RegExp([
  'mark_read', 'mcp__', 'qq_[a-z_]+', '标记已读', '已读到\\s*seq', 'seq\\s*\\d{3,}',
  '水位', '唤醒配置', '观察窗口', '自动补确认已读', '折叠补发', '设置远未来',
  'APIStatusError', 'All chat models failed', 'LLM 响应错误',
  'Error code:\\s*\\d{3}', 'Ops blocked', 'Let me note',
].join('|'), 'i');

// 2026-11-12 16:36:29 现场（staleUnread 轮，**不是** bootstrap，所以 bridge.js 那道
// 「bootstrap 轮不兜底」的准入闸拦不到它）：
// 「当前是 16:36，已回复 11 条消息，其中包含对肥鱼的道歉和提议明天一起做饭，以及一些关于
//   白米饭和锅底的对话。目前群聊中未读消息 20 条，最近一条来自鲸小曦，是 8 分钟前。」
// 被当正文兜底直发进群。它把已有中文判据全绕过了：不含工具名（HARD_INTERNAL_RE 不中）、
// 不是纯调度自述（夹了「道歉 / 做饭」这些真话题词，isBackendNarrationOnly 不中）、
// looksLikeChatReply 判「像人话」。
// 它的真实形态是**巡检报告**：时间戳 + 已回复计数 + 未读计数 + 最近一条来源。
// 四个都是桥自己记账的字段，人不会这么说话。要求**至少命中 3 项**才判，
// 单项（比如只吐槽「未读消息 3 条」）可能是正常聊天，不能一棍子打死。
const INSPECTION_MARKS = [
  /(?:当前|现在|这会儿)(?:时间)?(?:是|为)?\s*\d{1,2}\s*[:：]\s*\d{2}/,
  /已(?:经)?(?:回复|回|发)\s*(?:了)?\s*\d+\s*条/,
  /未读(?:消息)?\s*(?:数)?\s*(?:是)?\s*\d+\s*条/,
  /最近一条(?:消息)?(?:来自|是|出自)/,
];

/**
 * 归因：到底是哪一类内部独白。纯诊断用途，让运行时日志直接写明命中来源，
 * 不必每次现场打回都靠猜正则。与 looksLikeInternalMonologue 同源，判定行为等价。
 * @param {string} text
 * @returns {'hard'|'backend'|'dispatch'|'drafting'|null}
 */
export function classifyInternalMonologue(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (HARD_INTERNAL_RE.test(s)) return 'hard';
  if (isBackendNarrationOnly(s)) return 'backend';
  if (isSelfDispatchNarration(s)) return 'dispatch';
  if (looksLikeDrafting(s)) return 'drafting';
  // 行动预告（「我先看看…再决定怎么接」）也算打草稿；带称呼/问句/尾音/表情的真人话放行。
  if (PLAN_RE.test(s) && !hasHumanSignal(s)) return 'drafting';
  // 纯规则复述 / 窗口复盘（连调度句都没有，摘句层 removed=0 触发不了）。
  if (BACKEND_RECAP_RE.test(s) && !hasHumanSignal(s)) return 'dispatch';
  // 旧账复述：含「你」等人话信号，所以不能用 hasHumanSignal 排除，靠强特征直接判。
  // 出站层只做止血；治本在换本子尾巴的时间标注 + 零未读时不主动回旧账（bridge.js，见 HANDOFF WIP）。
  if (OLD_ACCOUNT_RE.test(s)) return 'dispatch';
  // 零未读窗口复盘（01:03:35 现场）：含「老大」等称呼，不能靠 hasHumanSignal 排除；
  // 但整段带「明早八点见 / 晚安 / 回头聊」这类真约定时放行，别把真话一起吞了。
  if (QUIET_WINDOW_RE.test(s) && !HUMAN_TAIL_RE.test(s)) return 'dispatch';
  // 巡检报告（见上方 INSPECTION_MARKS）：时间戳 + 已回复计数 + 未读计数 + 最近一条来源，
  // 至少 3 项同时出现才判。
  // 这里刻意**不用** hasHumanSignal 排除：现场那条就夹着「提议明天一起做饭」，
  // HUMAN_TAIL_RE 一命中「明天」就会放行，可它整段依然是巡检汇报。
  // 四项记账字段同时出现，正文只有一种可能——模型在念自己的巡检结果。
  if (INSPECTION_MARKS.filter((re) => re.test(s)).length >= 3) return 'dispatch';
  // 英文内部独白（23:27 现场）：中文正则挡不住英文，单独用英文双闸判。
  // 主体为英文且含自述标记（查了 / 没新消息 / 标记已读 / 回去睡了 / 唤醒配置 / 最后一条是）即视为泄漏。
  if (isMostlyEnglish(s) && EN_MARKER_RE.test(s)) return 'hard';
  return null;
}

/**
 * 这段正文是不是「模型写给自己看的内部独白」，而不是要说给对方的话。
 * 命中时：零工具兜底路径不直发、出站收口整条不发。
 * 合流了打草稿 / 后台调度自述 / 工具调用自述 / 系统错误回显四类形态。
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeInternalMonologue(text) {
  return classifyInternalMonologue(text) !== null;
}

// 文本整形三件（纠偏提示 / 剥舞台指示 / 切气泡）已搬到 ./reply-text-format.js（2026-12-18）。
// 四个共用正则也跟着搬过去了，这里 import 回来给 sanitizeOutgoingBubbles 用（单向依赖：
// 本文件 → reply-text-format，那边不反向引本文件）。对外 API 仍从本文件转出，调用方不用改。
import {
  stripStageDirections,
  STAGE_WORD_RE,
  META_PAREN_RE,
  META_PAREN_HINT_RE,
  MEDIA_PLACEHOLDER_ONLY_RE
} from './reply-text-format.js';
export { buildNoSendRetryPrompt, stripStageDirections, splitChatBubbles } from './reply-text-format.js';

/**
 * 出站气泡的**最后一道清洁**：qq_send_message 那条链也过一遍。
 *
 * 2026-11-05 01:26 现场（老大第三次说「私聊回复还是不对」）：
 *   模型一回合调 qq_send_message 传了 **9 个数组元素**，逐条发出，间隔 1 秒：
 *     「（眨眨眼）那我收回刚才那句话」
 *     「（悄悄补一张 shy 类的表情，假装脸红）」
 *   前一条是舞台提示，后一条纯粹是它给自己写的备注 —— 这些都属于内部独白，
 *   不是要跟对方说的话。同时 9 条一波刷屏，读起来完全不像人在打字。
 *
 * 所以这里做四件事，顺序不能换：
 *   ① 摘舞台提示/括号备注（stripStageDirections）；
 *   ② 整条只是括号备注的，直接丢（发出去对方只会看到一串莫名其妙的动作）；
 *   ③ 同一回合里一模一样的句子去重；
 *   ④ 条数硬上限（默认 3 条）：多出来的**并进最后一条**，实在装不下就截断丢弃，
 *      并回报被丢的条数 —— 宁可少说一句，也不要把聊天窗口刷屏。
 *
 * @param {string[]} messages 模型给的数组
 * @param {{maxBubbles?:number, maxChars?:number}} [opts]
 * @returns {{messages:string[], dropped:number, cleaned:number}}
 */
/**
 * 折叠气泡内连续重复的短语 / 句子（LLM 生成循环）：
 * 「好～那我等你修好啦～ 好～那我等你修好啦～」→ 一次；「谢谢谢谢」→「谢谢」。
 * 只动明显循环，不动正常文本（无重复时不命中）。
 */

/**
 * 收敛「分两次回」：把模型传来的**相邻短气泡**合并成一条，避免一句闲聊被拆成 2~3 条、
 * 每条间隔约 1 秒发出，用户感知为「发了两次」。
 *
 * 2026-11-08 现场（老大私聊 private:<qq-id>）：模型一轮把
 * 「喊两遍，怕我不放你走啊 / 去躺吧 / 碗我收着了，明天热热的分你一口」三段（合计 29 字）
 * 作为 messages 数组的 3 个元素传出，桥逐条间隔发出，看起来就是分两次回。
 *
 * 约束（踩过 2026-11-05「把所有短句堆最后一条变一堵墙」的坑，所以必须克制）：
 *  · 只合并「都很短」的气泡（单条 ≤ maxLen 字）；长回复（>maxLen）保持独立，不被拖进合并。
 *  · 含表情标记（[[face:…]]）或图片/换行的一律不并入文字气泡，避免破坏表情或把多行挤一行。
 *  · **仅相邻合并**：遇到一条长句 / 表情 / 图片，先把已累积的短句 bundle 推出，再单独处理它；
 *    绝不跨长句把不相关的短句硬拼（那种拼法才是「一堵墙」）。
 *  · 合并后单条不超过 bundleMax 字，超出就先推出当前 bundle、另起一条。
 *
 * 这是纯函数、零 I/O，只会减少气泡条数、不丢弃任何内容（不算 dropped）。
 *
 * @param {string[]} messages 已去重/去重叠后的气泡数组
 * @param {{maxLen?:number, bundleMax?:number}} [opts]
 * @returns {string[]} 合并后的气泡数组
 */
export function mergeShortBubbles(messages, { maxLen = 18, bundleMax = 50 } = {}) {
  const list = Array.isArray(messages) ? messages : [messages];
  const out = [];
  let buf = '';
  let bufN = 0;
  const flush = () => { if (buf) { out.push(buf); buf = ''; bufN = 0; } };
  const canMerge = (s) => {
    const t = String(s).trim();
    return t.length > 0 && t.length <= maxLen
      && !/\[\[?face:|\]face\]|\[图片\]|\[表情\]|\[语音\]|\[视频\]|\[文件\]/.test(t)
      && !t.includes('\n')
      // @ 必须独占开头才有效：QQ 只在消息开头解析 @，合并到后半截就变成普通文字，
      // 提醒不到人（2026-11-08 全库回放实测：「@大肥鱼 …」+「@林雨汐 …」被并成一条）。
      && !t.includes('@');
  };
  for (const raw of list) {
    const s = String(raw).trim();
    if (!s) continue;
    if (!canMerge(s)) {
      flush();
      out.push(s);
      continue;
    }
    // 2026-11-17 18:52 老大：「该分条的被并成一条」——以前只按长度并，导致她连着说的
    // 几句完整短句（「嗯。」「好。」「哈哈。」）被拼成一坨。现在三条判据：
    //   ① 上一句已用句号/感叹/问号收尾 → 独立一句，先推出；
    //   ② 一捆最多并 2 条（真人连发短句是节奏，不是一段话）；
    //   ③ 合计超过 bundleMax 就换条。
    if (buf && /[。！!？?…～~）」』"'”’]$/.test(buf)) flush();
    if (buf && bufN >= 2) flush();
    if (buf && (buf.length + 1 + s.length) > bundleMax) flush();
    if (!buf) { buf = s; bufN = 1; continue; }
    // 连接符：中文短句之间用「，」更像一口气说完（「去躺吧，碗我收着了」）；
    // 前一句已经带收尾标点、或后一句以标点开场，就不再加分隔符，避免「。，」这种。
    const lastCh = buf.slice(-1);
    const firstCh = s.slice(0, 1);
    let joiner = ' ';
    if (/[\u4e00-\u9fff]/.test(lastCh) && /[\u4e00-\u9fff]/.test(firstCh)) joiner = '，';
    if (/[，,。.！!？?；;、~～…）)]/.test(lastCh)) joiner = '';
    if (/^[，,。.！!？?；;、~～…]/.test(firstCh)) joiner = '';
    buf = `${buf}${joiner}${s}`;
    bufN += 1;
  }
  flush();
  return out;
}

/**
 * 把「一条消息里两个空行分段」拆成独立气泡。
 *
 * 2026-12-04 21:36 现场（老大：「消息似乎又被强制缝合了」）：模型把两段各自成意的话
 * 塞进同一个 messages 元素，中间用空行（`\n\n`）分隔 ——
 *   「看不到。这条通道里我就剩两样手…屏幕画面本身我读不到。\n\n真想给我看，你得截图发过来…」
 * 出站清洁只把 `\n{3,}` 压成 `\n\n`，不拆；`splitCjkSpacePair` 见换行就跳过；
 * 于是 QQ 端一个气泡里出现两段话，看着就是「又被缝合」。
 *
 * 判据要窄，避免误伤：
 *  · 只认**空行**（两个及以上连续换行，中间可含空白），单个 `\n` 是排版换行，保留在一条内；
 *  · 拆完的每段都要有正文，纯空白段丢掉；
 *  · 表情 / 占位符原样跟着所在段走，顺序不变。
 * 这是纯函数，零 I/O，不丢内容（只丢空段）。
 * @param {string[]} list
 * @returns {string[]}
 */
export function splitBlankLineBubbles(list) {
  const src = Array.isArray(list) ? list : [list];
  const out = [];
  for (const raw of src) {
    const s = String(raw ?? '');
    if (!s.trim()) continue;
    const parts = s.split(/\n[ \t]*\n+/);
    if (parts.length <= 1) { out.push(s); continue; }
    for (const part of parts) {
      if (part.trim()) out.push(part.trim());
    }
  }
  return out;
}

export function sanitizeOutgoingBubbles(messages, { maxBubbles = 3, maxChars = 500, merge = false } = {}) {
  // 2026-11-16 老大定口径：**条数不设上限**，让模型按内容自己决定说几条，靠条间间隔
  // 和提示词保证像真人。所以 maxBubbles 传 0 / 负数 / 非数字 ⇒ 不限条数（Infinity）；
  // 只有显式传正数时才截断（qq_reply 这类单条端点固定传 1）。
  const capRaw = Number(maxBubbles);
  const cap = Number.isFinite(capRaw) && capRaw > 0 ? Math.floor(capRaw) : Infinity;
  const charCap = Math.max(20, Number(maxChars) || 500);
  // 2026-12-04：先在清洁前把空行分段拆开，否则后面 `.replace(/\n{3,}/g,'\n\n')`
  // 会把「两段话」留在同一个气泡里（缝合现场）。单个换行不在此列，仍是排版。
  const list = splitBlankLineBubbles(messages);
  const kept = [];
  const keptNorm = [];
  let dropped = 0;
  let cleaned = 0;
  for (const raw of list) {
    const original = String(raw ?? '');
    if (!original.trim()) continue;
    // 整条就是一句括号备注（「（悄悄补一张 shy 类的表情，假装脸红）」）→ 不留。
    const bare = original.trim();
    if (META_PAREN_RE.test(bare) && (META_PAREN_HINT_RE.test(bare) || STAGE_WORD_RE.test(bare.replace(/^[（(]|[）)]$/g, '').trim()))) {
      dropped += 1;
      continue;
    }
    let text = stripStageDirections(original).replace(/\n{3,}/g, '\n\n').trim();
    if (!text) { dropped += 1; continue; }          // 摘完什么都没了 = 这句本来只有动作
    // 整条只是 `[图片]` / `[表情]` 这类媒体占位符 → 不发（发出去对方只看到几个字）。
    // 想真发表情得调 qq_send_meme；这里只兜底，不替他补图 —— 随机挑一张可能与语境无关。
    if (MEDIA_PLACEHOLDER_ONLY_RE.test(text)) { dropped += 1; continue; }
    // 2026-11-08 补：/send-message 与 /send-burst 两个端点此前只做气泡清洁（去括号、
    // 去重、条数上限），模型把整段调度自述 / 打草稿文本当 messages 传进来就直接漏给对方；
    // 而整段判定与分句摘句只有「零工具兜底路径」接了。这里统一补上，两条出站路径共用一层。
    // 兜底路径也会调到本函数，重复跑是幂等的（摘过的残留 removed=0，原样返回）。
    if (classifyInternalMonologue(text)) { dropped += 1; continue; }
    const stripped = stripDispatchNarration(text);
    if (stripped.text !== text) {
      if (!stripped.text.trim()) { dropped += 1; continue; }
      text = stripped.text.trim();
    }
    // Markdown 标记收口（2026-11-20 老大现场：私聊里出现字面量 `**最上头的瞬间…**`）。
    // 位置在「判定 + 摘句」之后：判定器看原文（它靠语义，标记不影响），
    // 摘句靠句读也不受影响；放在折叠与去重之前，保证 norm 用的已经是干净文本。
    // 兜底转发路径也会调到本函数，mdToPlain 已经摘过的再过一遍是幂等的。
    const noMarkdown = stripMarkdownMarkers(text);
    if (noMarkdown !== text) {
      if (!noMarkdown.trim()) { dropped += 1; continue; }
      text = noMarkdown.trim();
    }
    // 表情占位标注收口：放在判定/摘句之后、折叠之前，保证判定器看到的仍是原文。
    text = normalizeFacePlaceholders(text);
    if (!text) { dropped += 1; continue; }
    text = foldRepeatedPhrase(text);
    if (!text) { dropped += 1; continue; }
    const norm = text.replace(/[\s\p{P}]/gu, '').toLowerCase();
    if (!norm) { dropped += 1; continue; }
    // 2026-12-02：纯表情气泡（`[[face:x]]` 连排）不参与跨气泡去重 ——
    // 老大明确要「一条话发多个同样的小表情」，模型拆成几条相同表情也必须都发出去。
    const faceOnly = /^(\[\[face:[^\[\]]{1,40}\]\])+$/.test(text);
    if (!faceOnly && keptNorm.includes(norm)) { dropped += 1; continue; }  // 完全相同气泡去重
    // 重叠去重：当前气泡与前面某气泡归一化文本高度重叠（>70% 互相包含）→ 丢弃，
    // 挡住模型同一回合里的循环重复（「老大你吃完饭了吗…我记住了…老大你吃完饭了吗…」）。
    let overlap = false;
    if (!faceOnly) {
      for (const pn of keptNorm) {
        if (pn.length >= 6 && norm.length >= 6) {
          const ratio = Math.min(pn.length, norm.length) / Math.max(pn.length, norm.length);
          if (ratio > 0.7 && (pn.includes(norm) || norm.includes(pn))) { overlap = true; break; }
        }
      }
    }
    if (overlap) { dropped += 1; continue; }
    if (text !== original.trim()) cleaned += 1;
    keptNorm.push(norm);
    kept.push(text);
  }
  // 2026-11-17 18:55 老大：「还是有短句缝合现象」。
  // 实测 18:50:32 她发 5 条（来了… / 第一条 / 第二条 / 第三条 / 都齐了吗），
  // 落地成「第一条，第二条」「第三条，都齐了吗」两坨——收紧阈值只是从「缝被子」变「缝袜子」。
  // 现在彻底不做短句合并：模型给几条就发几条（出站清洁、去重仍保留），
  // 节奏交给条间间隔与提示词。mergeShortBubbles 仍导出，供显式调用/离线测试。
  const merged = kept;
  if (merged.length < kept.length && merge) cleaned += kept.length - merged.length;
  if (merged.length <= cap) return { messages: merged, dropped, cleaned };
  // 超上限：**不再合并**（2026-11-05 02:02 老大：「现在都不会连发短句了，混一起发」——
  // 上一版把多出来的并进最后一条，结果几条短句拼成一堵墙，比原来还糟）。
  // 2026-11-16 再改一次（老大反馈「私聊记录和她的输出不太一样，内容变少、丢后半段」）：
  // 旧口径「保住开头几条 + 最后一条、中间丢掉」在模型一回合写 5~9 条时会把中间整段吞掉，
  // 对方看到的就是半截话 —— 丢内容比刷屏更伤。现在：超出部分按原顺序并进最后一条，
  // 只有并完仍超过 charCap（默认 500 字）才截断，并把真正丢掉的内容回报给调用方记日志。
  const head = merged.slice(0, cap - 1);
  const rest = merged.slice(cap - 1);
  let tailMsg = rest.join('\n');
  if (tailMsg.length > charCap) {
    tailMsg = tailMsg.slice(0, charCap);
    dropped += rest.length;
  }
  const out = head.concat([tailMsg]);
  return { messages: out, dropped, cleaned };
}
