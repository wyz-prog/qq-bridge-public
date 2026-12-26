// 整函数搬出：avoidSaturatedTier（91 行，原 src/bridge.js L17909~L17999）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAvoidSaturatedTier(deps) {
  const concurrencyMovedAt = deps.concurrencyMovedAt;
  const modelChainCursor = deps.modelChainCursor;
  const logThrottled = deps.logThrottled;
  const tierLoadSnapshot = deps.tierLoadSnapshot;
  const providerLoadSnapshot = deps.providerLoadSnapshot;
  const providerConcurrencyLimit = deps.providerConcurrencyLimit;
  const tierConcurrencyLimit = deps.tierConcurrencyLimit;
  const currentContextTokens = deps.currentContextTokens;
  const chainPolicy = deps.chainPolicy;
  const isTierBlocked = deps.isTierBlocked;
  const modelWindowOf = deps.modelWindowOf;
  const CONCURRENCY_MOVE_DWELL_MS = deps.CONCURRENCY_MOVE_DWELL_MS;
  const concurrencyMoveLog = deps.concurrencyMoveLog;
  const CONCURRENCY_MOVE_MAX_PER_MIN = deps.CONCURRENCY_MOVE_MAX_PER_MIN;
  const saveModelChainState = deps.saveModelChainState;

  function avoidSaturatedTier(key, chain, index) {
    try {
      const cur = chain[index];
      if (!cur) return index;
      const curTier = `${cur.provider}/${cur.model}`;
      // 2026-12-15（防堵车）：防抖判断挪到「确认真满」之后 —— 当前档没满就不该挪；
      // 真满了也不该被防抖挡住（否则挪到一个同样满的档要白堵 30 秒）。
      const now = Date.now();
      const movedAt = Number(concurrencyMovedAt.get(key) || 0);
      const withinDwell = now - movedAt < CONCURRENCY_MOVE_DWELL_MS;
      const recentMoves = (concurrencyMoveLog.get(key) || []).filter((t) => now - t < 60_000);
      concurrencyMoveLog.set(key, recentMoves); // 顺手清过期
      const load = tierLoadSnapshot();
      const provLoad = providerLoadSnapshot(load);
      const curLoad = load.get(curTier) || 0;
      const curProv = String(cur.provider);
      const curProvCap = providerConcurrencyLimit(curProv);
      const curProvLoad = provLoad.get(curProv) || 0;
      const tierFree = curLoad < tierConcurrencyLimit(curTier);
      const provFree = !curProvCap || curProvLoad < curProvCap;
      if (tierFree && provFree) return index; // 没满，不动
      // 满了才考虑挪：只按「每分钟最多 N 次」限频，不再用时间窗一刀切。
      if (withinDwell && recentMoves.length >= CONCURRENCY_MOVE_MAX_PER_MIN) return index;
      const ctx = currentContextTokens(key);
      const need = ctx > 0 ? Math.ceil(ctx * chainPolicy().contextPreferRatio) : 0;
      for (let i = index + 1; i < chain.length; i += 1) {
        const t = chain[i];
        const tier = `${t.provider}/${t.model}`;
        if (isTierBlocked(tier)) continue;
        if ((load.get(tier) || 0) >= tierConcurrencyLimit(tier)) continue;
        // 账户维度：同一 provider 的其它档正在占用账户并发 → 这一档也不能去
        const p = String(t.provider);
        const pcap = providerConcurrencyLimit(p);
        if (pcap && (provLoad.get(p) || 0) >= pcap) continue;
        if (need > 0) {
          const w = modelWindowOf(t.provider, t.model);
          // 2026-11-20：窗口**未知**（w=0）也别赌 —— amd/DeepSeek-V4.1-Flash 就没登记窗口，
          // 旧判据直接顺延过去，DSH 切档时按真实小窗口压缩，报
          // "no safe compaction range can reduce context"，然后每 15s 重投一次、
          // 无限「升到 131K 档再被拉回 amd」（20:27~20:29 群聊实测）。
          if (!(w > 0) || w < need) continue;
        }
        modelChainCursor.set(key, i);
        concurrencyMovedAt.set(key, Date.now());
        recentMoves.push(Date.now());
        concurrencyMoveLog.set(key, recentMoves);
        saveModelChainState();
        logThrottled(`conc-move:${key}`, 60_000,
          `[concurrency] ${key} ${curTier} 已满（档内 ${curLoad}/${tierConcurrencyLimit(curTier)}${curProvCap ? `，账号 ${curProvLoad}/${curProvCap}` : ''}），顺延到 ${tier}`);
        return i;
      }
      // 2026-12-15（防堵车之二）：整条链都满时，原来「仍在当前档」（日志写「这轮会比平时慢」）。
      // 但当前档可能正好是最挤的那个（比如厂并发 1），等它就是链条最堵的走法。
      // 社区口径一致：TrueFoundry 的 least-loaded（按 in-flight 最少的走）、AWS「别把所有流量
      // 压在同一个受限后端上」、SALT 的结论更直接——排队会把瞬时过载拖成持久积压。
      // 这里改成：满员时挑「档位占用率最低且该厂还有并发」的档，把等待摊薄；挑不出来才用原档。
      let best = -1;
      let bestRatio = Infinity;
      for (let i = 0; i < chain.length; i += 1) {
        const t = chain[i];
        const tier = `${t.provider}/${t.model}`;
        if (isTierBlocked(tier)) continue;
        const p = String(t.provider);
        const pcap = providerConcurrencyLimit(p);
        if (pcap && (provLoad.get(p) || 0) >= pcap) continue; // 该厂并发已满，过去也只能排队
        if (need > 0) {
          const w = modelWindowOf(t.provider, t.model);
          if (!(w > 0) || w < need) continue; // 装不下当前上下文的不去（否则白撞压缩）
        }
        const lim = tierConcurrencyLimit(tier);
        const ratio = lim > 0 ? (load.get(tier) || 0) / lim : 0;
        if (ratio < bestRatio) { bestRatio = ratio; best = i; }
      }
      if (best >= 0 && best !== index) {
        modelChainCursor.set(key, best);
        concurrencyMovedAt.set(key, Date.now());
        recentMoves.push(Date.now());
        concurrencyMoveLog.set(key, recentMoves);
        saveModelChainState();
        logThrottled(`conc-best:${key}`, 5 * 60_000,
          `[concurrency] ${key} 整链满载 → 改走占用率最低的 ${chain[best].provider}/${chain[best].model}（${Math.round(bestRatio * 100)}%），不再压在 ${curTier} 上排队`);
        return best;
      }
      logThrottled(`conc-full:${key}`, 5 * 60_000,
        `[concurrency] ${key} 整条链都满载或不可用，仍在 ${curTier}（这轮会比平时慢）`);
      return index;
    } catch (e) {
      logThrottled('conc-error', 10 * 60_000, `[concurrency] 并发闸门异常，本轮保持原档：${e?.message ?? e}`);
      return index;
    }
  }

  return avoidSaturatedTier;
}
