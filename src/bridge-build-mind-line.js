// 整函数搬出：buildMindLine（10 行，原 src/bridge.js L3917~L3926）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildMindLine(deps) {
  const resolveMindConfig = deps.resolveMindConfig;
  const log = deps.log;
  const cfg = deps.cfg;
  const mindStore = deps.mindStore;

  function buildMindLine(key, reason) {
    try {
      const mcfg = resolveMindConfig(cfg);
      if (!mcfg.enabled || !mcfg.includeInPrompt) return '';
      return mindStore.buildLine(key, { mcfg, full: reason === 'bootstrap' });
    } catch (error) {
      log(`[心念] 提示词生成失败：${error?.message ?? error}`);
      return '';
    }
  }

  return buildMindLine;
}
