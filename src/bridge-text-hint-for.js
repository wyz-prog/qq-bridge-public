// 整函数搬出：textHintFor（11 行，原 src/bridge.js L10243~L10253）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTextHintFor(deps) {
  const logThrottled = deps.logThrottled;
  const OCR_ENABLED = deps.OCR_ENABLED;
  const ocrMod = deps.ocrMod;

  async function textHintFor(buffer) {
    if (!OCR_ENABLED || !buffer?.length) return '';
    try {
      if (!ocrMod) ocrMod = await import('./ocr.mjs');
      const result = await ocrMod.recognizeText(buffer);
      return ocrMod.formatTextHint(result);
    } catch (error) {
      logThrottled('ocr:fail', 10 * 60_000, `[vision] 本地OCR跳过：${error?.message ?? error}`);
      return '';
    }
  }

  return textHintFor;
}
