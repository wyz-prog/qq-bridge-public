// 整函数搬出：fileCfg（14 行，原 src/bridge.js L4371~L4384）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFileCfg(deps) {
  const path = deps.path;
  const cfg = deps.cfg;
  const DEFAULT_FILE_EXTS = deps.DEFAULT_FILE_EXTS;
  const ROOT = deps.ROOT;

  function fileCfg() {
    const f = cfg.socialV2?.file ?? {};
    const exts = Array.isArray(f.allowExt) && f.allowExt.length
      ? f.allowExt.map((x) => String(x).toLowerCase()).map((x) => (x.startsWith('.') ? x : `.${x}`))
      : DEFAULT_FILE_EXTS;
    return {
      enabled: f.enabled !== false,
      dir: path.resolve(ROOT, String(f.dir ?? 'files')),
      maxBytes: Number(f.maxBytes) > 0 ? Number(f.maxBytes) : 50 * 1024 * 1024,
      maxPerMinute: Number(f.maxPerMinute) >= 0 ? Number(f.maxPerMinute) : 3,
      maxPerHour: Number(f.maxPerHour) >= 0 ? Number(f.maxPerHour) : 20,
      allowExt: exts
    };
  }

  return fileCfg;
}
