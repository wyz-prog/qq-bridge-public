// 整函数搬出：startQuotaMonitor（70 行，原 src/bridge.js L15534~L15603）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartQuotaMonitor(deps) {
  const log = deps.log;
  const modelChainCursor = deps.modelChainCursor;
  const logThrottled = deps.logThrottled;
  const path = deps.path;
  const fs = deps.fs;
  const spawn = deps.spawn;
  const __dirname = deps.__dirname;
  const loadQuotaMonitorState = deps.loadQuotaMonitorState;
  const chainPolicy = deps.chainPolicy;
  const scheduleQuotaProbe = deps.scheduleQuotaProbe;
  const quotaMonitorState = deps.quotaMonitorState;
  const runQuotaMonitor = deps.runQuotaMonitor;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  // quotaMonitorTimer 被 main 里的 scheduleQuotaProbe 就地改写，按值注入会让「已在跑」的幂等闸门失效。
  const getQuotaMonitorTimer = deps.getQuotaMonitorTimer;
  const getQuotaRecoveryTimer = deps.getQuotaRecoveryTimer;
  const setQuotaRecoveryTimer = deps.setQuotaRecoveryTimer;

  function startQuotaMonitor() {
    if (getQuotaMonitorTimer()) return;
    loadQuotaMonitorState();
    const policy = chainPolicy();
    // 首轮延迟 3 分钟：避开桥接刚启动时的请求高峰（补投、重建会话都在这时候）
    // force=true：state 里的 lastRunAt 是上一个进程留下的，按 180 分钟间隔会把它当成「刚探过」
    // 而白等一整轮；启动首轮应该真跑一次（每日上限仍生效）。
    // 跑完再 scheduleQuotaProbe()：从实际完成时刻排下一轮，杜绝相位差吞轮。
    const first = setTimeout(() => {
      void runQuotaMonitor(true)
        .catch((e) => log(`[quota] 首轮监测异常：${e?.message ?? e}`))
        .finally(scheduleQuotaProbe);
    }, 3 * 60_000);
    first.unref?.();
    // ── 降级态加密复测（2026-11-04）──────────────────────────────────────
    // 「降级是即时的，探测却要等 20 分钟」是光标卡在低档的另一个根因。
    // 只要还有会话的光标不在链头，就把探测间隔压到 5 分钟——1 token 一次，成本可忽略。
    setQuotaRecoveryTimer(setInterval(() => {
      try {
        const demoted = [...modelChainCursor.values()].some((v) => Number(v) > 0);
        if (!demoted) {
          logThrottled('quota-recovery-nodemote', 30 * 60_000, '[quota] 降级复测跳过：当前无会话降级光标');
          return;
        }
        if (Date.now() - Number(quotaMonitorState.lastRunAt || 0) < chainPolicy().demotedProbeIntervalMs) {
          logThrottled('quota-recovery-cool', 30 * 60_000, '[quota] 降级复测跳过：距上次探测不足 5 分钟');
          return;
        }
        void runQuotaMonitor(true, { fastCycle: true }).catch((e) => log(`[quota] 降级态复测异常：${e?.message ?? e}`));
      } catch {
        /* 复测失败不影响主流程 */
      }
    }, 60_000));
    getQuotaRecoveryTimer().unref?.();
    log(`[quota] 额度主动监测已启动（常规 ${Math.round(policy.probeIntervalMs / 60000)} 分钟一轮；逐档探针；有会话降级时缩短到 ${Math.round(policy.demotedProbeIntervalMs / 60000)} 分钟；保护名单：${[...policy.protectedProviders].join(',') || '无'}）`);

    // ── 每日码道签到闸门（2026-11-16，老大要求「不用我手动」）已删除（2026-11-27 码道不可用）──
    // 签到脚本、10 分钟重试、4 小时保活一并摘除；果办/灵犀/天翼/魔搭的调度不受影响。

    // ── 每日「人性化」训练跑批（2026-11-23，老大要求「不要外部定时，改成每天」）────────
    // 形状照抄签到：进程内每 10 分钟看一次「今天跑过没」，没跑就在后台跑一次 daily。
    // 不用 schtasks（本机被安全策略禁）也不用外部排程；daily 自己按本地日期在
    // state/persona-train/state.json 打 lastDailyRunDate，重复触发是幂等的。
    // 失败不写戳，下一个 10 分钟自动重试，所以「今天没跑成」不会静默丢一整天。
    const PT_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'persona-train.mjs');
    const PT_STATE = path.resolve(__dirname, '..', 'state', 'persona-train', 'state.json');
    let ptLastTry = 0;
    const maybeDailyPersonaTrain = () => {
      try {
        if (!fs.existsSync(PT_SCRIPT)) return;
        const today = new Date().toLocaleDateString('sv-SE'); // 本地日期（UTC 会在凌晨算错天）
        let st = null;
        try { st = JSON.parse(fs.readFileSync(PT_STATE, 'utf8').replace(/^\uFEFF/, '')); } catch { /* 没跑过 */ }
        // 只认「今天已经完整跑完」：跑到一半崩掉不会写 lastDailyRunDate，会被这里补跑。
        if (st?.lastDailyRunDate === today) return;
        if (Date.now() - ptLastTry < 10 * 60 * 1000) return;
        ptLastTry = Date.now();
        const child = spawn(process.execPath, [PT_SCRIPT, 'daily'], {
          cwd: path.resolve(__dirname, '..'),
          detached: true, stdio: 'ignore', windowsHide: true
        });
        child.on('error', () => { /* 静默：训练失败不能影响聊天 */ });
        child.unref();
        log('[persona-train] 今天还没跑，后台触发一次（日报/周报/月报按各自周期出）');
      } catch { /* 静默 */ }
    };
    setTimeout(maybeDailyPersonaTrain, 120_000).unref?.();
    const personaTrainTimer = setInterval(maybeDailyPersonaTrain, 10 * 60_000);
    personaTrainTimer.unref?.();
  }

  return startQuotaMonitor;
}
