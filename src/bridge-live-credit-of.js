// 整函数搬出：liveCreditOf（21 行，原 src/bridge.js L11025~L11045）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLiveCreditOf(deps) {
  const readDumateCredits = deps.readDumateCredits;
  const quotaMonitorState = deps.quotaMonitorState;

  function liveCreditOf(provider) {
    // 2026-12-06 搭子：插件每 30s 落盘 state.json（余额 + 每个积分包的到期毫秒），
    // 比手抄台账准，且能把当天 23:59 清零的日包带进促销候选。
    if (String(provider) === 'dumate') {
      const live = readDumateCredits();
      if (live) return live;
    }
    let best = null;
    for (const [tier, v] of Object.entries(quotaMonitorState?.tiers || {})) {
      if (String(tier).split('/')[0] !== String(provider)) continue;
      const balance = Number(v?.balance);
      if (!Number.isFinite(balance)) continue;
      const at = Number(v?.balanceCacheAt || v?.at || 0);
      const live = v?.balanceLive === true;
      if (!live && !(at && Date.now() - at < 6 * 3600_000)) continue;
      if (!best || (live && !best.live) || (live === best.live && at > best.at)) {
        best = { balance, live, at, expireAt: String(v?.balanceExpireAt || ''), batches: Array.isArray(v?.balanceBatches) ? v.balanceBatches : null };
      }
    }
    return best;
  }

  return liveCreditOf;
}
