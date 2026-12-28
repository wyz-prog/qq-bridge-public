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
  const writeSessionIds = deps.writeSessionIds;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getDshReady = deps.getDshReady;
  const getLastSessionPruneDay = deps.getLastSessionPruneDay;
  const getSessionSweepRunning = deps.getSessionSweepRunning;

  /**
   * 每日一次的图像残留清理。
   *
   * 2026-12-27 改：顺序从「先 prune、后 reconcile」翻过来。
   * 老顺序里 prune 拿不到宿主清单，只能靠猜目录 —— DSH 0.3 把会话从
   * `sessions/<proj>/<id>/` 目录形态换成 `storages/session_projcache/sessions/session-<uuid>.json`
   * 单文件之后，脚本的靶子彻底空了（dry-run 实测「命中 0 个可清目录」），
   * 但日志照旧每天说跑过了，于是 2524 个文件 / 327MB 一直堆着，
   * 反过来把 DSH 启动拖到 100 秒量级（session-projection-cache 单条 20 秒）。
   * 现在先 reconcile（它本来就要读一次 session 列表）→ 把「DSH 认的 id 全集」落盘
   * → 再让 prune 带 `--ids` 跑，判据变成「磁盘上有、DSH 不认」才是无主。
   */
  function pruneOnce() {
    const pruneScript = path.join(ROOT, 'scripts', 'prune-dsh-sessions.mjs');
    const pruneMissing = typeof scriptExists === 'function' && !scriptExists(pruneScript);
    if (pruneMissing) {
      log('每日会话目录清理：跳过（ROOT 下没有 scripts/prune-dsh-sessions.mjs，属测试沙箱/干净检出）');
      return;
    }
    const idsFile = path.join(ROOT, 'state', 'dsh-session-ids.json');
    // 阈值 14 天：实测 30 天时命中只有 9 个（2528 个里 2515 个都"未满 30 天"），
    // 而堆到 327MB 的那批是 12-13/12-15 产生的，14 天正好覆盖且不碰雷点。
    execFile(process.execPath, [pruneScript, '--days=14', `--ids=${idsFile}`, '--apply'], { cwd: ROOT, timeout: 600000, windowsHide: true }, (err, stdout) => {
      // 取「命中…」那一行当结果，不要取最后一行 —— 脚本最后一行是「清理隔离区：node …」这类提示语，
      // 直接 pop 会把提示语当结果写进日志，看起来像没清（2026-12-27 实测就写出了
      // 「每日会话目录清理：清理隔离区：node scripts/prune-dsh-sessions.mjs --empty-trash」）。
      const lines = String(stdout || '').trim().split('\n').filter(Boolean);
      // 先认「已搬入」（真搬了东西的实证行），再退回「命中」（dry 摘要），最后才 pop。
      // 审查建议 2026-12-27：两行同时出现时「已搬入」信息量更大。
      const tail = lines.find((l) => l.includes('已搬入')) || lines.find((l) => l.includes('命中')) || lines.pop() || '完成';
      log(`每日会话目录清理：${err ? `失败 ${err?.message || err}` : tail}`);
      execFile(process.execPath, [pruneScript, '--empty-trash'], { cwd: ROOT, timeout: 300000, windowsHide: true }, (e2, out2) => {
        log(`会话隔离区清理：${e2 ? `失败 ${e2?.message || e2}` : String(out2 || '').trim() || '完成'}`);
      });
    });
  }

  async function sessionSweepTick() {
    const c = sessionSweepCfg();
    if (!c.enabled) return;
    const pruneDue = getLastSessionPruneDay() !== new Date().toISOString().slice(0, 10);
    if (pruneDue) setLastSessionPruneDay(new Date().toISOString().slice(0, 10));
    if (!getDshReady()) {
      log('自动清扫跳过：DSH 当前不可达（归档要走 DSH API，连上了下一轮会自动补上）');
      // 拿不到清单也照清：prune 那边白名单文件不存在就退回「引用集 + 主会话 + 14 天」三重闸。
      if (pruneDue) pruneOnce();
      return;
    }
    if (getSessionSweepRunning()) {
      log('自动清扫跳过：上一轮还没跑完（通常意味着 DSH 响应慢，不叠罗汉）');
      if (pruneDue) pruneOnce();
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
      // ② 对账标题，顺手把宿主清单落盘给 prune 当判据（详见 pruneOnce 的注释）。
      try {
        const titles = await reconcileSessionTitles();
        if (titles?.renamed) log(`自动清扫：会话标题对账改正 ${titles.renamed} 个`);
        if (Array.isArray(titles?.ids) && titles.ids.length > 0) {
          try {
            // 目录创建交给注入的 writeSessionIds（它知道自己的工作目录），这里只管传路径和数据。
            writeSessionIds(path.join(ROOT, 'state', 'dsh-session-ids.json'), JSON.stringify({ at: Date.now(), ids: titles.ids }));
          } catch (error) {
            log(`会话清单落盘失败（本轮 prune 不带白名单，靠引用集兜底）：${error?.message ?? error}`);
          }
        }
      } catch (error) {
        log(`自动清扫（标题对账）异常（不影响下一段）：${error?.message ?? error}`);
      }
      // ③ 每日一次的磁盘残留清理，必须排在 ② 之后（要拿 ② 落的清单当判据）。
      if (pruneDue) pruneOnce();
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
