// 整函数搬出：resyncDshBaseUrl（75 行，原 src/bridge.js L23434~L23508）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResyncDshBaseUrl(deps) {
  const resolveDshApiPort = deps.resolveDshApiPort;
  const log = deps.log;
  const path = deps.path;
  const clearAllTurnMarkers = deps.clearAllTurnMarkers;
  const collectors = deps.collectors;
  const spawnButlerAuto = deps.spawnButlerAuto;
  const readConfigObject = deps.readConfigObject;
  const ROOT = deps.ROOT;
  const atomicWriteJson = deps.atomicWriteJson;
  const flushButlerNotification = deps.flushButlerNotification;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const turnLastEventAt = deps.turnLastEventAt;
  const turnLeaseNoted = deps.turnLeaseNoted;
  const turnHardLimitNoted = deps.turnHardLimitNoted;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const pendingWakeSince = deps.pendingWakeSince;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getState = deps.getState;
  const getApi = deps.getApi;
  const getCfg = deps.getCfg;
  const getLastDshPortProbeAt = deps.getLastDshPortProbeAt;
  const setLastDshPortProbeAt = deps.setLastDshPortProbeAt;

  async function resyncDshBaseUrl(force) {
    // 节流：tasklist + netstat 一次约 280ms。空流时会「立刻探一次 + 下一轮开头再探一次」，
    // 3 秒内的重复探测没有意义（端口不会这么快又变），直接复用上次结果。
    if (!force && Date.now() - getLastDshPortProbeAt() < 3000) return false;
    setLastDshPortProbeAt(Date.now());
    let port = null;
    try {
      // 必须用「探活版」：DSH 桌面版同一进程会开两个口，其中一个是纯静态服务，
      // 对 /getApi()/ 回 404。只按「第一个监听端口」选，就会连上它、然后一直 0 帧。
      port = await resolveDshApiPort();
    } catch (error) {
      log(`[mux] DSH 端口探测失败：${error?.message ?? error}`);
      return false;
    }
    if (!port) return false;
    const want = `http://127.0.0.1:${port}`;
    if (want === getApi().baseUrl) return false;
    const from = getApi().baseUrl;
    getApi().baseUrl = want;
    getApi().invalidateAuth();
    if (getCfg().dsh) getCfg().dsh.baseUrl = want;
    // 落盘：让 config.json、外部 watchdog、下次启动看到的是同一个真实地址。
    // 热重载只会 Object.assign 回同一个值，不会再打架。
    //
    // ⚠️ 2026-11-11 治本（管家落地时挖出的根因）：以前这里直接
    //    atomicWriteJson('config.json', getCfg())
    // getCfg() 是桥**启动时**读进内存的归一化对象；启动之后别人往 config.json 新增的顶层键
    // （onebotProvider / onebot / butler …）内存里根本没有，于是每换一次 DSH 端口就把整份
    // 配置覆盖成「启动时的快照」，静默吞掉所有新增键 —— 昨晚补回的键就是这样反复丢的，
    // 误差还一度被误判成「某个一次性脚本按 schema 重建」。
    // 现在改成：从磁盘读全量 → 只改 dsh.baseUrl → 原子写回，其余键一律不动。
    let portPersisted = false;
    try {
      const diskCfg = readConfigObject(path.join(ROOT, 'config.json'));
      if (diskCfg.dsh && typeof diskCfg.dsh === 'object' && !Array.isArray(diskCfg.dsh)) {
        diskCfg.dsh.baseUrl = want;
        atomicWriteJson(path.join(ROOT, 'config.json'), diskCfg);
        portPersisted = true;
      }
    } catch (error) {
      // 写盘失败不影响本次重连（与旧行为一致），但要留痕，别再静默。
      log(`[mux] 端口落盘失败（不影响本次重连）：${error?.message ?? error}`);
    }
    log(`[mux] DSH 端口已变化 ${from} -> ${want}：就地切换并重铸凭据（不重启桥接，保住会话上下文）`);
    // DSH 重启：旧实例里在跑的回合全死了，必须清掉桥接侧的回合标记，否则它们变成
    // 「僵尸回合」一直判忙、新消息被暂存积压（见 clearAllTurnMarkers 的注释）。
    // 只在确实有标记要清时才动，避免启动时白清一遍。
    if (v2TurnStartAt.size > 0) {
      const cleared = Object.keys(getState()?.sessions || {}).length;
      clearAllTurnMarkers({
        state: getState(), v2TurnStartAt, collectors, turnLastEventAt, turnLeaseNoted, turnHardLimitNoted,
        pendingWakeKeys, pendingWakeSince,
        stopSessionWork: (sid) => { try { return getApi().stopSessionWork(sid); } catch { return undefined; } },
      });
      log(`[mux] DSH 重启：已清 ${cleared} 个会话的僵尸回合标记，解除积压锁`);
    }
    // 事件驱动巡检：端口对齐会重写 config.json，这正是「启动后新增的键被吞」的高发时刻。
    // 只在这里多跑一次 --auto（1.5s 级、异步、不阻塞 mux 重连），由 butler-trigger 与
    // 启动巡检共享 60s 节流，DSH 频繁换端口也不会连着 spawn 一串管家。
    // 刻意不在写盘失败时触发：磁盘没变，巡检也查不出这次的差异。
    if (portPersisted && getCfg()?.butler?.enabled !== false) {
      try {
        spawnButlerAuto({
          root: ROOT,
          reason: 'DSH 端口对齐',
          trigger: 'portalign',
          log,
          onDone: () => void flushButlerNotification(),
        });
      } catch (e) {
        log(`[butler] 端口对齐巡检未能启动：${e?.message ?? e}`);
      }
    }
    return true;
  }

  return resyncDshBaseUrl;
}
