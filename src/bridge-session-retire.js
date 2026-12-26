// 整函数搬出：retireSession（102 行，原 src/bridge.js L8920~L9021）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRetireSession(deps) {
  const keyContextCache = deps.keyContextCache;
  const collectors = deps.collectors;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const sessionOnVisionModel = deps.sessionOnVisionModel;
  const sessionStickyVision = deps.sessionStickyVision;
  const crypto = deps.crypto;
  const log = deps.log;
  const captureCarryOverBeforeRetire = deps.captureCarryOverBeforeRetire;
  const markTurnVoided = deps.markTurnVoided;
  const forgetConversationCaches = deps.forgetConversationCaches;
  const markRetiredSessionTitle = deps.markRetiredSessionTitle;
  const cancelPendingEntry = deps.cancelPendingEntry;
  const clearSocialV2Timers = deps.clearSocialV2Timers;
  const cancelSocialTimers = deps.cancelSocialTimers;
  const disarmPendingWakeLease = deps.disarmPendingWakeLease;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const saveAgentTokenGrace = deps.saveAgentTokenGrace;
  const saveSocialV2State = deps.saveSocialV2State;
  const stopRetiredSessionWork = deps.stopRetiredSessionWork;
  const sessionBornAtMap = deps.sessionBornAtMap;
  const pendingRetireKeys = deps.pendingRetireKeys;
  const sessionCreateAttemptAt = deps.sessionCreateAttemptAt;
  const reverse = deps.reverse;
  const sessionModels = deps.sessionModels;
  const sendToolSucceededSessions = deps.sendToolSucceededSessions;
  const restoredDeliveredTurns = deps.restoredDeliveredTurns;
  const pendingSendToolCalls = deps.pendingSendToolCalls;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const turnLeaseNoted = deps.turnLeaseNoted;
  const toolCallNames = deps.toolCallNames;
  const social = deps.social;
  const api = deps.api;
  const socialV2 = deps.socialV2;
  const retiredAgentTokens = deps.retiredAgentTokens;
  const AGENT_TOKEN_GRACE_MS = deps.AGENT_TOKEN_GRACE_MS;
  const rememberAgentToken = deps.rememberAgentToken;
  const saveState = deps.saveState;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getPending = deps.getPending;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getState = deps.getState;

  function retireSession(key) {
    // 先抄尾巴再拆会话：拆完 recentMessages 还在，但此时抄语义最清楚（就是「这一段」）。
    captureCarryOverBeforeRetire(key);
    const sessionId = getState().sessions[key];
    // 2026-11-10 追本溯源：换本子后，这个旧 sessionId 仍在飞行中的回合**一律作废**。
    // 现场 21:00:40 压缩规避换新本子，紧接着旧回合的 turn/end 被当成「零工具正常回合」，
    // 内部独白被兜底转发到群里（泄露）+ 纠偏重投（重复回）+ 唤醒增殖（积压）。
    // 退役是桥自己发起的动作，是最可靠的能力边界信号，比事后猜正文语义稳得多。
    markTurnVoided(sessionId, '会话退役/换本子');
    // 退役会话一律登记（2026-11-05 起含私聊），下次为同一 key 新建会话时兜底归档。
    // 为什么需要兜底：retireSession 里的 archiveSession 是「发出去就不管结果」的，
    // 失败只写一行日志；而 DSH 那边的归档状态存在 storages/workspace.json 里，
    // 一旦那次调用没落地（进程重启、DSH 未就绪、归档竞态），旧会话就会永久留在
    // GUI 的会话列表里，且再没有任何机会被回收。
    //
    // 2026-11-05 变更：以前只登记 `group:`，理由是「私聊历史是主人自己的」。
    // 但私聊会话同样会被桥接自己换掉（毒会话重置、上下文轮换、模型切换），
    // 换下来的那个死会话既不在映射里、也不在任何清单里，只能等 6 小时的全量清扫，
    // 于是老大看到的就是「同一个人的旧会话一直挂在列表里」。
    // **登记 ≠ 归档**：能不能真归档仍由 stopRetiredSessionWork / 清扫守卫决定。
    if (sessionId) {
      if (!getState().retiredSessions || typeof getState().retiredSessions !== 'object') getState().retiredSessions = {};
      const list = Array.isArray(getState().retiredSessions[key]) ? getState().retiredSessions[key] : [];
      if (!list.includes(sessionId)) list.push(sessionId);
      // 有界：只留最近 60 个（2026-11-17 由 20 放宽）。轮换从「按时间」改成「按上下文水位」
      // 后一个本子能活更久，20 个退役会话覆盖不到半年前；60 个约等于更早 3~6 个月的原文可回溯。
      getState().retiredSessions[key] = list.slice(-60);
    }
    delete getState().sessions[key];
    delete getState().sessionPolicies[key];
    sessionBornAtMap.delete(key);
    if (getState().sessionBornAt && typeof getState().sessionBornAt === 'object') delete getState().sessionBornAt[key];
    pendingRetireKeys.delete(key);
    // 按 key 记账的内存态在**有映射和无映射时都要清**：一条被移出白名单、
    // 但从未成功建过会话的 key 同样会留下限流时间戳与失败标记。
    forgetConversationCaches(key);
    // 退役是「主动换本子」，下一步就该能用新会话接消息：清掉建会话节流（默认 30 秒），
    // 否则换本子后的第一条唤醒会撞「会话 0s 前刚尝试创建过」被挡回去，离线期间攒下的
    // 唤醒补投也一起被拒（2026-11-16 修：offline wake replay 用例就是这么红的）。
    // 需要保留节流的抖动路径（ensureSession 发现 DSH 侧会话已不存在）由调用方立刻补回。
    sessionCreateAttemptAt.delete(key);
    // 换本子 = 上下文归零，必须丢掉旧体积缓存；否则新会话第一次唤醒会拿着 12 万
    // 的旧值去挑 1M 大窗口，白白放弃更便宜的够用档。
    keyContextCache.delete(key);
    if (!sessionId) return;
    // 旧会话立刻挂「（旧）」后缀（2026-11-05）：它还要在 GUI 列表里躺到文件安静
    // 10 分钟才可能被归档，这段时间若和新会话同名，老大看到的就是两个一模一样的
    // 名字，根本分不清哪个是活的（他 02:03 那张截图就是这么来的）。
    // 改名纯展示，不影响任何映射；失败只记日志。
    void markRetiredSessionTitle(sessionId, key);
    reverse.delete(sessionId);
    collectors.delete(sessionId);
    sessionModels.delete(sessionId);
    modelAppliedSessions.delete(sessionId);
    sessionOnVisionModel.delete(sessionId);
    sessionStickyVision.delete(sessionId);
    sendToolSucceededSessions.delete(sessionId);
    // 退役会话的「已开口」标记一并清掉，别让它躺到上限清理
    for (const t of [...restoredDeliveredTurns]) {
      if (t.startsWith(`${sessionId}:`)) restoredDeliveredTurns.delete(t);
    }
    pendingSendToolCalls.delete(sessionId);
    v2TurnStartAt.delete(sessionId);
    turnLeaseNoted.delete(sessionId);
    toolCallNames.delete(sessionId);
    social.silentTurns.delete(sessionId);
    social.exitingSessions.delete(sessionId);
    // 退役的会话要退订：否则 _desiredFollows 只增不减，每次重连都会为它重开一条
    // follow 流并重发一整份历史快照（内存与重连延迟都随会话数线性增长）。
    api.events.forget?.(sessionId);
    const entry = getPending().get(key);
    if (entry) { clearTimeout(entry.timer); void cancelPendingEntry(entry).catch(() => {}); }
    getPending().delete(key);
    clearSocialV2Timers(key);
    cancelSocialTimers(key);
    disarmPendingWakeLease(key);
    dropPendingWakeKey(key);
    const st = socialV2.conversations.get(key);
    if (st) {
      // 换本子轮换 agentToken（2026-11-16 恢复），旧令牌进宽限，且**只对它原来那个 key** 有效。
      //
      // 为什么又轮换回来：不轮换时「退役」在凭据层面毫无意义 —— 旧会话手里的令牌能继续读未读、
      // 推进水位、写观察，测试 test-token-economy 明确禁止「旧令牌授权新消息/写入被换掉的状态」。
      // 11-04 之所以关掉轮换，是怕在途回合立刻 403；但宽限表（24 小时、按 key、落盘）本来就
      // 是为这件事准备的，而且现在宽限**只**保留在集中关卡（x-agent-call，覆盖发送/取图/状态这类
      // 不绑定会话的端点），逐端点的会话绑定一律严格 —— 在途回合不会整轮炸掉，退役回合也
      // 不再能碰会话状态。
      const prevToken = typeof st.agentToken === 'string' ? st.agentToken : '';
      st.agentToken = crypto.randomBytes(24).toString('hex');
      if (prevToken) {
        retiredAgentTokens.set(prevToken, { key, exp: Date.now() + AGENT_TOKEN_GRACE_MS });
        saveAgentTokenGrace();
      }
      rememberAgentToken(key, st.agentToken);
      st.bootstrapSent = false;
      st.modelSeenSeqs = new Set();
    }
    saveState();
    saveSocialV2State();
    stopRetiredSessionWork(sessionId, key);
    log(`会话权限已变化，停用旧映射 ${key} -> ${sessionId}`);
  }

  return retireSession;
}
