// POST /api/socialV2/send-poke —— 拍一拍（2026-12-13 第十二刀从 bridge.js 搬出）
//
// 为什么单挑这一个：它是发送族里**副作用最小**的一条（只发一个 CQ 动作码、不落媒体、不等回执），
// 但把发送族的全部守卫都走了一遍——模式、token、白名单、工具开关、暂停、静默、
// 频率上限、群成员资格、发送前二次守卫。搬它等于先把「发送链路的守卫顺序」摸清楚，
// 剩下的 send-message / send-burst 才有可能安全搬。
//
// 顺序即语义，不能整理：
//   1. key 为空 → 400（先于所有模式判断：任何模式下 key 都是必需参数）
//   2. 非 reserved2 → 403，文案里带当前模式，因为运维会照着这句话判断「是不是重启还没好」
//   3. 无 token → 403（reserved2 下发送必须带 token，这是与只读端点最大的区别）
//   4. token 无权发往该会话 → 403
//   5. 会话不在模式允许范围 → 403
//   6. 工具未启用 → 403
//   7. 二代暂停 → 403
//   8. key 格式 → 400
//   9. modeAllowed（进群白名单） → 403
//  10. 静默模式 → 403
//  11. 群聊缺 target / target 非数字 → 400
//  12. 群成员资格（问 OneBot，异步） → 403
//  13. 频率上限（每分钟/每小时） → 429
//  14. 真正发送前的二次守卫（期间可能被切模式/改白名单/开静默）
//
// 频率计数（sendTimes）有个必须保留的细节：**先记后发，发失败要回滚那一条**。
// 不先记的话并发请求能一起穿过限流；不回滚的话失败也会吃掉配额，她会被自己的失败卡住。

const KEY_RE = /^(group|private):(\d+)$/;
const POSITIVE_INT = /^[1-9]\d*$/;

/** 把一次成功的拍一拍写进她的最近消息（她读的是这段，不是 QQ 侧） */
function recordPoke(st, { kind, id, targetUserId, targetName, recentLimit }) {
  // 私聊的 targetName 由调用方按 isOwnPrivateKey 算好（老大 / 对方），群聊是成员名；
  // 这里直接用，别再从 targetUserId 推——那会让她读到一串 QQ 号，不知道拍的是谁。
  const pokeText = `[拍一拍] 你拍了拍 ${targetName}`;
  st.recentMessages.push({
    messageId: null,
    sender: '我',
    text: pokeText,
    plain: pokeText,
    tail: pokeText,
    kind: 'poke',
    quoteTargetIsSelf: false,
    // 2026-11-19 根修（老大：「戳一下她分不清谁戳的谁」）：
    // 这是她自己拍出去的动作，isOwner 必须 false——以前标 true，
    // 提示词渲染成「【管理员】我：我拍了拍你」，她读成「老大拍了我」，
    // 于是把自己下午拍的那两下算到老大头上。
    isOwner: false,
    ownerLabel: '',
    isSelf: true,
    media: [],
    hasMedia: false,
    forwardIds: [],
    hasForward: false,
    poke: { targetId: targetUserId || String(id), targetIsSelf: false, groupId: kind === 'group' ? String(id) : null },
    time: Date.now()
  });
  if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
  // 拍完一下，睡前等待的三个计时一起清零：她刚主动做了动作，不该再算「等了很久没回」。
  st.preSleepWaitSatisfiedAt = 0;
  st.preSleepWaitObservedAt = 0;
  st.preSleepWaitAccumMs = 0;
  return pokeText;
}

export function createSendPokeRoute(deps) {
  return async function handleSendPoke({ req, url }) {
    if (!(req.method === 'POST' && url.pathname === '/api/socialV2/send-poke')) return false;
    const { readBody, sendJson, currentMode, tokenCanSendTo, v2SessionAllowed, v2ToolEnabled,
      paused, modeAllowed, cfg, shouldBlockSilentReply, assertGroupMember, getSocialV2State,
      captureSendGuard, bot, resolveGroupMemberName, isOwnPrivateKey, saveSocialV2State,
      log, appendActivity } = deps;

    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const targetUserId = String(body.targetUserId ?? body.userId ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (currentMode !== 'reserved2') { sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${currentMode}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return true; }
    if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: 'reserved2 模式发送拍一拍必须携带 agent token' }, 403); return true; }
    if (!tokenCanSendTo(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (!v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (!v2ToolEnabled('sendPoke')) { sendJson({ ok: false, error: '工具未启用：qq_send_poke' }, 403); return true; }
    if (paused()) { sendJson({ ok: false, error: '二代 AI 已暂停，不能发送拍一拍' }, 403); return true; }
    const keyMatch = KEY_RE.exec(key);
    if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
    const kind = keyMatch[1];
    const id = Number(keyMatch[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
      sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
      return true;
    }
    if (shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许拍一拍' }, 403); return true; }
    if (kind === 'group' && !targetUserId) {
      sendJson({ ok: false, error: '群聊拍一拍必须指定 targetUserId（要拍的群友 QQ 号）' }, 400);
      return true;
    }
    if (targetUserId && !POSITIVE_INT.test(targetUserId)) {
      sendJson({ ok: false, error: 'targetUserId 必须是正整数 QQ 号' }, 400);
      return true;
    }
    // 群聊必须确认目标确实是本群成员（私聊天然只有双方，无需校验）。
    if (kind === 'group') {
      const memberError = await assertGroupMember(id, targetUserId);
      if (memberError) { sendJson({ ok: false, error: memberError }, 403); return true; }
    }

    const st = getSocialV2State(key);
    const sendCfg = cfg.socialV2?.send ?? {};
    const now = Date.now();
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
      sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
      return true;
    }
    st.sendTimes.push(now);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    // 成员校验是异步的（要问 OneBot）；期间操作者可能切模式/改白名单/开静默。
    // 拍一拍此前完全没有发送守卫，这里补上：真正发之前再确认一次。
    const sendGuard = captureSendGuard(key);
    try {
      sendGuard();
      if (shouldBlockSilentReply(key)) {
        const blocked = new Error('静默模式已开启，当前不允许拍一拍');
        blocked.statusCode = 403;
        throw blocked;
      }
      if (kind === 'group') {
        await bot.raw('group_poke', { group_id: id, user_id: Number(targetUserId) });
      } else {
        // 私聊拍一拍：send_poke 自动路由到当前私聊对象
        await bot.raw('send_poke', { user_id: id });
      }
      st.lastActionAt = now;
      st.lastAiReplyAt = now;
      st.wakeConfig.noActionCount = 0;
      // 2026-11-19：群聊写名字不写 QQ 号（她读到一串数字根本不知道拍的是谁）。
      // 私聊对端就是老大时直接写「老大」，别写「对方」让她去猜。
      const targetName = kind === 'group'
        ? (await resolveGroupMemberName(Number(id), Number(targetUserId)) || String(targetUserId))
        : (isOwnPrivateKey(key) ? '老大' : '对方');
      const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
      recordPoke(st, { kind, id, targetUserId, targetName, recentLimit });
      saveSocialV2State();
      log(`[reserved2] 工具拍一拍 ${key}${kind === 'group' ? ' -> ' + targetUserId : ''}`);
      appendActivity(`${key} [reserved2] 工具拍一拍${kind === 'group' ? ' -> ' + targetUserId : ''}`);
      sendJson({ ok: true, key, kind, targetUserId: targetUserId || String(id) });
    } catch (error) {
      const idx = st.sendTimes.indexOf(now);
      if (idx >= 0) st.sendTimes.splice(idx, 1);
      if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
      log(`[reserved2] 工具拍一拍失败 ${key}:`, error?.message ?? error);
      sendJson({ ok: false, error: `拍一拍失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
    }
    return true;
  };
}