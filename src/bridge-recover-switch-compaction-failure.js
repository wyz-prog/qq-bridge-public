// 整函数搬出：recoverSwitchCompactionFailure（38 行，原 src/bridge.js L14735~L14772）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecoverSwitchCompactionFailure(deps) {
  const modelTierFailAt = deps.modelTierFailAt;
  const modelChainCursor = deps.modelChainCursor;
  const modelChainDemotedAt = deps.modelChainDemotedAt;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const log = deps.log;
  const logThrottled = deps.logThrottled;
  const currentContextTokens = deps.currentContextTokens;
  const pickBiggerWindowTier = deps.pickBiggerWindowTier;
  const clampKindCeiling = deps.clampKindCeiling;
  const resolveModelChain = deps.resolveModelChain;
  const ensureChatModel = deps.ensureChatModel;
  const scheduleCapacityRetry = deps.scheduleCapacityRetry;
  const recoverPromptOverflow = deps.recoverPromptOverflow;
  const saveModelChainState = deps.saveModelChainState;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  function recoverSwitchCompactionFailure(key, sessionId, msg) {
    // 2026-12-18：`summary is not smaller than the shadowed content (481>=481)` 不是
    // 「目标档窗口装不下」，而是「被遮蔽的那一段本身太小，摘要压不到更小」—— 等于没必要压。
    // DSH 把它当失败抛出来，旧逻辑一律按「压缩守卫拦下」处理：去找更大窗口档、找不到就换本子。
    // 实测 12-17 23:2x~12-18 00:39 连打 14 次，每次都在把会话往新本子上搬（记忆白丢）。
    // 内容根本没超窗口，所以这里直接判良性：保持原模型，不升档、不换本子、不冷却任何档。
    if (/summary is not smaller than the shadowed content/i.test(String(msg ?? ''))) {
      logThrottled(`switch-compact-tiny:${key}`, 30 * 60_000,
        `[modelChain] ${key} 换档压缩被判「摘要不比原文小」（被压段太小，等于没必要压）→ 良性，保持原模型，不升档也不换本子`);
      return false;
    }
    const blockedName = (/Cannot switch to ([^\s:]+)/.exec(String(msg ?? '')) || [])[1] || '';
    // 记一笔「刚失败过」：pickBiggerWindowTier / 升档都会跳过它，避免又被拉回这个 131K 档
    // 再撞同一面墙（MODEL_CHAIN_RESTORE_MS 内自动失效）。
    if (blockedName) modelTierFailAt.set(blockedName, Date.now());
    // 2026-11-20：升档要按「装得下当前上下文」挑，同时别把会话档往小窗口塞。
    // ctx 取最近一轮的真实 prompt 长度（token 账本），取不到按 0（不额外约束）。
    const ctxTokens = currentContextTokens(key);
    const bigger = pickBiggerWindowTier(key, { needTokens: Math.ceil(ctxTokens * 1.05) });
    if (bigger) {
      const idx = clampKindCeiling(key, bigger.index);
      const chain = resolveModelChain(key);
      modelChainCursor.set(key, idx);
      modelChainDemotedAt.set(key, Date.now());
      saveModelChainState();
      bumpModelSelectionEpoch();if (sessionId) {
        modelAppliedSessions.delete(sessionId);
        void ensureChatModel(sessionId, key).catch(() => {});
      }
      log(`[modelChain] ${key} 切档被压缩守卫拦下（目标 ${blockedName || '(未知)'} 窗口装不下，摘要 ${'≥'} 溢出量）→ 升到更大窗口档 ${chain[idx]?.provider ?? bigger.provider}/${chain[idx]?.model ?? bigger.model}（${bigger.window}）`);
      const seconds = scheduleCapacityRetry(key);
      log(`[overflow] ${key} 切档压缩失败，${seconds}s 后按新窗口档重试`);
      return true;
    }
    // 2026-11-20：链上没有一个「装得下」的档 → 再重试还是同一面墙（升档装不下、
    // 原地压缩又压不动），这才是「连续多轮失败」的兜底死胡同。直接换新会话，
    // 别把同一批消息每 60s 重投一次。recoverPromptOverflow 自带 10 分钟冷却。
    if (ctxTokens > 0) {
      const reset = recoverPromptOverflow(key);
      logThrottled(`switch-compact-reset:${key}`, 5 * 60_000,
        `[modelChain] ${key} 切档压缩失败且链上无装得下 ${ctxTokens} tokens 的档 → ${reset ? '已静默换新会话（归档记忆不丢）' : '10 分钟内刚换过会话，先人工看一眼单条内容是否过长'}`);
      if (reset) return true;
    }
    logThrottled(`switch-compact:${key}`, 5 * 60_000,
      `[modelChain] ${key} 切档被压缩守卫拦下（目标 ${blockedName || '(未知)'}），但链上已无更大窗口档 —— 保持原模型，不隔离任何档`);
    return false;
  }

  return recoverSwitchCompactionFailure;
}
