// 整函数搬出：startBackupLoop（13 行，原 src/bridge.js L13663~L13675）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartBackupLoop(deps) {
  const log = deps.log;
  const backupTick = deps.backupTick;
  const cfg = deps.cfg;
  const BACKUP_SCAN_MS = deps.BACKUP_SCAN_MS;

  function startBackupLoop() {
    const b = cfg.backup ?? {};
    if (b.enabled === false) {
      log('[备份] 已关闭（config.backup.enabled=false）');
      return;
    }
    // 起来先别急着备：刚启动时磁盘 IO 已经不少，等 2 分钟再扫第一轮。
    const kick = setTimeout(backupTick, 120_000);
    kick.unref?.();
    const iv = setInterval(backupTick, BACKUP_SCAN_MS);
    iv.unref?.();
    log(`[备份] 自动备份已挂上：每 ${Math.max(15, Number(b.intervalMin) || 120)} 分钟查一次，超期就打包`);
  }

  return startBackupLoop;
}
