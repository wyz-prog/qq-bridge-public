// 整函数搬出：backupTick（35 行，原 src/bridge.js L16125~L16159）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBackupTick(deps) {
  const path = deps.path;
  const newestBackupMtime = deps.newestBackupMtime;
  const spawn = deps.spawn;
  const log = deps.log;
  const cfg = deps.cfg;
  const setBackupBusy = deps.setBackupBusy;
  const ROOT = deps.ROOT;
  const scriptExists = deps.scriptExists;

  const getBackupBusy = deps.getBackupBusy;
  function backupTick() {
    const b = cfg.backup ?? {};
    if (b.enabled === false || getBackupBusy()) return;
    const dir = path.resolve(ROOT, b.dir || 'backups');
    const now = Date.now();
    const hotGap = Math.max(15, Number(b.intervalMin) || 120) * 60_000;
    const fullGap = Math.max(1, Number(b.fullEveryDays) || 1) * 24 * 60 * 60_000;
    const newestAny = newestBackupMtime(dir, 'bridge-');
    const newestFull = newestBackupMtime(dir, 'bridge-full-');
    // full 优先：full 本来就包含 hot 的全部内容，既然要跑就别再单独跑一次 hot。
    let mode = '';
    if (now - newestFull >= fullGap) mode = 'full';
    else if (now - newestAny >= hotGap) mode = 'hot';
    if (!mode) return;

    setBackupBusy(true);
    const backupScript = path.join(ROOT, 'scripts', 'backup.mjs');
    // 2026-12-20：ROOT 下没有备份脚本时优雅跳过，不再起子进程去撞 MODULE_NOT_FOUND。
    // 现场：test-audit-bridge 的 harness 把 ROOT 指到临时目录（沙箱里没有 scripts/），
    // 备份 tick 每次都 spawn 一个 node 去跑不存在的脚本 → 每轮启动刷一条
    // 「[备份] full 失败（退出码 1）：Cannot find module」噪声，覆盖率白盒批因此不稳。
    // 这一类「脚本一定在 ROOT/scripts 下」的假设都走这个判据，别再用报错兜底。
    if (typeof scriptExists === 'function' && !scriptExists(backupScript)) {
      setBackupBusy(false);
      log('[备份] 跳过：ROOT 下没有 scripts/backup.mjs（干净检出/测试沙箱）');
      return;
    }
    const args = [backupScript, '--quiet'];
    if (mode === 'full') args.push('--full');
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => {
      err += String(d);
      if (err.length > 4000) err = err.slice(-4000);
    });
    child.on('error', (e) => {
      setBackupBusy(false);
      log(`[备份] 起不来：${e.message}`);
    });
    child.on('exit', (code) => {
      setBackupBusy(false);
      const gap = newestAny ? `距上次 ${((now - newestAny) / 3600000).toFixed(1)} 小时` : '首次备份';
      if (code === 0) log(`[备份] ${mode} 完成（${gap}）`);
      else log(`[备份] ${mode} 失败（退出码 ${code}）：${err.trim().slice(0, 300) || '无输出'}`);
    });
  }

  return backupTick;
}
