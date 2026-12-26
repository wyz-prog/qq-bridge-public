// 整函数搬出：isConversationBusyV2（59 行，原 src/bridge.js L19400~L19458）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createIsConversationBusyV2(deps) {
  const collectors = deps.collectors;
  const log = deps.log;
  const isWaitBusyV2 = deps.isWaitBusyV2;
  const forceBreakStuckTurn = deps.forceBreakStuckTurn;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const pendingWakeSince = deps.pendingWakeSince;
  const PENDING_WAKE_STUCK_MS = deps.PENDING_WAKE_STUCK_MS;
  const promptQueues = deps.promptQueues;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const TURN_BUSY_LEASE_MS = deps.TURN_BUSY_LEASE_MS;
  const TURN_HARD_LIMIT_MS = deps.TURN_HARD_LIMIT_MS;
  const turnLastEventAt = deps.turnLastEventAt;
  const TURN_EVENT_IDLE_BREAK_MS = deps.TURN_EVENT_IDLE_BREAK_MS;
  const turnLeaseNoted = deps.turnLeaseNoted;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getState = deps.getState;

  function isConversationBusyV2(key, st) {
    if (st && st.pendingWakeTimer) return true;
    // 她正在长轮询等消息：此刻投递任何 prompt 都只会排进 DSH 队列（老大截图里的堆积），
    // 而 wait 一有新消息自己就会返回，所以这里判忙、让消息留在未读即可。
    if (isWaitBusyV2(key)) return true;
    if (pendingWakeKeys.has(key)) {
      // 硬上限自愈（2026-10-28 22:0x）：pendingWake 标记卡过阈值 → 整个会话状态已挂死。
      // 正常情况下这个标记由 turn/end 删除、或由 3 分钟软租约兜底删除；
      // 但「唤醒不断来 → 每次投递都重新 arm 租约」会让软租约永不到期（实测卡 11 分钟）。
      //
      // 2026-10-31 修正：这里原本复用 TURN_HARD_LIMIT_MS，而它被调成了 60 分钟
      // （为了不误拆健康的驻留回合）。结果是 pendingWake 一旦卡住，会话要失声整整
      // 一个小时（实测 01:17 群聊卡住 → 按 60 分钟算要到 02:17 才自愈）。
      // 两者语义不同、必须分开：回合时长上限要长（保护热聊），唤醒标记上限要短（防失声）。
      const since = Number(pendingWakeSince.get(key)) || 0;
      if (since > 0 && Date.now() - since >= PENDING_WAKE_STUCK_MS) {
        forceBreakStuckTurn(key, getState().sessions[key], `pendingWake 标记 ${Math.round((Date.now() - since) / 60000)} 分钟未清`);
        // 不再 return true：标记已拆掉，继续往下判定其它维度。
      } else {
        return true;
      }
    }
    const q = promptQueues.get(key);
    if (q && (q.running || q.queue.length > 0)) return true;
    const sid = getState().sessions[key];
    if (!sid) return false;
    // 回合只按「起始时间 + 租约」判忙，**不再**只看 Map 里有没有键：
    //   · 有 collector 但没起始时间（杂散事件重建出来的）→ 无法证明还活着，不判忙；
    //   · 起始时间超过租约（turn/end 丢了 / DSH 重启把回合丢了）→ 不判忙；
    // collector 保留，所以万一回合其实还活着，它的回复仍会被 flush，只是允许新唤醒排队。
    const startedAt = Number(v2TurnStartAt.get(sid));
    const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
    const collector = collectors.has(sid);
    if (!hasTurn) return false;
    const elapsed = Date.now() - startedAt;
    if (elapsed < TURN_BUSY_LEASE_MS) return true;
    // 硬上限（8 分钟）：回合起始时间被反复刷新时，软租约永不到期，必须靠硬上限拆。
    if (elapsed >= TURN_HARD_LIMIT_MS) {
      forceBreakStuckTurn(key, sid, `回合已持续 ${Math.round(elapsed / 60000)} 分钟`);
      return false;
    }
    // 租约过了、但回合**还活着**（collector 没清）且最近还有事件在动 —— 继续判忙。
    // 这是「2 条排队消息」的直接来源：驻留回合里她挂着 wait（最长 4 分钟，期间无事件），
    // 桥接只按 3 分钟租约就判定空闲、把新唤醒投进去，DSH 收不下只能排队。
    // 注意兜底：超过 TURN_EVENT_IDLE_BREAK_MS 没动静就放行（turn/end 可能已丢，不能锁死）。
    if (collector) {
      // 只有**真的收到过回合事件**、且最近还有动静，才算回合还活着。
      // 没有事件记录的 collector 是「turn/end 丢了 / 事件流断过」的残留：拿起始时间
      // 兜底会让它在 TURN_EVENT_IDLE_BREAK_MS（wait.maxMs+60s）之内继续判忙，
      // 与「起始时间超过租约即解除忙碌」冲突（2026-11-16 回归：超过租约仍返回 busy）。
      const lastEventAt = Number(turnLastEventAt.get(sid)) || 0;
      if (lastEventAt > 0 && Date.now() - lastEventAt < TURN_EVENT_IDLE_BREAK_MS) return true;
    }
    if (collector && !turnLeaseNoted.has(sid)) {
      turnLeaseNoted.add(sid);
      log(`[reserved2] 回合判忙租约已过期（${sid}，起始 ${Math.round((Date.now() - startedAt) / 60000)} 分钟前），解除忙碌；collector 保留，迟到回复仍会 flush`);
    }
    return false;
  }

  return isConversationBusyV2;
}
