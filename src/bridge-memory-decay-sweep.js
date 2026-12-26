// 整函数搬出：memoryDecaySweep（19 行，原 src/bridge.js L14160~L14178）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMemoryDecaySweep(deps) {
  const resolveForgetConfig = deps.resolveForgetConfig;
  const decayTopics = deps.decayTopics;
  const decayImpressions = deps.decayImpressions;
  const log = deps.log;
  const saveSocialV2State = deps.saveSocialV2State;
  const getMemoryDecaySweeping = deps.getMemoryDecaySweeping;
  const setMemoryDecaySweeping = deps.setMemoryDecaySweeping;
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;

  function memoryDecaySweep() {
    if (getMemoryDecaySweeping()) return;
    setMemoryDecaySweeping(true);
    try {
      const fcfg = resolveForgetConfig(cfg);
      if (fcfg.enabled === false) return;
      let dirty = false;
      const now = Date.now();
      for (const st of socialV2.conversations.values()) {
        if (decayTopics(st.activeTopics, fcfg, now)) dirty = true;
        if (decayImpressions(st.memberImpressions, fcfg, now)) dirty = true;
      }
      if (dirty) saveSocialV2State();
    } catch (err) {
      log(`记忆遗忘清扫异常：${err?.message ?? err}`);
    } finally {
      setMemoryDecaySweeping(false);
    }
  }

  return memoryDecaySweep;
}
