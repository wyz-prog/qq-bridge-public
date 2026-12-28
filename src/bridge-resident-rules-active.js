// 整函数搬出：residentRulesActive（16 行，原 src/bridge.js L14573~L14588）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResidentRulesActive(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const RESIDENT_RULES_MARKER = deps.RESIDENT_RULES_MARKER;
  const cfg = deps.cfg;
  const getResidentRulesProbe = deps.getResidentRulesProbe;
  const setResidentRulesProbe = deps.setResidentRulesProbe;
  const ROOT = deps.ROOT;

  function residentRulesActive(st) {
    if (cfg.socialV2?.wake?.residentRules === false) return false;
    const now = Date.now();
    if (now - getResidentRulesProbe().at >= 60000) {
      let value = false;
      let mtime = 0;
      try {
        const file = path.join(ROOT, 'plugins', 'qq-agent-presets', 'presets', 'qq-chat-v2.patch.yml');
        mtime = fs.statSync(file).mtimeMs;
        value = fs.readFileSync(file, 'utf8').includes(RESIDENT_RULES_MARKER);
      } catch { value = false; mtime = 0; }
      setResidentRulesProbe({ at: now, value, mtime });
    }
    if (!getResidentRulesProbe().value) return false;
    return Number(st?.presetBootAt) >= getResidentRulesProbe().mtime;
  }

  return residentRulesActive;
}
