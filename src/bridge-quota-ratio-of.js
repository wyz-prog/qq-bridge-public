// 整函数搬出：quotaRatioOf（22 行，原 src/bridge.js L12257~L12278）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createQuotaRatioOf(deps) {
  const loadQuotaMonitorState = deps.loadQuotaMonitorState;
  const quotaMonitorState = deps.quotaMonitorState;

  function quotaRatioOf(provider) {
    try {
      if (!quotaMonitorState.tiers || !Object.keys(quotaMonitorState.tiers).length) loadQuotaMonitorState();
    } catch { /* 读不到就当作未知 */ }
    let worst = null;
    for (const [tier, v] of Object.entries(quotaMonitorState.tiers || {})) {
      if (String(tier).split('/')[0] !== String(provider)) continue;
      for (const r of [Number(v?.ratio), Number(v?.reqRatio)]) {
        if (Number.isFinite(r)) worst = worst == null ? r : Math.max(worst, r);
      }
      // 2026-11-15：没有 ratio 但有积分余额的档（码道 / 果办 / 灵犀这类探针 skip 的档），
      // 用「积分已花掉的比例」当额度利用率。不补这一步，智能跳档对它们完全是瞎的：
      // 积分只剩 3% 也照跳过去，余额满格的反而拿不到「额度还闲着」的加分。
      const bal = Number(v?.balance);
      const total = Number(v?.balanceTotal);
      if (Number.isFinite(bal) && Number.isFinite(total) && total > 0) {
        const used = Math.max(0, Math.min(1, 1 - bal / total));
        worst = worst == null ? used : Math.max(worst, used);
      }
    }
    return worst;
  }

  return quotaRatioOf;
}
