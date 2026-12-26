/**
 * 对话记录的同文出处标注（2026-12-24）。
 *
 * 现场：群里小黛先说了「想看惨的翻衣衣上面那条视频，比我会哭」，她两分钟后
 * 原样复读了一遍。对话记录里这两行除了 `【我方】/【对方·小黛】` 前缀完全一样，
 * 她回看时把自己那条读成了小黛的，报了个「桥接把我名字写错」的假 bug。
 *
 * 根因不是她笨：**同文出现两次时，唯一的差别只有「谁说的」**，而这个信息只
 * 藏在前缀三个字里，文本层看不出"这是两条不同的消息"。社区口径一致
 * （LLMR 的视角渲染、SPEAKERMEM-R1 的 speaker-labeled 消息、mono-agent 各
 * adapter 都按 id 排除自己）：每条消息带 provenance，同文不同人**不合并**。
 *
 * 这里只给同文的后来者挂一个纯事实指针 `（同文·见#N）`：
 * 不复读判罚、不改口径、不限制她说什么——只保证"哪条是谁的"在文本里没有歧义。
 */

/** 比对用归一：剥表情写法与空白，只留"这句话是不是同一句"。 */
export function normCtxText(s) {
  return String(s ?? '')
    .replace(/\[\[face:[^\]]*\]\]/g, '')
    .replace(/\[QQ表情:[^\]]*\]/g, '')
    .replace(/\[face:\d+\]/g, '')
    .replace(/\s+/g, '');
}

/**
 * @param {Array<{text: string, line: string}>} items 按时间顺序的一条条记录
 * @returns {string[]} 已加同文指针的行（行号按 1 开始）
 */
export function annotateSameText(items) {
  const firstSeen = new Map();
  return (Array.isArray(items) ? items : []).map((it, i) => {
    const line = String(it?.line ?? '');
    const k = normCtxText(it?.text);
    if (!k) return line;
    const n = i + 1;
    const prev = firstSeen.get(k);
    if (prev == null) {
      firstSeen.set(k, n);
      return line;
    }
    return `${line}（同文·见#${prev}）`;
  });
}

/**
 * 视角渲染的**一半**（2026-12-24，老大批了「视角渲染做不做 → 做」）。
 *
 * 社区口径是：自己的话进 assistant 位、别人的话进 user 位。查过 DSH 的
 * `session/prompt` 线上协议（node_modules/@deepseek-ai/dsh-host-apiproxy 的
 * sessions.schema：promptContentPart 只有 text / image 两种，**没有 role 字段**），
 * 所以桥接层没法定制 assistant 位 —— 硬拆 role 数组在协议层就不可达。
 *
 * 能做到的等价一步：**user 位里只放别人的话**。她自己的话本来也在会话历史里
 * （qq_send_message 的 tool 调用参数），再往 user 文本里贴一遍等于同一句话有
 * 两份表示、还各自带不同的前缀 —— 这正是「把自己那条读成别人的」的土壤。
 * 真人不会被复读自己刚说的话，所以自己也别再念给她听。
 *
 * 兜底：过滤后一条不剩（当场只有她自己在说话）就原样返回，避免给出空上下文。
 *
 * @param {Array<{text: string, line: string, self?: boolean}>} items
 * @returns {Array} 去掉自己那几条后的 items（不修改入参）
 */
export function withoutSelfLines(items) {
  const list = Array.isArray(items) ? items : [];
  const others = list.filter((it) => !it?.self);
  return others.length ? others : list;
}
