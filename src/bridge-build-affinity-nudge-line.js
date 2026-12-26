// 整函数搬出：buildAffinityNudgeLine（17 行，原 src/bridge.js L3844~L3860）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildAffinityNudgeLine(deps) {
  const resolveAffinityConfig = deps.resolveAffinityConfig;
  const pickRoastProbe = deps.pickRoastProbe;
  const buildGrudgeNudge = deps.buildGrudgeNudge;
  const log = deps.log;
  const cfg = deps.cfg;
  const affinityStore = deps.affinityStore;

  function buildAffinityNudgeLine(key, st) {
    const acfg = resolveAffinityConfig(cfg);
    if (!acfg.enabled) return '';
    if (cfg.socialV2?.roast?.enabled !== false) {
      // 窗口里已有正在进行的攻击 → roast nudge 全权接管（含档位），这里不重复注入。
      if (pickRoastProbe(st.recentMessages, { lookback: Math.max(1, Math.min(30, Number(cfg.socialV2?.roast?.lookback) || 8)) })) return '';
    }
    // 2026-11-17 老大入账：低好感的记仇提示同样对老先生效（怼人档位仍走 tier0 硬保护）。
    const last = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])]
      .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我')
      .pop();
    if (!last) return '';
    const score = affinityStore.displayOf(key, String(last.sender || ''), acfg);
    const nudge = buildGrudgeNudge({ sender: String(last.sender || ''), score, acfg });
    if (nudge) log(`[好感] ${key} 「${last.sender}」好感 ${Math.round(score)}，注入记仇提示 ${nudge.length} 字`);
    return nudge;
  }

  return buildAffinityNudgeLine;
}
