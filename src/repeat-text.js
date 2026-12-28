// 重复检测 · 纯文本层（2026-12-12 从 repeat-guard.js 切出）
//
// 这一块只做「两段文本像不像、这拍是不是同一拍」——纯函数，不碰磁盘、不碰会话状态。
// 依赖方向：本文件不 import 本域任何模块；repeat-guard.js 单向依赖本文件。
/**
 * 复读闸门（纯函数，可离线测试）。
 *
 * ## 它防的是什么
 *
 * 2026-10-29 00:40 线上实证：某个群出现了
 *
 *   16:03:54 send ["我还没睡"]  replyTo 1893223700
 *   16:16:00 send ["我还没睡"]  replyTo -1364536378
 *   16:31:01 send ["我还没睡"]  replyTo 530355195
 *   16:37:36 send ["我还没睡"]  replyTo -473798749
 *
 * 连续 34 分钟四次「我还没睡」，引用对象各不相同，说明不是模型在诚实地回答同一个问题，
 * 而是**每一轮看到的上下文几乎一样，于是每一轮都吐出同一句**。成因链：
 *
 *   ① 模型从不调用 qq_set_wake_config（45 次工具调用里 0 次），每回合结束被桥接重置为
 *      默认唤醒配置 → probability + @/名字/提问/拍一拍 全套触发器常开 → 唤醒极密；
 *   ② unreadLimit 撑到 60 条而每次只内联 30 条（日志里「未读未取完，需续读」），
 *      且 mark_read 又被沉睡前观察闸门拦下 → 队列排不干净 → 每轮 prompt 灌的是同一批旧消息；
 *   ③ 同一批旧消息 → 同一个续写分布 → 同一句回复。
 *
 * ①②③ 里 ① 要靠提示词/配额治本，② 要靠队列治理治本，都不是一次改得完的。
 * 本闸门是**最后一道贴近用户的兜底**：无论如何，**同一句话不许对着群里连着复读**。
 *
 * ## 为什么不做一个「相似度阈值」版本
 * 余弦/编辑距离那一套在这里有害无益：
 *   · 群聊本来就大量复述别人刚说的话（"行了行了" "确实"），相似度天然偏高；
 *   · 阈值调松拦不住本次这种逐字复读，调紧会误伤正常附和，两边不讨好；
 *   · 真出问题的是**逐字相同**。逐字相同永远不合理——真人不会把同一句话原封不动发三遍。
 * 所以只判「归一化后完全相同」，把误判面积压到最小。
 */

/**
 * 归一化：抹掉一切「看起来不同其实一样」的差异。
 *
 * 逐项与其必要性：
 *   · `[图片]` `[表情]` 这类占位符去掉——去不去不影响判断，留着反而稀释长度；
 *   · 大小写折叠——中英混排群里 "OK" 与 "ok" 是同一句；
 *   · 空白、标点、全角符号、一般标点区段全去掉——手滑多敲一个句号不该算新话。
 *
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeForRepeat(text) {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  return raw
    .replace(/\[[^\]\n]{1,20}\]/g, '') // [图片] / [表情] / [引用] 等占位
    .toLowerCase()
    // 只保留「字符」与「数字」，其余一律当装饰抹平。
    //
    // 刻意不用「列一张标点 Unicode 区段表来删」的写法（\u3000-\u303f / \uff01-\uff65 …）：
    // 那张表既难维护又会漏（emoji、变体选择符、组合记号都在表外），而且全角数字/字母
    // 混在 Forms 区段里，一刀切会把「ＡＢＣ」删成空串。取补集只留 \p{L}\p{N} 反而最稳：
    // 汉字(\p{L})、假名(\p{L})、拉丁(\p{L})、全角数字(\p{N}) 全部保留，
    // 空白、标点、全角符号、emoji 与组合记号全部抹平。
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * 判定待发消息是否构成复读。
 *
 * @param {object}  p
 * @param {unknown} p.text        待判定的文本（单条）。
 * @param {Array}   p.history     历史发言文本数组，按**时间顺序**排列（旧的在前）。
 * @param {number}  [p.window=6]      只与最近多少条比。看太远没意义——真人的自然复现也在几句话之内。
 * @param {number}  [p.minChars=4]    归一化后短于此长度不判复读。这条很关键：
 *                                    「嗯」「好」「没有」「确实」这种短附和本来就常态重复，
 *                                    把它们也拦掉会比复读本身更烦人。4 字刚好放过短附和
 *                                    而命中「我还没睡」这类整句复读。
 * @param {string}  [p.key]           会话 key，仅用于诊断透传。
 * @returns {null | { norm: string, matched: string, distance: number }}
 *          null = 放行；否则 `distance` 表示命中历史里倒数第几条（1 = 紧邻的上一条）。
 */
export function findRepeat({ text, history = [], window: windowSize = 6, minChars = 4, key = '' } = {}) {
  const norm = normalizeForRepeat(text);
  const rawLen = String(text ?? '').trim().length;
  // 长度下限用**归一化后**的长度判定，避免「我·还·没·睡」这种塞一堆标点绕过闸门。
  if (!norm || norm.length < minChars) return null;
  if (rawLen < minChars) return null;
  const pool = Array.isArray(history) ? history : [];
  if (!pool.length) return null;
  const win = Math.max(1, Number(windowSize) || 1);
  const recent = pool.slice(-win);
  // 2026-11-17 18:45 老大：「这个重复，真人也会重复吧，别拦太死，最多重复 5 次」——
  // 以前命中一条就拦（同句第二次就发不出去），现在改数「窗口里已经出现过几次」，
  // 由调用方决定上限（默认 5：同句第 6 次才拦）。count 也用于日志「第 N 次」。
  let count = 0;
  let distance = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const candidate = normalizeForRepeat(recent[i]);
    if (candidate && candidate === norm) {
      count += 1;
      if (!distance) distance = recent.length - i;
    }
  }
  if (!count) return null;
  return { norm, matched: String(recent[recent.length - distance] ?? ''), distance, count };
}

/**
 * 给模型看的拦截文案。刻意写清「这不是系统故障，别重试找别的写法」，否则
 * 模型会像撞上其它 400 一样换参数重发三次，等于把一次复读放大成四轮全量上下文。
 *
 * @param {object} r findRepeat 的返回值
 * @param {object} [opt]
 * @param {number} [opt.rejectCount] 本轮已被本闸门拦过几次
 * @param {number} [opt.maxReject]   本轮最多拦几次
 */
export function repeatBlockMessage(r, { rejectCount = 1, maxReject = 2 } = {}) {
  const dist = Number(r?.distance) || 1;
  const times = Number(r?.count) || 0;
  const where = dist === 1 ? '你上一条就是这句话' : `你最近第 ${dist} 句话一模一样`;
  const tail = rejectCount >= maxReject
    ? '这是本轮最后一次提醒：再试仍会被拦。本轮就到这里，不要为了发出点东西硬凑。'
    : '直接换一句别的话，或者本条干脆不发。';
  return `这条没有发出去：${where}（「${String(r?.matched ?? '').slice(0, 30)}」）${times ? `，同一句已经说了 ${times} 次` : ''}，再发就像复读机。`
    + '这不是故障，别当发送失败；对方早就看得到这句了，不用整句补发。真要再说就换个说法。'
    + tail;
}

/**
 * 同拍复述闸（2026-12-05，私聊现场）。
 *
 * ## 为什么逐字闸拦不住
 *
 * 19:30:52–19:31:01 连发 4 条，19:32:17–24 又发 3 条：
 *
 *   ① 等这么久，说明你也没那么想让我来        ⑤ 等好久了？那怎么不给我发催命符
 *   ② 真想让我去，怎么不催两声                ⑥ 我可不知道你在床上等我
 *   ③ 床上等好久了？那敲门三下，你听不听得见啊  ⑦ 下次记得发个信儿，别傻等着
 *   ④ 别害羞，我又不会真过去
 *
 * 七句是同一个梗（「你等我了 / 你来不来 / 怎么不催我」），逐字全不一样：
 * 归一化后任意两句都不相等，`findRepeat` 一条也命中不了 —— 这不是它没写好，
 * 是它明文只判「逐字相同」。
 *
 * ## 判据：实词骨架重合，不判整句相似度
 *
 * 字 bigram 直接算覆盖率在这里也是废的：七句两两之间覆盖率 0.00~0.31，
 * 和正常接话（「今天下大雨」/「伞忘在公司了」= 0.00）完全分不开。
 * 所以先把虚词（的了是吗呢吧那这我你…）从 bigram 里剔掉，只留**实词骨架**：
 *   「床上等好久了？那敲门三下」→ {床上, 上等, 等好, 好久, 久敲, 敲门}
 *   「我可不知道你在床上等我」  → {床上, 上等, 等我}   ← 命中 床 上 / 上 等
 *   「伞忘在公司了」            → {伞忘, 忘在, 公司}   ← 与上面 0 命中
 * 重合 ≥2 个实词 bigram 才算同一拍。只认 2 个起，一个的话「来」这种高频字就会把
 * 不相干的句子连起来 —— 正常接话一条都不许误伤，这是本闸的硬约束。
 *
 * ## 与「真人也会重复」不冲突
 *
 * 老大 11-17 定的口径是「同一句最多重复 5 次」，那说的是**逐字**复读（短附和「嗯」「好」）。
 * 这里管的是另一个东西：**同一个梗换词讲第 3 遍**。真人不会这么干，所以 maxBeat 取 2。
 */

/** 虚词表：进不了实词骨架的字。只放纯功能字，形容词/动词一律不进（「好」「来」是内容）。 */
const BEAT_STOP = new Set('的了是吗呢吧啊那这我你他她它们也就都会不有在和与或但而很太还又再才把被给让说想能可个么什怎呀哈嘛哦噢嗯'.split(''));

/**
 * 句子 → 实词 bigram 集合。
 * 只保留 CJK/字母/数字，再以「含虚词的 bigram 一律丢弃」的方式压出骨架。
 *
 * @param {unknown} text
 * @returns {Set<string>}
 */
export function beatBigrams(text) {
  const s = normalizeForRepeat(text);
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    const chars = Array.from(g);
    if (chars.length !== 2) continue;
    if (BEAT_STOP.has(chars[0]) || BEAT_STOP.has(chars[1])) continue;
    out.add(g);
  }
  return out;
}

/**
 * 待发文本是否与最近发言「同一拍」，且这一拍已经讲过 maxBeat 次。
 *
 * @param {object} p
 * @param {unknown} p.text       待发文本
 * @param {string[]} p.history   自己最近的发言（旧的在前）
 * @param {number} [p.window=20] 回看条数
 * @param {number} [p.minShared=2] 判同一拍所需的实词 bigram 重合数
 * @param {number} [p.maxBeat=2] 同一拍最多讲几次；第 maxBeat+1 次起拦
 * @param {number} [p.minChars=6] 归一化后短于此长度不判（「好啊好啊」「嗯嗯」不拦）
 * @returns {null | { matched: string, count: number, shared: string[] }}
 */
export function findBeatRepeat({ text, history = [], window: windowSize = 20, minShared = 2, maxBeat = 2, minChars = 6 } = {}) {
  const norm = normalizeForRepeat(text);
  if (!norm || norm.length < Math.max(1, Number(minChars) || 6)) return null;
  const mine = beatBigrams(text);
  if (mine.size < minShared) return null;
  const pool = (Array.isArray(history) ? history : []).filter(Boolean).slice(-Math.max(1, Number(windowSize) || 20));
  let count = 0;
  let last = null;
  for (let i = pool.length - 1; i >= 0; i--) {
    const theirs = beatBigrams(pool[i]);
    if (!theirs.size) continue;
    const shared = [];
    for (const g of mine) {
      if (theirs.has(g)) {
        shared.push(g);
        if (shared.length >= minShared) break;
      }
    }
    if (shared.length < minShared) continue;
    count += 1;
    last = { matched: String(pool[i]), count, shared };
    if (count >= Math.max(1, Number(maxBeat) || 2)) return last;
  }
  return null;
}

