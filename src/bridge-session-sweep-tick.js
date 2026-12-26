// 整函数搬出：sessionSweepTick（58 行，原 src/bridge.js L17892~L17949）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSessionSweepTick(deps) {
  const path = deps.path;
  const execFile = deps.execFile;
  const log = deps.log;
  const sessionSweepCfg = deps.sessionSweepCfg;
  const sweepSupersededBridgeSessions = deps.sweepSupersededBridgeSessions;
  const reconcileSessionTitles = deps.reconcileSessionTitles;
  const sweepOrphanMachineSessions = deps.sweepOrphanMachineSessions;
  const setLastSessionPruneDay = deps.setLastSessionPruneDay;
  const setSessionSweepRunning = deps.setSessionSweepRunning;
  const ROOT = deps.ROOT;
  const scriptExists = deps.scriptExists;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getDshReady = deps.getDshReady;
  const getLastSessionPruneDay = deps.getLastSessionPruneDay;
  const getSessionSweepRunning = deps.getSessionSweepRunning;

  async function sessionSweepTick() {
    const c = sessionSweepCfg();
    if (!c.enabled) return;
    // 每日一次：清 DSH 会话目录（2026-11-17 方案 C，老大已批准）
    // 自带清扫只归档不删目录，实测 1292 个目录里 1228 个无人引用；这里每天跑一次
    // scripts/prune-dsh-sessions.mjs：先把 30 天未写的孤儿搬进隔离区，再清 7 天前的隔离批次。
    const pruneDay = new Date().toISOString().slice(0, 10);
    if (getLastSessionPruneDay() !== pruneDay) {
      setLastSessionPruneDay(pruneDay);
      const pruneScript = path.join(ROOT, 'scripts', 'prune-dsh-sessions.mjs');
      // 2026-12-20：同 backup tick——ROOT 下没有这个脚本（测试沙箱/干净检出）就直接跳过，
      // 不要起子进程撞 MODULE_NOT_FOUND 刷噪声。
      const pruneMissing = typeof scriptExists === 'function' && !scriptExists(pruneScript);
      if (pruneMissing) {
        log('每日会话目录清理：跳过（ROOT 下没有 scripts/prune-dsh-sessions.mjs，属测试沙箱/干净检出）');
      } else {
      execFile(process.execPath, [pruneScript, '--days=30', '--apply'], { cwd: ROOT, timeout: 600000, windowsHide: true }, (err, stdout) => {
        const tail = String(stdout || '').trim().split('\n').filter(Boolean).pop() || '完成';
        log(`每日会话目录清理：${err ? `失败 ${err?.message || err}` : tail}`);
        execFile(process.execPath, [pruneScript, '--empty-trash'], { cwd: ROOT, timeout: 300000, windowsHide: true }, (e2, out2) => {
          log(`会话隔离区清理：${e2 ? `失败 ${e2?.message || e2}` : String(out2 || '').trim() || '完成'}`);
        });
      });
      }
    }
    if (!getDshReady()) {
      log('自动清扫跳过：DSH 当前不可达（归档要走 DSH API，连上了下一轮会自动补上）');
      return;
    }
    if (getSessionSweepRunning()) {
      log('自动清扫跳过：上一轮还没跑完（通常意味着 DSH 响应慢，不叠罗汉）');
      return;
    }
    setSessionSweepRunning(true);
    try {
      // ① 先收「刚被换掉的自建会话」（30 分钟门槛，判断依据是登记册，最精准）。
      //    放在全量清扫前面：这批是老大此刻正看着的噪音，优先级更高。
      try {
        const sup = await sweepSupersededBridgeSessions({ apply: true });
        if (sup?.count > 0) log(`自动清扫：命中 ${sup.count} 个被换掉的自建会话，确认已归档 ${sup.verified ?? sup.archived} 个（API 报成功 ${sup.archived}）${sup.failed?.length ? `，失败 ${sup.failed.length} 个` : ''}`);
      } catch (error) {
        log(`自动清扫（自建会话）异常（不影响下一段）：${error?.message ?? error}`);
      }
      // ② 顺带对账一次标题：新建时改名失败、或修好之前留下的默认标题会在这里被纠正。
      //    只改默认标题，人工改过的标题不动（见 reconcileSessionTitles）。
      try {
        const titles = await reconcileSessionTitles();
        if (titles?.renamed) log(`自动清扫：会话标题对账改正 ${titles.renamed} 个`);
      } catch (error) {
        log(`自动清扫（标题对账）异常（不影响下一段）：${error?.message ?? error}`);
      }
      const result = await sweepOrphanMachineSessions({ apply: true, minAgeMs: c.minAgeMs, limit: c.limit });
      const failed = Array.isArray(result?.failed) ? result.failed.length : 0;
      if (result?.count > 0) {
        // 报「台账真出现」的条数，而不是 API 报成功的条数 —— 后者可能是 no-op。
        log(`自动清扫：命中 ${result.count} 个孤儿机器会话，确认已归档 ${result.verified ?? result.archived} 个（API 报成功 ${result.archived}）${failed ? `，失败 ${failed} 个` : ''}`);
      } else {
        log('自动清扫：没有需要归档的孤儿机器会话');
      }
    } catch (error) {
      log(`自动清扫异常（下一轮自动重试）：${error?.message ?? error}`);
    } finally {
      setSessionSweepRunning(false);
    }
  }

  return sessionSweepTick;
}
