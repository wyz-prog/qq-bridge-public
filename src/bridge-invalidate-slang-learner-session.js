// 整函数搬出：invalidateSlangLearnerSession（19 行，原 src/bridge.js L5922~L5940）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createInvalidateSlangLearnerSession(deps) {
  const fs = deps.fs;
  const summarizeAndDeleteSlangSession = deps.summarizeAndDeleteSlangSession;
  const archiveMachineSession = deps.archiveMachineSession;
  const getSlangLearnerSessionId = deps.getSlangLearnerSessionId;
  const setSlangLearnerSessionId = deps.setSlangLearnerSessionId;
  const learnerWaiters = deps.learnerWaiters;
  const learnerCollectors = deps.learnerCollectors;
  const learnerSessions = deps.learnerSessions;
  const SLANG_SESSION_FILE = deps.SLANG_SESSION_FILE;

  function invalidateSlangLearnerSession() {
    // 如果在途任务仍在使用旧会话，先保留 learnerSessions 以便事件继续被消费；
    // 没有等待/收集中的旧会话才从集合移除。
    const oldId = getSlangLearnerSessionId();
    setSlangLearnerSessionId(null);
    // 2026-10-30：老大定了口径 —— 黑话会话**可以删**，但删除前必须摘要入库。
    // 这里是全部失效路径的共同出口，所以这也是防止「又堆出 92 个孤儿」的唯一位置：
    // 完全释放的旧会话不再只是归档（归档还会继续占位），而是摘要后立即清除。
    const stillBusy = oldId && (learnerWaiters.has(oldId) || learnerCollectors.has(oldId));
    if (oldId && !stillBusy) {
      learnerSessions.delete(oldId);
      // 异步执行，不阻塞失效流程；摘要/删除失败也只是回到「留着」这个旧行为上。
      void summarizeAndDeleteSlangSession(oldId);
    } else {
      // 还有在途任务在用它：这轮绝不能删，按老办法归档藏起来即可。
      archiveMachineSession(oldId, 'slang-agent');
    }
    try { fs.unlinkSync(SLANG_SESSION_FILE); } catch {}
  }

  return invalidateSlangLearnerSession;
}
