// 整函数搬出：providerFromErrorType（8 行，原 src/bridge.js L11399~L11406）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createProviderFromErrorType(deps) {
  const GENERIC_ERROR_TYPES = deps.GENERIC_ERROR_TYPES;

  function providerFromErrorType(msg) {
    const m = /"type"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(String(msg ?? ''));
    if (!m) return '';
    const raw = m[1].toLowerCase();
    const base = raw.replace(/_error$/, '');
    if (!base || GENERIC_ERROR_TYPES.has(raw) || GENERIC_ERROR_TYPES.has(base)) return '';
    return base;
  }

  return providerFromErrorType;
}
