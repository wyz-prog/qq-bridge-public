// 整函数搬出：canArchiveSupersededPrivate（12 行，原 src/bridge.js L6756~L6767）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createCanArchiveSupersededPrivate(deps) {
  const sessionFileMtime = deps.sessionFileMtime;
  const sessionRetentionCfg = deps.sessionRetentionCfg;
  const state = deps.state;

  function canArchiveSupersededPrivate(key, sessionId, probe = {}) {
    const retention = sessionRetentionCfg();
    if (!retention.archiveSupersededPrivate) return false;
    if (!venueOf(key).isPrivate) return false;
    const reg = state.bridgeSessions && typeof state.bridgeSessions === 'object' ? state.bridgeSessions[sessionId] : null;
    if (!reg) return false; // 不是桥接建的（GUI 手开 / 别的链路）→ 一律不碰
    const live = Object.values(state.sessions || {}).includes(sessionId);
    if (live) return false; // 还有 key 指着它 = 活会话
    const mtime = Number.isFinite(probe.mtime) ? Number(probe.mtime) : sessionFileMtime(sessionId);
    if (!mtime || Date.now() - mtime < retention.quietMs) return false; // 刚有活动
    return true;
  }

  return canArchiveSupersededPrivate;
}
