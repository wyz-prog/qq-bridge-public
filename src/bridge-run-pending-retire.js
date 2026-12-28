// 整函数搬出：runPendingRetire（12 行，原 src/bridge.js L14981~L14992）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createRunPendingRetire(deps) {
  const log = deps.log;
  const retireSession = deps.retireSession;
  const reverse = deps.reverse;
  const pendingRetireKeys = deps.pendingRetireKeys;

  function runPendingRetire(sessionId) {
    try {
      const key = reverse.get(sessionId);
      if (!key || !venueOf(key).isGroup) return;
      if (!pendingRetireKeys.has(key)) return;
      pendingRetireKeys.delete(key);
      log(`[reserved2] 回合结束 → 执行待轮换 ${key}（重建会话以压缩唤醒前缀）`);
      retireSession(key);
    } catch (error) {
      log('[reserved2] 待轮换执行失败：', error?.message ?? error);
    }
  }

  return runPendingRetire;
}
