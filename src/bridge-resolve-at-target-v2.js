// 整函数搬出：resolveAtTargetV2（41 行，原 src/bridge.js L17655~L17695）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveAtTargetV2(deps) {
  const atMemberLabel = deps.atMemberLabel;
  const normalizeAtName = deps.normalizeAtName;
  const listGroupMembersForAt = deps.listGroupMembersForAt;
  const selfUserId = deps.selfUserId;
  const AT_NAME_MAX_CHARS = deps.AT_NAME_MAX_CHARS;

  async function resolveAtTargetV2(key, kind, convId, { atUserId, atName } = {}) {
    const uidRaw = atUserId === undefined || atUserId === null ? '' : String(atUserId).trim();
    const nameRaw = atName === undefined || atName === null ? '' : String(atName).trim();
    if (!uidRaw && !nameRaw) return { atUserId: null, atName: null };
    if (kind === 'private') throw new Error('私聊不能 @ 人（QQ 私聊没有 @ 这回事），把 atUserId / atName 去掉再发');
    if (uidRaw && nameRaw) throw new Error('atUserId 和 atName 只能给一个：知道 QQ 号就给 atUserId，只记得名字就给 atName');
    if (uidRaw) {
      // 只允许正整数 QQ 号，禁止 @all —— 避免被滥用成 @全体成员。
      if (!/^\d+$/.test(uidRaw)) throw new Error('atUserId 必须是纯数字 QQ 号（不能填名字，也不能填 all）；要按名字点名请改用 atName');
      if (String(uidRaw) === String(selfUserId || '')) throw new Error('不用 @ 自己');
      const members = await listGroupMembersForAt(convId);
      const hit = members.find((m) => m.userId === uidRaw);
      // 拿不到名单（网关不支持）时放行：@ 一个数字号本身危害有限，把功能卡死才是真问题；
      // 能拿到名单时必须校验，否则她填错一位数就会 @ 到群外陌生人。
      if (members.length && !hit) {
        throw new Error(`QQ ${uidRaw} 不在这个群里，@ 不出去。只记得名字的话改用 atName`);
      }
      return { atUserId: uidRaw, atName: hit ? atMemberLabel(hit) : null };
    }
    if (nameRaw.length > AT_NAME_MAX_CHARS) {
      throw new Error(`atName 太长了（上限 ${AT_NAME_MAX_CHARS} 字），只写对方的群名片或昵称`);
    }
    if (/^(all|everyone|全体成员|所有人|全员|全体)$/i.test(nameRaw)) throw new Error('不支持 @ 全体成员，只能是具体某个人');
    const members = await listGroupMembersForAt(convId);
    if (!members.length) {
      throw new Error('拿不到这个群的成员名单，暂时没法按名字 @；知道 QQ 号的话改用 atUserId');
    }
    const want = normalizeAtName(nameRaw);
    const exact = members.filter((m) => normalizeAtName(m.card) === want || normalizeAtName(m.nickname) === want);
    // 精确命中优先；没有才退回包含匹配（她常只记得名字的一部分）。
    const hits = exact.length
      ? exact
      : members.filter((m) => normalizeAtName(m.card).includes(want) || normalizeAtName(m.nickname).includes(want));
    if (hits.length === 1) return { atUserId: hits[0].userId, atName: atMemberLabel(hits[0]) };
    if (!hits.length) {
      const sample = members.slice(0, 8).map(atMemberLabel).filter(Boolean).join('、');
      throw new Error(`群里没找到「${nameRaw}」。成员名大概是：${sample}……（要完整名单调 qq_get_group_members）`);
    }
    const cand = hits.slice(0, 6).map((m) => `${atMemberLabel(m)}(${m.userId})`).join('、');
    throw new Error(`「${nameRaw}」对上 ${hits.length} 个人：${cand}。想 @ 谁就用 atUserId 填那串 QQ 号`);
  }

  return resolveAtTargetV2;
}
