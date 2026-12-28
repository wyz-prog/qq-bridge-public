// 通道能力注册表：一档在聊天场景「能不能调工具」的单一真相源（2026-12-20）。
//
// 为什么要有这一处：
//   聊天场景要求模型回结构化 tool_calls；有些 provider 走的是逆向直连旁路——
//   body 不传 tools、响应解析也不读 tool_calls，天生纯文本。这类档一旦被选成聊天主档，
//   表现就是「手底下工具全都没挂上」（工具其实已进会话 schema，是模型没产生调用）。
//   以前能力标签只散写在 config.dsh.noToolTiers 静态名单里，代码层没有通道声明，
//   沉底层（stage-04）、健康排序（gateway-routing）、对账闸（check-chain-tool-calling）
//   各认一份，口径会漂。这里收口成一处判据，三处都从这里取。
//
// 判据优先级（高 → 低）：直连通道声明 → 静态名单 → 台账实测 text-only。
// 台账第三源可插拔：旧样本（旧口径误记、探针只挂只读工具）在台账失真修清前，
// 不强制并入，避免被污染样本反向误伤可用档。

/**
 * 直连纯文本通道（provider 级）。
 * 取证依据（2026-12-20，勿凭印象扩列）：
 *  - src/raccoon/raccoon-direct-chat.js：body 只带 model/stream/messages/temperature/
 *    max_tokens，不带 tools；SSE/JSON 解析只取 delta.content / message.content，不读 tool_calls。
 *  - 社区 npm magpie-raccoon-auth（an0119，0.9.3）描述仅 "chat, models, points, daily
 *    credit status"，未提 tool calls；对比 magpie-catpaw-auth 明确写 "chat with tool calls"。
 *  - state/bridge.log 历史零 tool_calls / function_call 痕迹。
 *  - src/loomy-direct.js（2026-12-22）：body 只带 model/max_tokens/messages/stream/
 *    stream_options，不带 tools；parseSse 只取 content 兜底 reasoning_content，不读 tool_calls。
 * 新接入逆向直连旁路时，先确认上游是否回 tool_calls，再决定要不要进这个集合。
 */
export const DIRECT_TEXT_PROVIDERS = new Set(['raccoon', 'loomy-direct']);

/** 归一化成 'provider/model'。 */
function tierKey(provider, model) {
  return `${String(provider || '')}/${String(model || '')}`;
}

/** 该 provider 是否走直连纯文本旁路（不产结构化工具调用）。 */
function isDirectTextProvider(provider) {
  return DIRECT_TEXT_PROVIDERS.has(String(provider || ''));
}

/**
 * 判断一档在聊天场景是否「能调工具」。
 * @param {string} provider
 * @param {string} model
 * @param {object} [ctx]
 * @param {Set<string>} [ctx.staticNoTool] 静态 noToolTiers（'provider/model'）
 * @param {Set<string>} [ctx.ledgerTextOnly] 台账实测 text-only（'provider/model'，时效内、已校正）
 * @returns {{supportsTools:boolean, reason:'ok'|'direct-text-channel'|'static-noTool'|'ledger-text-only', tier:string}}
 */
export function tierSupportsTools(provider, model, { staticNoTool, ledgerTextOnly } = {}) {
  const tier = tierKey(provider, model);
  if (isDirectTextProvider(provider)) return { supportsTools: false, reason: 'direct-text-channel', tier };
  if (staticNoTool && staticNoTool.has(tier)) return { supportsTools: false, reason: 'static-noTool', tier };
  if (ledgerTextOnly && ledgerTextOnly.has(tier)) return { supportsTools: false, reason: 'ledger-text-only', tier };
  return { supportsTools: true, reason: 'ok', tier };
}

/** 反义：是否为纯文本兜底档。 */
export function isNoToolTier(provider, model, ctx) {
  return !tierSupportsTools(provider, model, ctx).supportsTools;
}

/** 静态名单 → Set（逐项 trim、滤空串）。 */
export function staticNoToolSet(list) {
  return new Set((Array.isArray(list) ? list : []).map((s) => String(s || '').trim()).filter(Boolean));
}

/**
 * 从实测台账筛出「纯文本兜底档」Set（provider/model）。
 * 第三源：只认 verdict === text-only；gwchat/ 是网关别名不是真档，排除；超时效剔除。
 * 台账读不了/缺字段 → 空集（fail-open，不阻断选档）。
 * @param {object} ledger 台账对象 { "provider/model": { verdict, at, sample } }
 * @param {object} [opts]
 * @param {number} [opts.now] 时间戳 ms
 * @param {number} [opts.maxAgeMs] 台账有效期，超时视为未实测
 * @returns {Set<string>}
 */
export function ledgerTextOnlySet(ledger, { now = Date.now(), maxAgeMs = 7 * 24 * 3600 * 1000 } = {}) {
  const out = new Set();
  if (!ledger || typeof ledger !== "object") return out;
  const ALIAS = /^gwchat\//;
  for (const [tier, x] of Object.entries(ledger)) {
    if (!x || x.verdict !== "text-only") continue;
    if (ALIAS.test(String(tier))) continue;
    if (x.at) {
      const t = Date.parse(x.at);
      if (!Number.isNaN(t) && now - t > maxAgeMs) continue;
    }
    out.add(String(tier));
  }
  return out;
}
