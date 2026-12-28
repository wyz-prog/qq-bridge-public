// 整函数搬出：fetchPeerDisplayName（26 行，原 src/bridge.js L13471~L13496）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createFetchPeerDisplayName(deps) {
  const logThrottled = deps.logThrottled;
  const queryGroupMuteV2 = deps.queryGroupMuteV2;
  const onebotHttpAction = deps.onebotHttpAction;

  async function fetchPeerDisplayName(key) {
    const text = String(key || '');
    const venue = venueOf(text);
    if (venue.isGroup) {
      const gid = String(text).split(':')[1];
      try {
        const info = await queryGroupMuteV2(gid);
        const name = String(info?.groupName || '').trim();
        if (name) return name.slice(0, 30);
      } catch { /* 查不到就不命名 */ }
      return '';
    }
    if (venue.isPrivate) {
      const uid = Number(String(text).split(':')[1]);
      if (!Number.isFinite(uid) || uid <= 0) return '';
      try {
        const resp = await onebotHttpAction('get_stranger_info', { user_id: uid, no_cache: true }, { timeoutMs: 6000 });
        const data = resp?.data || {};
        const name = String(data.remark || data.nickname || '').trim();
        if (name) return name.slice(0, 30);
      } catch (error) {
        logThrottled(`peer-name:${key}`, 10 * 60_000, `会话 ${key} 取账号名失败（不影响建会话，稍后自动补）：${error?.message ?? error}`);
      }
      return '';
    }
    return '';
  }

  return fetchPeerDisplayName;
}
