// 整函数搬出：recordTierOutcome（31 行，原 src/bridge.js L12854~L12884）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordTierOutcome(deps) {
  const tierHealth = deps.tierHealth;
  const streaksFromEvents = deps.streaksFromEvents;
  const smartRegulateCfg = deps.smartRegulateCfg;
  const scheduleTierHealthSave = deps.scheduleTierHealthSave;

  function recordTierOutcome(tier, kind, latencyMs = 0, weight = 1) {
    if (!tier) return null;
    const now = Date.now();
    const win = smartRegulateCfg().windowMs;
    const s = tierHealth.get(tier) || { events: [], streakOk: 0, streakBad: 0, lastAt: 0, lastOkAt: 0, ewmaMs: 0 };
    s.events = s.events.filter((e) => now - Number(e.t || 0) < win);
    const w = Number(weight);
    s.events.push({
      t: now,
      kind: String(kind || 'other'),
      ms: Math.max(0, Number(latencyMs) || 0),
      // 2026-11-15：weight < 1 = 「弱信号」（探针 1-token 的结论）。它参与打分但打折，
      // 且**不计入连击**——否则一轮探针 ok 就能伪造三连好、一次探针失败就能伪造连败。
      ...(Number.isFinite(w) && w > 0 && w !== 1 ? { w } : {}),
    });
    if (s.events.length > 40) s.events = s.events.slice(-40);
    s.lastAt = now;
    if (kind === 'ok') s.lastOkAt = now;
    // 连成/连败只用强信号（真实回合）派生；探针的弱信号不参与连击。
    const solid = s.events.filter((e) => Number(e?.w ?? 1) >= 1);
    const streaks = streaksFromEvents(solid);
    s.streakOk = streaks.streakOk;
    s.streakBad = streaks.streakBad;
    const ms = Math.max(0, Number(latencyMs) || 0);
    if (ms > 0) s.ewmaMs = s.ewmaMs ? s.ewmaMs * 0.8 + ms * 0.2 : ms;
    tierHealth.set(tier, s);
    // 落盘（节流 30s）。typeof 探测是为了让「按行切段 + new Function」的离线用例
    // 在沙箱里也能跑同一份实现——那里没有 scheduleTierHealthSave。
    if (typeof scheduleTierHealthSave === 'function') scheduleTierHealthSave();
    return s;
  }

  return recordTierOutcome;
}
