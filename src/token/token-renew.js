/**
 * 令牌失效自恢复提示（2026-12-06）
 *
 * 现场：二代仿真模式的私聊窗口里，agent 说
 *   「令牌已失效，所有 QQ 工具都返回 agent token 无效……你那边能重新触发一下
 *    这个私聊窗口的唤醒吗？重新触发后会给我一个新令牌」。
 *
 * 根因不是 QQ 平台 access_token 的 TTL 到期，而是桥接 retireSession「换本子」
 * 时轮换 st.agentToken（bridge.js:11279），在途/后续回合手里还是旧令牌 →
 * 逐端点严格校验 agentTokenOk 全部 403。宽限表只覆盖集中关卡 x-agent-call，
 * 会话绑定端点不认，于是 agent 只能求人重新唤醒。
 *
 * 修法（社区成熟做法：失效强制刷一次重试）：
 *   在 sendJson 唯一的 403「agent token 无效」出口，当请求令牌命中退役宽限表、
 *   key 对得上、且目标会话存在新令牌时，回带新令牌 + 明确指引，让 agent
 *   下一句自恢复。绝不主动重推 bootstrap —— 退役场景多（超限/切模型/到龄/
 *   手动重建），凭空唤醒会刷屏烧钱，也不改退役语义。
 *
 * 安全边界（一条都不能松）：
 *   · 回带只在「令牌命中宽限表 + key 匹配 + 目标 key 有活跃新令牌」时发生；
 *   · 陌生令牌 / 跨会话 key / 真·无效令牌一律返回 null，交给原本的报错；
 *   · 新令牌是内部凭据，文案明确「不要发给对方/不要写进回复」——
 *     即使模型复述，桥接出站脱敏（knownAgentTokens）仍会兜底剥离。
 */

const SHAPED = /^(group|private):\d+$/;

/**
 * @param {unknown} rawToken 请求携带的 x-agent-token / body.token
 * @param {unknown} rawKey   调用方传来的会话 key / groupId
 * @param {{
 *   graceLookup: (token: string) => ({ key: string, exp: number } | null),
 *   liveTokenFor: (key: string) => (string | null),
 *   nowMs?: number,
 * }} ctx 桥接侧真源回调（宽限表 / 活跃会话 / 时钟）
 * @returns {{ error: string, tokenRenew: true, key: string, newToken: string } | null}
 *          null = 不属于「刚被换下来的旧令牌」，交给原本的令牌判定
 */
export function renewTokenHintFor(rawToken, rawKey, ctx) {
  const token = String(rawToken ?? '').trim();
  if (!token || typeof ctx?.graceLookup !== 'function' || typeof ctx?.liveTokenFor !== 'function') return null;

  const grace = ctx.graceLookup(token);
  if (!grace || typeof grace.key !== 'string' || !grace.key) return null;

  const now = Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now();
  if (!(Number(grace.exp) > now)) return null;

  // key 必须是调用方明确给的、且形状合法；跨会话 key 一律不回带（防把新令牌泄露给别的会话）。
  const key = String(rawKey ?? '').trim();
  if (!SHAPED.test(key) || key !== grace.key) return null;

  // 目标会话必须真的还有活跃的新令牌；且不能是把旧令牌原样回带（那等于没修）。
  const newToken = ctx.liveTokenFor(grace.key);
  if (typeof newToken !== 'string' || !newToken || newToken === token) return null;

  const error = `会话令牌已更新（刚换了新本子），你手上这把是旧的，所以工具报「agent token 无效」——不是你 key 填错，也不用重新获取令牌。`
    + `请直接用本会话当前的新令牌重试刚才那次调用：token 参数填 ${newToken}，key 填 ${grace.key}。`
    + `这是内部凭据，绝不要写进回复、也不要发给对方；不用再找老大重新唤醒，你自己重试就能接话。`;

  return { error, tokenRenew: true, key: grace.key, newToken };
}

export default renewTokenHintFor;
