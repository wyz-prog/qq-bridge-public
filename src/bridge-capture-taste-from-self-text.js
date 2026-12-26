// 整函数搬出：captureTasteFromSelfText（17 行，原 src/bridge.js L10058~L10074）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCaptureTasteFromSelfText(deps) {
  const captureTasteFromText = deps.captureTasteFromText;
  const log = deps.log;
  const tasteEnabled = deps.tasteEnabled;
  const tasteCfg = deps.tasteCfg;
  const tasteStore = deps.tasteStore;

  function captureTasteFromSelfText(key, text) {
    try {
      if (!tasteEnabled()) return;
      const tcfg = tasteCfg();
      if (tcfg.autoCapture === false) return;
      const s = String(text ?? '').trim();
      if (!s) return;
      // 系统通知/管家播报不是"她的口味"
      if (/^(⚠️|【管家】|【系统|\[系统|\*\*\[系统)/.test(s)) return;
      const saved = captureTasteFromText(tasteStore, s, { cfg: tcfg, key });
      if (saved.length) {
        log(`[好恶·自动] ${key} 长出 ${saved.map((x) => `${x.thing}(${x.sentiment > 0 ? '+' : ''}${x.sentiment})`).join('、')}`);
      }
    } catch (err) {
      log('[好恶·自动] 抓取失败（不影响发送）：' + String(err?.message ?? err));
    }
  }

  return captureTasteFromSelfText;
}
