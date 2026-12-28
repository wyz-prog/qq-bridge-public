// 整函数搬出：queryGroupMuteV2（34 行，原 src/bridge.js L11196~L11229）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createQueryGroupMuteV2(deps) {
  const cfg = deps.cfg;
  const selfUserId = deps.selfUserId;

  async function queryGroupMuteV2(groupId) {
    const base = String(cfg.snowluma?.httpUrl || '').replace(/\/+$/, '');
    if (!base || !selfUserId) return null;
    const headers = {
      'content-type': 'application/json',
      ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
    };
    const call = async (action, body) => {
      try {
        const res = await fetch(`${base}/${action}`, {
          method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8000)
        });
        const j = await res.json().catch(() => ({}));
        return j?.retcode === 0 ? (j.data || {}) : null;
      } catch { return null; }
    };
    const [group, me] = await Promise.all([
      call('get_group_info', { group_id: Number(groupId), no_cache: true }),
      call('get_group_member_info', { group_id: Number(groupId), user_id: Number(selfUserId), no_cache: true })
    ]);
    if (!group && !me) return null; // 网关不通/没权限：别把"查不到"当成"没禁言"写进状态
    const now = Date.now();
    const untilSelf = Number(me?.shut_up_timestamp) > 0 ? Number(me.shut_up_timestamp) * 1000 : 0;
    // group_all_shut：0=未开全员禁言；正数=限时全员禁言的结束时间戳（秒）；-1=长期全员禁言
    const allRaw = Number(group?.group_all_shut);
    const untilAll = allRaw > 0 ? allRaw * 1000 : (allRaw === -1 ? now + 365 * 24 * 3600 * 1000 : 0);
    const until = Math.max(untilSelf, untilAll);
    return {
      until: until > now ? until : 0,
      scope: until > now ? (untilAll >= untilSelf && untilAll > now ? 'all' : 'self') : '',
      groupName: String(group?.group_name || ''),
      checkedAt: now
    };
  }

  return queryGroupMuteV2;
}
