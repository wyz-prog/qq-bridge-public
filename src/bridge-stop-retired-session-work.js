// 整函数搬出：stopRetiredSessionWork（17 行，原 src/bridge.js L6920~L6936）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStopRetiredSessionWork(deps) {
  const log = deps.log;
  const canArchiveSession = deps.canArchiveSession;
  const canArchiveSupersededPrivate = deps.canArchiveSupersededPrivate;
  const hideArchivedProjection = deps.hideArchivedProjection;
  const api = deps.api;
  const withTimeout = deps.withTimeout;
  const DSH_CONTROL_TIMEOUT_MS = deps.DSH_CONTROL_TIMEOUT_MS;

  function stopRetiredSessionWork(sessionId, key = '') {
    void (async () => {
      try { await withTimeout(api.stopSessionWork(sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
      catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；本地映射已撤销，请在 DSH 检查旧任务`); }
      if (!canArchiveSession(key) && !canArchiveSupersededPrivate(key, sessionId)) {
        log(`跳过归档 ${key} / ${sessionId}：私聊会话不归档（守卫生效；清扫会在 30 分钟后按安静时长再判一次）`);
        return;
      }
      try {
        await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        log(`已归档被换掉的会话 ${key} / ${sessionId}`);
        // 归档是空操作：这一步才真正让它从 DSH 界面消失（保护集/可恢复由模块保证）
        hideArchivedProjection(sessionId, '换本子退役');
      }
      catch (error) { log(`归档失效会话失败 ${key}: ${error?.message ?? error}`); }
    })();
  }

  return stopRetiredSessionWork;
}
