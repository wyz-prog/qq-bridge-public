// 文本整形三件（2026-12-18 从 src/reply-quality.js 搬出，原文零改写）：
// buildNoSendRetryPrompt（上一轮没发出去的纠偏提示）、stripStageDirections（剥舞台指示）、
// splitChatBubbles（长文本切气泡）。
// 搬走的原因：reply-quality 868 行，卡在 cap 授权上；这三件是纯字符串处理，不依赖文件里的
// 判定逻辑（扫描过：段外零代码依赖，只有一句注释提到 sanitizeOutgoingBubbles），最干净的一块。
// 搬完 reply-quality 只剩判定与清洗，三件在这里自成一族。

/**
 * 「上一轮一条消息都没发出去」的纠偏提示。
 * 不动人设、不重述上下文，只把动作说清楚：把话用 qq_send_message 真发出去。
 *
 * @param {string} [incomingSnippet] 对方最后一条消息（截断后引用，帮模型对上话）
 */
export function buildNoSendRetryPrompt(incomingSnippet = '') {
  const snippet = String(incomingSnippet ?? '').trim();
  const quoted = snippet ? `对方最后那句是：「${snippet.slice(0, 60)}」。` : '';
  // 2026-12-20 工具族换代：现役说话工具是自家插件 qq_say（{place,text}）；旧外挂那批发送/已读/
  // 收尾工具名已不在清单，也没有已读/收尾工具，回合结束本身就是收尾。下面文案只指清单里真实存在的工具。
  return [
    '【上一轮没发出去】你刚才那一轮**没有调用 qq_say**，所以对方那边一条消息都没收到（你写的文字只是内部独白，不会自动转发到 QQ）。',
    quoted,
    '现在只做一件事：把你想回的话**用 qq_say 发出去**，参数 `{place, text}`：place 填当前所在的群或私聊（白名单内那两个位置），text 是这一句（300 字以内）。',
    // 2026-11-21：这条提示过去只在「有人发消息但没回」时才会投递；主动唤醒那条路径根本没投出去。
    // 投递修好后，这里把「正文不算」讲死。
    '- 正文（你现在写的这些字）对方看不到，**只有 qq_say 真正调用成功才算发出去**；别把话只写在正文里。',
    '- 不要原样复述对方的话，也不要只输出 `[表情:xxx]` 这样的标注——那等于没说话。',
    // 2026-12-15（社区口径）：重复回消息实际上是「本轮没调发送工具 → 重投 → 上下文没变 → 复述上一轮」。
    // 幂等社区的一致结论是：重试必须能识别「这件事已经发生过了」，且判据要放在模型之外。
    // 这里先把提示层讲死；代码层的近似去重（最近已发文本指纹）另排一步。
    '- 如果你在上一轮或更早**已经发过类似的话**，对方已经看到了——别再说第二遍。确实没新东西可说，这一轮不出声完全可以，回合结束本身就是收尾。',
    '- 你这一轮要是本来就没打算说话（没什么想回的），直接结束这一轮，不要为了“交差”把上一轮的话重发一遍。',
    // 2026-11-12：零工具回合全靠这条提示重投。最怕模型把上一轮那段回执/巡检汇报原样塞进发送工具。
    // 这里把「什么样的东西不算回话」讲清楚，给它一条体面的下台阶。
    '- 如果上一轮你写的是「我已阅读了上下文 / 当前是 X 点，已回复 N 条，未读 M 条」这类阅读回执或状态汇报——那不是回话，是在念给你自己听：这一轮一个字都别发出去。',
    '- 说完这一轮就结束，不用再调任何已读/收尾/唤醒工具。',
  ].filter(Boolean).join('\n');
}

/**
 * 去掉「舞台提示」—— `（小声）`「（眨眨眼）」这类括号动作。
 *
 * 为什么只给**零工具回合的兜底转发**用（2026-11-05）：
 *   reserved2 的正文是内部独白，模型在独白里写「（小声）」是正常的给自己看；
 *   但兜底转发是拿正文**原文直发**的，于是 QQ 里就出现一大段带动作提示的独白——
 *   老大原话「他怎么会恁大一段」，实测 01:01:49 那条 230 字里夹了两处括号动作。
 *   正常走 qq_send_message 的输出不需要这个（模型知道那是给人看的），所以不动那条链。
 *
 * 只删**像动作的短括号**（≤14 字、且以动作词开头），
 * 「（其实我还挺想他）」这种带内容的括号原样保留 —— 宁可漏删，不可改她的语气。
 *
 * 2026-11-05 01:30 扩充：qq_send_message 那条链也会走这里了（见 sanitizeOutgoingBubbles）。
 *   实测模型把「（悄悄补一张 shy 类的表情，假装脸红）」当成一条消息直接发了出去 ——
 *   这是给自己看的备注，不是给人看的话。所以除了动作词，还认「表情/配图/贴图/补一张」这类
 *   明显的工具性备注。
 */
export const STAGE_WORD_RE = /^(?:眨|小声|轻声|低声|笑|微笑|苦笑|傻笑|叹气|叹|歪头|低头|抬头|点头|摇头|皱眉|沉默|停|顿了顿?|凑近|抱住?|蹭|伸手|缩|抿|吐舌|挠|拍|揉|看|想了想|轻轻|垂眼|鼓(?:嘴|腮)|悄悄|偷偷|默默|假装|装作|顺手|顺便|补一张|补个|配上?|加上?|贴上?|发个|换个|调成|改成)/;
// 整条都是括号、且提到「表情/贴图/配图/动作」= 模型在给自己写备注，不是要说的话。
export const META_PAREN_RE = /^[（(][^（）()]{0,40}[）)]$/;
export const META_PAREN_HINT_RE = /(表情|贴图|配图|动图|颜文字|emoji|动作|语气|停顿|备注|这里|此处)/i;
// 2026-11-09 群里「图片怎么又发成字符了」：
// 入站 QQ 消息里媒体就是 `[图片]` / `[表情]` 这种占位符，模型看多了就照着往 messages
// 数组里写，结果是群里每轮「成功 2/2 条」——第二条就是三个字「[图片]」。
// 实测 11-05 15 条、11-08 14 条，全在 group:<group-id>，全紧跟在一句正常文字后 1 秒。
// 只认「整条就是占位符」：句子里顺嘴提到「我发你[图片]了」这种不动，避免误吞正常话。
export const MEDIA_PLACEHOLDER_ONLY_RE = /^(?:\s*(?:\[图片\]|\[表情\]|\[语音\]|\[视频\]|\[文件\]|\[动画表情\]|\[闪照\]|\[CQ:[^\]]*\])\s*)+$/i;

export function stripStageDirections(text) {
  const raw = String(text ?? '');
  if (!raw) return '';
  const out = raw.replace(/[（(]([^（）()]{1,14})[）)]/g, (match, inner) => (STAGE_WORD_RE.test(String(inner).trim()) ? '' : match));
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[\s，。、；：]+/gm, (m) => (m.includes('\n') ? '\n' : ''))
    .replace(/\s+([，。！？、；：])/g, '$1')
    .trim();
}

/**
 * 把一段长正文按句子装进几个「气泡」—— QQ 里一条 230 字是一堵墙，
 * 三四条短的才像人在打字。
 *
 * 规则：按句末标点/换行切句，装到 maxChars 就换下一个气泡；最多 maxBubbles 个，
 * 超出的部分并进最后一个（宁可最后一条长一点，也不要丢内容）。
 */
export function splitChatBubbles(text, { maxChars = 110, maxBubbles = 3 } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const limit = Math.max(20, Number(maxChars) || 110);
  if (raw.length <= limit) return [raw];
  const sentences = raw.split(/(?<=[。！？!?…~～])\s*|\n+/).map((s) => s.trim()).filter(Boolean);
  const bubbles = [];
  let cur = '';
  for (const sentence of sentences) {
    // 单句本身就超长：先按逗号再切一刀，避免一个气泡顶穿两倍上限。
    const pieces = sentence.length > limit
      ? sentence.split(/(?<=[，,、；;])\s*/).filter(Boolean)
      : [sentence];
    for (const piece of pieces) {
      if (cur && (cur + piece).length > limit) { bubbles.push(cur); cur = ''; }
      cur += piece;
    }
  }
  if (cur) bubbles.push(cur);
  if (bubbles.length <= maxBubbles) return bubbles;
  const head = bubbles.slice(0, maxBubbles - 1);
  head.push(bubbles.slice(maxBubbles - 1).join(''));
  return head;
}
