// 整函数搬出：maybeRestoreModelChain（45 行，原 src/bridge.js L15369~L15413）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMaybeRestoreModelChain(deps) {
  const modelChainCursor = deps.modelChainCursor;
  const sessionModelCache = deps.sessionModelCache;
  const modelChainDemotedAt = deps.modelChainDemotedAt;
  const log = deps.log;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const resolveModelChain = deps.resolveModelChain;
  const recordTierOutcome = deps.recordTierOutcome;
  const pickUpgradeTarget = deps.pickUpgradeTarget;
  const SESSION_MODEL_CACHE_TTL_MS = deps.SESSION_MODEL_CACHE_TTL_MS;
  const smartRegulate = deps.smartRegulate;
  const saveModelChainState = deps.saveModelChainState;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getState = deps.getState;

  function maybeRestoreModelChain(key) {
    if (!key) return;
    // 2026-11-07 修：旧版这里是 `if (!modelChainCursor.has(key)) return;` ——
    // 没有光标就整段跳过。可光标只会在**降级/调控改过**时才被写，
    // 于是一直没出过错的会话（实测 private:<qq-id>）成功回复从不入账、
    // smartRegulate 也从没被评估过：/api/model-health 的 tiers 恒为 0、日志里
    // 一条 [smart] 都没有。结果就是「失败会记账、成功不记账」→ 健康分只往下走。
    // 现在补一个默认光标（0 = 链头，与 modelChainIndexOf 的默认值一致，不改变选模结果）。
    if (!modelChainCursor.has(key)) modelChainCursor.set(key, 0);
    const current = modelChainIndexOf(key);
    // 成功回复是最可靠、也最实时的健康信号：立刻入账，不等下一轮 20 分钟探针。
    try {
      const chainNow = resolveModelChain(key);
      // 2026-11-07 修：成功必须记在「真正干活的那一档」上。
      // 旧版记的是光标档，而光标在失败/避让时可能已经提前跳到了下一档 ——
      // A 档干活、B 档记功，健康分越用越歪，最后「好档被记坏、坏档被记好」。
      const sid = getState()?.sessions?.[key] ? String(getState().sessions[key]) : '';
      const known = sid ? sessionModelCache.get(sid) : null;
      const fresh = known && Date.now() - Number(known.at || 0) < SESSION_MODEL_CACHE_TTL_MS;
      const onChain = fresh && known.provider && chainNow.some((e) => e.provider === known.provider && e.model === known.model);
      const served = onChain
        ? `${known.provider}/${known.model}`
        : (chainNow[current] ? `${chainNow[current].provider}/${chainNow[current].model}` : '');
      if (served) recordTierOutcome(served, 'ok');
    } catch { /* 健康打点失败绝不影响主流程 */ }
    // 实时调控优先：本轮若已按健康分避让，就不再走下面的升档，避免两个动作互相打架。
    if (smartRegulate(key)) return;
    if (current <= 0) {
      // 已在链头，清掉残留降级状态即可
      if (modelChainDemotedAt.has(key)) {
        modelChainCursor.delete(key);
        modelChainDemotedAt.delete(key);
        saveModelChainState();
      }
      return;
    }
    const target = pickUpgradeTarget(key, current);
    if (target < 0) return;
    const chain = resolveModelChain(key);
    modelChainCursor.set(key, target);
    modelChainDemotedAt.set(key, Date.now());
    saveModelChainState();
    bumpModelSelectionEpoch();
    log(`[modelChain] ${key} 升档：${chain[current].provider}/${chain[current].model} → ${chain[target].provider}/${chain[target].model}（前段档位已确认可用）`);
  }

  return maybeRestoreModelChain;
}
