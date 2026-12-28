// 整函数搬出：listGroupMembersForAt（27 行，原 src/bridge.js L15354~L15380）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createListGroupMembersForAt(deps) {
  const groupAtMembersCache = deps.groupAtMembersCache;
  const onebotHttpAction = deps.onebotHttpAction;
  const GROUP_AT_MEMBERS_TTL_MS = deps.GROUP_AT_MEMBERS_TTL_MS;
  const bot = deps.bot;

  async function listGroupMembersForAt(groupId) {
    const gid = String(groupId);
    const hit = groupAtMembersCache.get(gid);
    if (hit && Date.now() - hit.ts < GROUP_AT_MEMBERS_TTL_MS) return hit.members;
    let raw = null;
    try {
      raw = await bot.getGroupMemberList(Number(gid));
    } catch {
      // 兼容未实现 get_group_member_list 的网关：退回 HTTP 动作，两条都失败就当拿不到名单。
      try { raw = await onebotHttpAction('get_group_member_list', { group_id: Number(gid) }); } catch { raw = null; }
    }
    const list = Array.isArray(raw) ? raw : (raw?.data ?? []);
    const members = list.map((m) => ({
      userId: m?.user_id != null ? String(m.user_id) : (m?.userId != null ? String(m.userId) : ''),
      card: String(m?.card ?? '').trim(),
      nickname: String(m?.nickname ?? m?.nick ?? '').trim()
    })).filter((m) => m.userId);
    if (members.length) {
      groupAtMembersCache.set(gid, { members, ts: Date.now() });
      if (groupAtMembersCache.size > 50) {
        for (const [k, v] of groupAtMembersCache) {
          if (Date.now() - v.ts > 30 * 60 * 1000) groupAtMembersCache.delete(k);
        }
      }
    }
    return members;
  }

  return listGroupMembersForAt;
}
