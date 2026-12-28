/**
 * 系统播报识别（纯函数，可离线测试）。
 *
 * ## 它防的是什么
 *
 * 2026-11-12 00:36 换本子抄下的尾巴里出现了这三行：
 *
 *   （5 分钟前）对方·一尾：⚠️ 额度用尽（Insufficient Balance (request_id: 92ced6），已自动切到 hfapi / deepseek-v4.1-flash
 *   （5 分钟前）对方·一尾：⚠️ agent 处理出错：Insufficient Balance (request_id: f3395ca0-…)
 *   （刚刚）  对方·一尾：⚠️ agent 处理出错：402: {"message":"余额不足：账户余额为 0，请先充值后调用 deepseek-v4.1-flash"…}
 *
 * 三条都是**机器人故障播报**，不是人说的话。它们出现在群里，被入站链路当成
 * 「一尾」这个群友的发言收了下来，于是：
 *   ① 快照把这些报错喂给模型 —— 她读到「余额不足 / agent 处理出错 / 余额为 0」，
 *      会把这当成群聊正在聊的话题去接，说出来的话自然前言不搭后语；
 *   ② 尾巴把它们抄进新会话，等于换本子后第一眼看到的还是故障日志。
 *
 * ## 判据为什么这么窄
 *
 * 只认「`⚠️` 打头 **且** 含机器话术」。两个条件缺一不可：
 *   · 只看 `⚠️` 会误杀群友互相提醒（"⚠️ 别把锅烧干了"）；
 *   · 只看关键词会误杀调侃（"我这个月余额不足了"）。
 *
 * 关键词表刻意收得很窄，宁可漏掉一种新话术，也不要把正常聊天拦下来——
 * 漏掉最多是多一行噪音，误杀则是把别人的话从她眼前抹掉。
 */

/** 机器话术关键词（与 `⚠️` 前缀共同生效，任一命中即可）。 */
export const SYSTEM_NOTICE_KEYWORDS = [
  'agent 处理出错',
  'agent处理出错',
  '额度用尽',
  '余额不足',
  '账户余额为 0',
  'insufficient balance',
  'insufficient_quota',
  'request_id',
  '已自动切到',
  '消息未被接受',
  '这段对话我记太多了',
  '换个新本子',
  '本条回复因疑似包含敏感信息',
  '【管家】',
  '【权限】'
];

/** 只认这两个前缀：`⚠️` / `⚠`，允许前导空白。 */
const NOTICE_PREFIX_RE = /^\s*[⚠❗❌⛔]\uFE0F?/;

/**
 * 判定一条入站文本是不是机器人故障播报。
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isSystemNotice(text) {
  const raw = typeof text === 'string' ? text : String(text ?? '');
  if (!raw) return false;
  if (!NOTICE_PREFIX_RE.test(raw)) return false;
  const lower = raw.toLowerCase();
  return SYSTEM_NOTICE_KEYWORDS.some((kw) => lower.includes(kw.toLowerCase()));
}

/**
 * 从一组消息里剔掉系统播报，其余原样保留（顺序不变）。
 *
 * @template {{text?:string, plain?:string, tail?:string}} T
 * @param {T[]} list
 * @returns {T[]}
 */
export function dropSystemNotices(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((m) => !isSystemNotice(m?.text ?? m?.plain ?? m?.tail ?? ''));
}
