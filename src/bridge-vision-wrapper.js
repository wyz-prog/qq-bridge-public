// 第 77 刀：把 ensureChatModel 的「视觉 twin route 勾选」块搬出。
// 原文 src/bridge.js L19818~L19867（50 行），依赖 22 个。
//
// 语义：本轮档看不见图时，把会话切到 `<provider>-vision` twin route（等价于 DSH 桌面版勾「✓ 识图」）。
// 成功返回 'applied'；route 没注册则记一次否定缓存并返回 null，交给主循环用普通档。
export function createVisionWrapperApplier({
  visionWrapperFor,
  unwrap,
  api,
  modelAppliedSessions,
  modelSelectionEpoch,
  sessionModelCache,
  writeAppliedBaseline,
  sessionModelReadCache,
  sessionOnVisionModel,
  sessionStickyVision,
  log,
  logThrottled,
  VISION_TWIN_MISSING,
}) {
  /**
   * @param {object} args
   * @param {string} args.sessionId
   * @param {object} args.picked
   * @param {string} args.provider
   * @param {string} args.model
   * @param {any} args.effort
   * @param {boolean} args.needVision
   * @param {string} args.key
   * @param {string} args.sig
   * @returns {Promise<'applied'|null>}
   */
  return async function applyVisionWrapper({ sessionId, picked, provider, model, effort, needVision, key, sig }) {
    const wrapperProvider = visionWrapperFor(picked);
    if (!wrapperProvider) return null;
    // twin route 存在不代表一定吃得下 reasoningEffort：2026-11-05 23:06 实测
    // modelscope-vision/ZhipuAI/GLM-5.2 带 low 被拒（普通档却接受）。所以和下面
    // 主循环用同一套口径 —— 报「does not support reasoning effort」就去掉再试一次，
    // 别因为一个参数把这一档的「✓ 识图」白白丢掉。
    let wrapperEffort = effort;
    let wrapperError = null;
    for (let wAttempt = 1; wAttempt <= 2; wAttempt += 1) {
      try {
        const w = unwrap(await api.sessions.selectModel({ sessionId, provider: wrapperProvider, model, reasoningEffort: wrapperEffort }), 'session.selectModel');
        modelAppliedSessions.set(sessionId, { sig, epoch: modelSelectionEpoch });
        // 归因必须记「原档」：wrapper 只是同一档的识图包装，不能让失败算到 <x>-vision 头上
        // （否则模型链隔离/额度统计会多出一个根本不存在的档）。
        sessionModelCache.set(sessionId, { provider, model, at: Date.now(), actualProvider: String(w?.selected?.provider || wrapperProvider), actualModel: String(w?.selected?.model || model) });
        writeAppliedBaseline(sessionId, key, String(w?.selected?.provider || wrapperProvider), String(w?.selected?.model || model), wrapperEffort ?? effort);
        sessionModelReadCache.delete(sessionId);
        sessionOnVisionModel.set(sessionId, false);
        if (needVision) {
          sessionStickyVision.set(sessionId, {
            key, provider: String(w?.selected?.provider || wrapperProvider),
            model: String(w?.selected?.model || model), effort: wrapperEffort ?? effort, at: Date.now(),
          });
        }
        log(`[vision] ${provider}/${model} 看不见图 → 已打开「✓ 识图」（${String(w?.selected?.provider || wrapperProvider)}/${model}）`);
        return 'applied';
      } catch (error) {
        wrapperError = error;
        const wMsg = String(error?.message ?? error ?? '');
        if (/does not support reasoning effort/i.test(wMsg) && wrapperEffort != null) {
          wrapperEffort = undefined;
          continue;
        }
        break;
      }
    }
    const msg = String(wrapperError?.message ?? wrapperError ?? '');
    // 结构性缺失（route 根本没注册）才记否定缓存。像「会话忙」「请求被取消」这类
    // 一次性失败不记 —— 那会把一次偶发故障变成整个进程都不再尝试勾识图。
    if (/model-unavailable|model\s*not\s*found|unknown model|no such model|route .*not (?:found|registered)/i.test(msg)) {
      if (!VISION_TWIN_MISSING.has(`${provider}/${model}`)) {
        VISION_TWIN_MISSING.add(`${provider}/${model}`);
        // 只报一次，之后静默跳过：这句本来就该是「一次性的诊断」，
        // 不该每轮唤醒都刷一遍（原来靠 logThrottled 10 分钟压着，仍是噪音）。
        log(`[vision] ${provider} 没有 ${wrapperProvider} 孪生 route（不在 vision-router.wrappedProviders）→ 本进程内不再尝试勾识图，该档照常以普通 route 跑`);
      }
    }
    logThrottled(`vision-wrapper:${wrapperProvider}`, 10 * 60_000,
      `[vision] 识图 route ${wrapperProvider} 不可用，已退回 ${provider}（识图不打开）：${msg.slice(0, 140)}`);
    // 不算模型链失败，继续走原来的普通档 selectModel（它自带 effort 兜底）。
    return null;
  };
}