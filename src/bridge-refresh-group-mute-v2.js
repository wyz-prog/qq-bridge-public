// 整函数搬出：refreshGroupMuteV2（18 行，原 src/bridge.js L10181~L10198）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createRefreshGroupMuteV2(deps) {
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const queryGroupMuteV2 = deps.queryGroupMuteV2;
  const saveSocialV2State = deps.saveSocialV2State;
  const MUTE_QUERY_TTL_MS = deps.MUTE_QUERY_TTL_MS;

  async function refreshGroupMuteV2(key, { force = false } = {}) {
    if (!venueOf(key).isGroup) return null;
    const st = getSocialV2State(key);
    const cached = st.mute && typeof st.mute === 'object' ? st.mute : null;
    if (!force && cached && Date.now() - Number(cached.checkedAt || 0) < MUTE_QUERY_TTL_MS) return cached;
    const fresh = await queryGroupMuteV2(String(key).split(':')[1]);
    if (!fresh) return cached; // 查不到就沿用旧结论，别因为一次网络抖动就"以为解禁了"
    const wasMuted = Number(cached?.until || 0) > Date.now();
    const nowMuted = Number(fresh.until || 0) > Date.now();
    st.mute = fresh;
    saveSocialV2State();
    if (wasMuted !== nowMuted) {
      log(nowMuted
        ? `[mute] ${key} 机器人被禁言${fresh.scope === 'all' ? '（全员）' : ''}，到 ${new Date(fresh.until).toLocaleString('zh-CN', { hour12: false })}`
        : `[mute] ${key} 禁言已解除`);
    }
    return fresh;
  }

  return refreshGroupMuteV2;
}
