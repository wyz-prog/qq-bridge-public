// 整函数搬出：modelPickerSnapshot（81 行，原 src/bridge.js L17314~L17394）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createModelPickerSnapshot(deps) {
  const tierLoadSnapshot = deps.tierLoadSnapshot;
  const desktopPickerStatus = deps.desktopPickerStatus;
  const providerLoadSnapshot = deps.providerLoadSnapshot;
  const resolveModelChain = deps.resolveModelChain;
  const tierConcurrencyLimit = deps.tierConcurrencyLimit;
  const providerConcurrencyLimit = deps.providerConcurrencyLimit;
  const isTierBlocked = deps.isTierBlocked;
  const TIER_CONCURRENCY_ACTIVE_MS = deps.TIER_CONCURRENCY_ACTIVE_MS;
  const tierCapPenalty = deps.tierCapPenalty;

  function modelPickerSnapshot() {
    const now = Date.now();
    const load = tierLoadSnapshot();
    const desktop = desktopPickerStatus();
    // 桌面占用按档叠加，再按 provider 汇总（同一个账号的并发是共享的，桌面也算）。
    const desktopByProv = new Map();
    if (desktop) {
      for (const [tier, n] of Object.entries(desktop.inflight)) {
        const p = String(tier).split('/')[0];
        desktopByProv.set(p, (desktopByProv.get(p) || 0) + Number(n || 0));
      }
    }
    const provLoad = providerLoadSnapshot(load);
    for (const [p, n] of desktopByProv) provLoad.set(p, (provLoad.get(p) || 0) + n);

    // 档位全集 = 正在被占用的 ∪ 正在受惩罚的 ∪ 各条链上的。
    // 缺任一类都会在清单里漏项，漏掉的档在下拉里就会「永远可选」。
    const tierSet = new Set(load.keys());
    for (const t of tierCapPenalty.keys()) tierSet.add(t);
    // 空 key 走群聊链；其余按已知前缀各取一遍，合并成全集。
    for (const k of ['', 'group:', 'private:', 'internal:', 'housekeeping:', 'slang:learner']) {
      try {
        for (const t of resolveModelChain(k)) tierSet.add(`${t.provider}/${t.model}`);
      } catch { /* 某条链解析失败不影响其它链，宁可少一项也别整个端点 500 */ }
    }
    const tiers = [...tierSet].sort().map((tier) => {
      const provider = String(tier).split('/')[0];
      const pen = tierCapPenalty.get(tier);
      const limit = tierConcurrencyLimit(tier);
      const bridgeInUse = load.get(tier) || 0;
      const desktopInUse = desktop ? Number(desktop.inflight[tier] || 0) : 0;
      const inUse = bridgeInUse + desktopInUse;
      const providerLimit = providerConcurrencyLimit(provider);
      const providerInUse = provLoad.get(provider) || 0;
      const tierFull = inUse >= limit;
      const provFull = !!providerLimit && providerInUse >= providerLimit;
      const blocked = isTierBlocked(tier);
      const reasons = [];
      if (blocked) reasons.push('blocked');
      if (tierFull) reasons.push('tier-full');
      if (provFull) reasons.push('provider-full');
      return {
        tier,
        provider,
        model: String(tier).slice(provider.length + 1),
        limit,
        inUse,
        bridgeInUse,
        desktopInUse, // 桌面侧本进程正在跑几路（插件回传）
        providerLimit, // 0 = 未设上限
        providerInUse,
        saturated: tierFull || provFull,
        blocked,
        selectable: reasons.length === 0,
        reason: reasons.join('+'),
        penaltyUntil: pen && Number(pen.until) > now ? Number(pen.until) : 0,
      };
    });
    return {
      ok: true,
      at: now,
      activeMs: TIER_CONCURRENCY_ACTIVE_MS,
      tiers,
      // 桌面侧到底在干什么：没装插件 / 刚重启（没回传）时这里是 null，
      // 此时「可选」只代表桥接视角，别当成全局结论。
      desktop: desktop
        ? {
            at: desktop.at,
            ageMs: desktop.ageMs,
            pid: desktop.pid,
            version: desktop.version,
            mode: desktop.mode,
            inflightTotal: Object.values(desktop.inflight).reduce((a, b) => a + Number(b || 0), 0),
            inflight: desktop.inflight,
            hidden: desktop.hidden,
            providers: desktop.providers,
            aliases: desktop.aliases,
          }
        : null,
    };
  }

  return modelPickerSnapshot;
}
