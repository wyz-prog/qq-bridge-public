// 整函数搬出：harvestIntoStateV2（15 行，原 src/bridge.js L15015~L15029）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHarvestIntoStateV2(deps) {
  const harvestThoughtsFromMemoryV2 = deps.harvestThoughtsFromMemoryV2;
  const log = deps.log;
  const saveSocialV2State = deps.saveSocialV2State;

  function harvestIntoStateV2(key, st) {
    try {
      const got = harvestThoughtsFromMemoryV2(st);
      if (!got.length) return 0;
      if (!Array.isArray(st.pendingThoughts)) st.pendingThoughts = [];
      st.pendingThoughts.push(...got.map((t) => ({ ...t, text: t.text.slice(0, 200) })));
      if (st.pendingThoughts.length > 20) st.pendingThoughts.splice(0, st.pendingThoughts.length - 20);
      log(`[心念] ${key} 从共同记忆捡到 ${got.length} 条：${got.map((t) => t.motivation).join('/')}`);
      try { saveSocialV2State(); } catch {}
      return got.length;
    } catch (error) {
      log(`[心念] 记忆捡取失败 ${key}: ${error?.message ?? error}`);
      return 0;
    }
  }

  return harvestIntoStateV2;
}
