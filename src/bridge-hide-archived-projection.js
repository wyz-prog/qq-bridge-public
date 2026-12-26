// 整函数搬出：hideArchivedProjection（10 行，原 src/bridge.js L6751~L6760）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHideArchivedProjection(deps) {
  const HOME_SESSION_SID = deps.HOME_SESSION_SID;
  const shouldHideSessionProjection = deps.shouldHideSessionProjection;
  const hideSessionProjection = deps.hideSessionProjection;
  const log = deps.log;
  const state = deps.state;

  function hideArchivedProjection(sessionId, why) {
    try {
      const protectedIds = new Set([HOME_SESSION_SID, ...Object.values(state.sessions || {})]);
      if (!shouldHideSessionProjection({ sessionId, protectedIds })) return;
      const r = hideSessionProjection(sessionId);
      if (r.moved) log(`已隐藏归档会话投影 ${sessionId}（${why}）-> ${r.to}`);
    } catch (error) {
      log(`隐藏归档投影失败 ${sessionId}（${why}）：${error?.message ?? error}`);
    }
  }

  return hideArchivedProjection;
}
