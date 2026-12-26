// 整函数搬出：releaseTierQuarantine（39 行，原 src/bridge.js L13479~L13517）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReleaseTierQuarantine(deps) {
  const providerOf = deps.providerOf;
  const modelTierQuarantine = deps.modelTierQuarantine;
  const modelProviderQuarantine = deps.modelProviderQuarantine;
  const logThrottled = deps.logThrottled;
  const modelTierCooldown = deps.modelTierCooldown;
  const tierQuotaStrikes = deps.tierQuotaStrikes;
  const modelTierFailAt = deps.modelTierFailAt;
  const log = deps.log;
  const tiersOfProvider = deps.tiersOfProvider;
  const PING_RELEASE_TIERS = deps.PING_RELEASE_TIERS;
  const PROBE_GATE_MIN_LEFT_MS = deps.PROBE_GATE_MIN_LEFT_MS;
  const quotaMonitorState = deps.quotaMonitorState;
  const saveModelChainState = deps.saveModelChainState;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  function releaseTierQuarantine(tier, why, opts = {}) {
    const provider = providerOf(tier);
    if (opts.probe === 'ping' && !PING_RELEASE_TIERS().has(tier)) {
      const left = Math.max(
        Number(modelTierQuarantine.get(tier) || 0),
        Number(modelProviderQuarantine.get(provider) || 0),
      ) - Date.now();
      if (left > PROBE_GATE_MIN_LEFT_MS) {
        logThrottled(`probe-gate:${tier}`, 30 * 60_000,
          `[quota] ${tier} 仍在账号级额度耗尽长隔离（剩 ${Math.round(left / 3600_000)} 小时），1-token 探针不足以证明额度恢复，不提前放行（${why}）；等日切 / usage 探针 / 人工 clear`);
        return 0;
      }
    }
    let released = 0;
    // 2026-11-04：日级冷却可能是「到次日 00:05」。探针已经确认这一档能用了
    // （充值/换 key/额度提前重置），就该马上放行，而不是让用户干等到零点——
    // 这正是老大说的「我充钱了怎么还没反应」。冷却和隔离都清。
    if (modelTierCooldown.delete(tier)) released += 1;
    if (modelTierQuarantine.delete(tier)) {
      tierQuotaStrikes.delete(tier);
      released += 1;
    }
    // 探针确认可用就等于「这一档重新活了」：连升档安静期一起清，
    // 否则虽然解了隔离，restoreMs 还会把光标压在低档十分钟（2026-11-08）。
    modelTierFailAt.delete(tier);
    // provider 级隔离只有在「该 provider 全部档位都探通」时才解开；
    // 否则会出现「一档通了就把整厂放出来，剩下几档接着撞」。
    const siblings = tiersOfProvider(provider);
    const allOk = siblings.length > 0 && siblings.every((s) => {
      const r = quotaMonitorState.tiers?.[s.tier];
      return r && (r.kind === 'ok' || r.kind === 'pool');
    });
    if (allOk && modelProviderQuarantine.delete(provider)) released += 1;
    if (!released) return 0;
    saveModelChainState();
    bumpModelSelectionEpoch(); // 让下一次唤醒重新 selectModel
    log(`[quota] ${tier} 探测可用（${why}），隔离已解除（升档评估随后处理光标）`);
    return released;
  }

  return releaseTierQuarantine;
}
