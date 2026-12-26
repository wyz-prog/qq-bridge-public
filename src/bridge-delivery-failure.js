// 第 76 刀：把 deliverPromptNow 的「投递失败处理」块搬出。
// 原文 src/bridge.js L21598~L21631（34 行），依赖 16 个。
//
// 语义：DSH 拒收（accepted.result.ok=false）时如何收尾。
// 三条铁律：① 超限静默换本、不往聊天贴系统话；② 模型侧故障不贴原文；③ 第三方会话不转发内部报错。
export function createDeliveryFailureHandler({
  shouldAuditKey,
  SENSITIVE_RE,
  isPromptOverflowError,
  recoverPromptOverflow,
  appendActivity,
  isModelSideReject,
  logThrottled,
  log,
  isOwnPrivateKey,
  recordDeliveryFailure,
  shouldNoticeDelivery,
  sendToQQ,
}) {
  /**
   * @param {object} args
   * @param {object} args.opts
   * @param {object} args.social
   * @param {string} args.key
   * @param {string} args.sessionId
   * @param {object} args.accepted  api.sessions.prompt 的返回
   * @returns {Promise<{ok:false, error:string, overflow?:boolean}>}
   */
  return async function handleDeliveryFailure({ opts, social, key, sessionId, accepted }) {
    if (opts.farewell) social.exitingSessions.delete(sessionId);
    const errText = `${accepted.result.error.code}: ${accepted.result.error.message}`;
    const safeErrText = shouldAuditKey(key) && SENSITIVE_RE.test(errText) ? '（含敏感信息，已隐藏）' : errText;
    if (isPromptOverflowError(errText)) {
      const recovered = recoverPromptOverflow(key);
      // 不再把「换个新本子」这类系统话发到聊天里（2026-10-31 老大反馈）。
      // 那句话在截图里就是一句「⚠️ 这段对话我记太多了，换个新本子，下条消息我重新接。」
      // —— 对方看到的是故障通知，不是聊天。换本是内部动作，静默做完，下一条自然接上。
      log(`[overflow] ${key} 上下文超限：${recovered ? '已静默换新会话，下条消息自动接上' : '自动换本被冷却挡住，需人工看单条长度'}`);
      appendActivity(`${key} 上下文超限，${recovered ? '已静默换会话' : '换本被冷却挡住'}`);
      return { ok: false, error: safeErrText, overflow: true };
    }
    if (!opts.silent) {
      if (isModelSideReject(errText)) {
        // 模型侧故障不往聊天里贴原文（2026-11-04），只留一条节流日志。
        logThrottled(`reject:${key}`, 60_000, `⚠️ 投递被拒（模型侧，已静默不转发）(${key})：${errText.slice(0, 120)}`);
        return { ok: false, error: safeErrText };
      }
      // 好友/群里不贴内部故障原文（2026-11-16 实据：gateway 的 resume failed 堆栈被当消息
      // 发进了好友私聊「大叔」，对方看到的是一段「⚠️ 消息未被接受：gateway/internal: …」）。
      // 只有我方自己的窗口才提示，第三方一律静默，等她下一条自然接上。
      if (isOwnPrivateKey(key)) {
        // 失败先记台账（杂项管家可见），第三方会话不再把内部报错原文发进聊天（2026-11-16）。
        recordDeliveryFailure(key, safeErrText);
        if (isOwnPrivateKey(key) && shouldNoticeDelivery(key, safeErrText)) await sendToQQ(key, `⚠️ 消息未被接受：${safeErrText}`);
        else if (isOwnPrivateKey(key)) logThrottled(`reject:${key}`, 60_000, `⚠️ 同类投递失败已折叠（5 分钟内只提示一次）（${key}）：${safeErrText.slice(0, 160)}`);
        else logThrottled(`reject:${key}`, 60_000, `⚠️ 投递失败已静默（第三方会话，见管家「消息投递」）(${key})：${safeErrText.slice(0, 160)}`);
      } else {
        logThrottled(`reject:${key}`, 60_000, `⚠️ 投递失败已静默（非我方会话，不转发原文）(${key})：${safeErrText.slice(0, 160)}`);
      }
    }
    return { ok: false, error: safeErrText };
  };
}