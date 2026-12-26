// 整函数搬出：isTierQuarantined（34 行，原 src/bridge.js L12401~L12434）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsTierQuarantined(deps) {
  const modelTierQuarantine = deps.modelTierQuarantine;
  const tierQuotaStrikes = deps.tierQuotaStrikes;
  const modelTierFailAt = deps.modelTierFailAt;
  const log = deps.log;
  const providerOf = deps.providerOf;
  const modelProviderQuarantine = deps.modelProviderQuarantine;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  function isTierQuarantined(tier) {
    const until = Number(modelTierQuarantine.get(tier) || 0);
    if (until) {
      if (Date.now() >= until) {
        modelTierQuarantine.delete(tier);
        // 2026-11-08：到期不只是「重新进候选」。旧版留着 strikes 和 failAt，
        // 升档评估的 restoreMs 安静期会把光标继续锁在链尾 —— 额度已经回来了，
        // 会话却还在用链尾那个又慢又贵的档。清掉这两个，让下一轮评估立刻能拉回链头
        // （仍受窗口 / 并发 / 近期失败护栏约束，不会硬塞回装不下的档）。
        tierQuotaStrikes.delete(tier);
        modelTierFailAt.delete(tier);
        bumpModelSelectionEpoch();
        log(`[modelChain] 档位 ${tier} 隔离到期，自动重新纳入候选（已清累犯计数与安静期，升档评估随后处理光标）`);
      } else {
        return true;
      }
    }
    const p = providerOf(tier);
    const pu = Number(modelProviderQuarantine.get(p) || 0);
    if (pu) {
      if (Date.now() >= pu) {
        modelProviderQuarantine.delete(p);
        // 同档级：别让旧的累犯计数/安静期把光标锁在链尾（见上方档级注释）。
        for (const t of modelTierFailAt.keys()) {
          if (providerOf(t) === p) { modelTierFailAt.delete(t); tierQuotaStrikes.delete(t); }
        }
        bumpModelSelectionEpoch();
        log(`[modelChain] provider ${p} 隔离到期，自动重新纳入候选（已清同厂累犯计数）`);
      } else {
        return true;
      }
    }
    return false;
  }

  return isTierQuarantined;
}
