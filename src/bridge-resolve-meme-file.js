// 整函数搬出：resolveMemeFile（10 行，原 src/bridge.js L3348~L3357）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveMemeFile(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const getMemeRootReal = deps.getMemeRootReal;
  const ROOT = deps.ROOT;

  function resolveMemeFile(rel) {
    const rootReal = getMemeRootReal();
    if (!rootReal) return null;
    const candidate = path.resolve(ROOT, String(rel || ''));
    let real;
    try { real = fs.realpathSync.native(candidate); } catch { return null; }
    if (!real.startsWith(rootReal + path.sep)) return null;
    try { if (!fs.statSync(real).isFile()) return null; } catch { return null; }
    return real;
  }

  return resolveMemeFile;
}
