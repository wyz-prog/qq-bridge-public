// 整函数搬出：grantDesktopLease（13 行，原 src/bridge.js L3933~L3945）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGrantDesktopLease(deps) {
  const log = deps.log;
  const desktopLeaseTtlMs = deps.desktopLeaseTtlMs;
  const cfg = deps.cfg;
  const DESKTOP_LEASE_FILE = deps.DESKTOP_LEASE_FILE;
  const atomicWriteText = deps.atomicWriteText;

  function grantDesktopLease(key, why) {
    const now = Date.now();
    const until = now + desktopLeaseTtlMs();
    const body = { until, grantedAt: now, key, by: String(cfg.ownerQQ || ''), why: String(why || '').slice(0, 60) };
    try {
      atomicWriteText(DESKTOP_LEASE_FILE, JSON.stringify(body));
    } catch (error) {
      log(`[手] 写租约失败：${error?.message ?? error}`);
      return null;
    }
    log(`[手] ${key} 临时挂载 App ${Math.round((until - now) / 60000)} 分钟（老大发话：${body.why}）`);
    return body;
  }

  return grantDesktopLease;
}
