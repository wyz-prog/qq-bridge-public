// 整函数搬出：shieldInboundPrompt（9 行，原 src/bridge.js L9746~L9754）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createShieldInboundPrompt(deps) {
  const isInboundRedactEnabled = deps.isInboundRedactEnabled;
  const shieldIfEnabled = deps.shieldIfEnabled;
  const inboundShield = deps.inboundShield;
  const mergePlaceholders = deps.mergePlaceholders;
  const log = deps.log;
  const cfg = deps.cfg;

  function shieldInboundPrompt(key, promptText) {
    if (!isInboundRedactEnabled(cfg)) return promptText;
    const r = shieldIfEnabled(promptText, cfg);
    if (!r.placeholders.length) return promptText;
    const prev = inboundShield.get(key);
    inboundShield.set(key, { map: mergePlaceholders(prev?.map, r), at: Date.now() });
    log(`[pii-shield] ${key} 输入侧脱敏 ${r.placeholders.length} 处（${[...new Set(r.placeholders.map((p) => p.kind))].join('/')}）`);
    return r.text;
  }

  return shieldInboundPrompt;
}
