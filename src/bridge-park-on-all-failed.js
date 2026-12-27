// 整函数搬出：parkOnAllFailed（39 行，原 src/bridge.js L15084~L15122）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createParkOnAllFailed(deps) {
  const allFailStreak = deps.allFailStreak;
  const modelFailureCooldown = deps.modelFailureCooldown;
  const logThrottled = deps.logThrottled;
  const allFailTimers = deps.allFailTimers;
  const modelChainCursor = deps.modelChainCursor;
  const log = deps.log;
  const chainPolicy = deps.chainPolicy;
  const resolveModelChain = deps.resolveModelChain;
  const isTierBlocked = deps.isTierBlocked;
  const saveModelChainState = deps.saveModelChainState;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  function parkOnAllFailed(key) {
    // 2026-11-04：固定静默 5 分钟是「永远在报错」的另一半原因——
    // 全链真的都挂掉时（额度全空 / 断网），每 5 分钟醒一次、撞一次、写一行日志，
    // 一小时 12 轮，看着就像坏了。改成指数退避：5 → 10 → 20 → 30 分钟封顶，
    // 任何一次成功回复都会把计数清零，所以正常抖动不会把间隔拉长。
    const policy = chainPolicy();
    const streak = (allFailStreak.get(key) || 0) + 1;
    allFailStreak.set(key, streak);
    const cooldown = Math.min(30 * 60_000, policy.allFailCooldownMs * Math.pow(2, Math.min(3, streak - 1)));
    const until = Date.now() + cooldown;
    // 与 scheduleCapacityRetry 取较晚者，别把更长的一次静默覆盖成 15 秒。
    if ((modelFailureCooldown.get(key) || 0) < until) modelFailureCooldown.set(key, until);
    logThrottled(`park:${key}`, 60_000, `[modelChain] ${key} 整条链暂不可用（连续第 ${streak} 次），静默 ${Math.round(cooldown / 60000)} 分钟后重评`);
    const prevTimer = allFailTimers.get(key);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => {
      allFailTimers.delete(key);
      try {
        const chain = resolveModelChain(key);
        // 不再无脑绕回 index 0：链头可能还在隔离期，回去就是再撞一次。
        // 找第一个真正可用的档；一个都没有就继续静默。
        const target = chain.findIndex((e) => !isTierBlocked(`${e.provider}/${e.model}`));
        if (target < 0) {
          logThrottled(`park-hold:${key}`, 10 * 60_000, `[modelChain] ${key} 冷却结束但整条链仍在隔离期，继续静默（等额度自然恢复）`);
          parkOnAllFailed(key);
          return;
        }
        modelChainCursor.set(key, target);
        allFailStreak.delete(key);
        saveModelChainState();
        bumpModelSelectionEpoch(); // 让 ensureChatModel 下次唤醒重新 selectModel
        log(`[modelChain] ${key} 冷却结束，回到可用档 ${chain[target].provider}/${chain[target].model} 重新评估`);
      } catch (error) {
        log(`[modelChain] ${key} 冷却后重评失败（忽略）：${error?.message ?? error}`);
      }
    }, cooldown + 1000);
    timer.unref?.();
    allFailTimers.set(key, timer);
  }

  return parkOnAllFailed;
}
