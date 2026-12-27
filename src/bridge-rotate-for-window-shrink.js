// 整函数搬出：rotateForWindowShrink（26 行，原 src/bridge.js L13117~L13142）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRotateForWindowShrink(deps) {
  const windowShrinkRotatedAt = deps.windowShrinkRotatedAt;
  const logThrottled = deps.logThrottled;
  const log = deps.log;
  const dropStickySession = deps.dropStickySession;
  const retireSession = deps.retireSession;
  const state = deps.state;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  function rotateForWindowShrink(key, ctxTokens, nextWin, nextTier) {
    const now = Date.now();
    const last = Number(windowShrinkRotatedAt.get(key) || 0);
    // 半小时内只换一次：降级可能几分钟内连跳两档，不能每档都换一次本子（她会碎成片）。
    if (now - last < 30 * 60_000) {
      logThrottled(`shrunk:${key}`, 10 * 60_000,
        `[modelChain] ${key} 上下文 ${Math.round(ctxTokens / 1000)}K 装不进 ${nextTier}（${Math.round(nextWin / 1000)}K），但半小时内已换过会话：这次交给 DSH 压缩`);
      return false;
    }
    windowShrinkRotatedAt.set(key, now);
    // 延后到当前事件处理完之后：此刻正在处理该会话的 turn/end，
    // 立刻 retire 会和事件流迭代打架（与 recoverPromptOverflow 同一个理由）。
    setTimeout(() => {
      try {
        const old = state.sessions[key];
        if (!old) return;
        dropStickySession(key);
        retireSession(key);
        bumpModelSelectionEpoch();
        log(`♻️ [modelChain] ${key} 上下文 ${Math.round(ctxTokens / 1000)}K 装不进 ${nextTier}（${Math.round(nextWin / 1000)}K）：已静默换新会话（尾巴会带过去），下条消息用全新上下文接上`);
      } catch (error) {
        log(`[modelChain] 降级保护换会话失败（忽略，退回 DSH 压缩）：${error?.message ?? error}`);
      }
    }, 0);
    return true;
  }

  return rotateForWindowShrink;
}
