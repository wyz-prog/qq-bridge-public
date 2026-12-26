// 整函数搬出：pickDowngradeTier（50 行，原 src/bridge.js L15182~L15231）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPickDowngradeTier(deps) {
  const tierHealth = deps.tierHealth;
  const chainPolicy = deps.chainPolicy;
  const tierLoadSnapshot = deps.tierLoadSnapshot;
  const providerLoadSnapshot = deps.providerLoadSnapshot;
  const isTierBlocked = deps.isTierBlocked;
  const tierProbe = deps.tierProbe;
  const recentBadCount = deps.recentBadCount;
  const tierConcurrencyLimit = deps.tierConcurrencyLimit;
  const providerConcurrencyLimit = deps.providerConcurrencyLimit;
  const modelWindowOf = deps.modelWindowOf;
  const HEALTH_UPGRADE_BLOCK_MS = deps.HEALTH_UPGRADE_BLOCK_MS;

  function pickDowngradeTier(chain, current, ctxTokens, opts = {}) {
    const policy = chainPolicy();
    const cands = [];
    // scanAll：后续无路时回绕扫全链（排除当前失败档）。见 advanceModelChain 里的说明。
    const scanAll = !!opts.scanAll;
    // strict：链尾破尾回绕专用护栏（健康 + 并发），只在 scanAll 回绕时打开。
    const strict = !!opts.strict;
    const load = strict ? tierLoadSnapshot() : null;
    const provLoad = strict ? providerLoadSnapshot(load) : null;
    const now = Date.now();
    for (let i = scanAll ? 0 : current + 1; i < chain.length; i += 1) {
      if (scanAll && i === current) continue; // 别原地打转：刚失败的档不再选
      const tier = `${chain[i].provider}/${chain[i].model}`;
      if (isTierBlocked(tier)) continue; // 隔离中 / 冷却中
      const probe = tierProbe(tier);
      // 探针明确说没额度/鉴权失败 → 别拿真实回合去撞
      if (probe && (probe.kind === 'quota' || probe.kind === 'hard')) continue;
      if (strict) {
        // ① 探针必须明确 ok：没探针佐证的档不参与回绕。
        if (!probe || probe.kind !== 'ok') continue;
        // ② 30 分钟窗口内真实失败 ≥2 次 → 这档现在真不行。
        if (recentBadCount(tierHealth.get(tier), now, HEALTH_UPGRADE_BLOCK_MS) >= 2) continue;
        // ③ 档位/账号并发已满 → 回去也是排队。
        if ((load.get(tier) || 0) >= tierConcurrencyLimit(tier)) continue;
        const p = String(chain[i].provider);
        const pcap = providerConcurrencyLimit(p);
        if (pcap && (provLoad.get(p) || 0) >= pcap) continue;
        // ④ 回绕只在免费段内进行：回头去烧付费额度（老大本人账号）比不回话更糟。
        const paid = new Set((policy.paidTiers || []).map(String));
        const paidProv = new Set((policy.paidProviders || []).map(String));
        if (paid.has(tier) || paidProv.has(p)) continue;
      }
      cands.push({
        index: i,
        tier,
        win: modelWindowOf(chain[i].provider, chain[i].model),
        okProbe: probe?.kind === 'ok' ? 1 : 0,
      });
    }
    if (!cands.length) return null;
    const fit = ctxTokens > 0
      ? cands.filter((c) => c.win > 0 && c.win >= ctxTokens * policy.contextPreferRatio)
      : [];
    if (fit.length) {
      fit.sort((a, b) => (b.okProbe - a.okProbe) || (a.index - b.index));
      return fit[0];
    }
    // 都装不下：选窗口最大的（并列时优先探针 ok、再优先靠前）
    return cands.slice().sort((a, b) => (b.win - a.win) || (b.okProbe - a.okProbe) || (a.index - b.index))[0];
  }

  return pickDowngradeTier;
}
