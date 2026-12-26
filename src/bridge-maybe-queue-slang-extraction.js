// 整函数搬出：maybeQueueSlangExtraction（12 行，原 src/bridge.js L5835~L5846）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMaybeQueueSlangExtraction(deps) {
  const queueSlangTask = deps.queueSlangTask;
  const runSlangExtraction = deps.runSlangExtraction;
  const cfg = deps.cfg;
  const dshReady = deps.dshReady;
  const slangExtractionCooldowns = deps.slangExtractionCooldowns;
  const slangWindows = deps.slangWindows;

  function maybeQueueSlangExtraction(key) {
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    const cooldown = Number(cfg.slang?.extractCooldownMs ?? 300000);
    const last = slangExtractionCooldowns.get(key) ?? 0;
    if (Date.now() - last < cooldown) return;
    const messages = slangWindows.get(key) ?? [];
    const min = Math.max(1, Number(cfg.slang?.extractMinMessages ?? 10));
    if (messages.length < min) return;
    slangExtractionCooldowns.set(key, Date.now());
    queueSlangTask(() => runSlangExtraction(key));
  }

  return maybeQueueSlangExtraction;
}
