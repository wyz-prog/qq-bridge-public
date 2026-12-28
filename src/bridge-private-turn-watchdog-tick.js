// 整函数搬出：privateTurnWatchdogTick（60 行，原 src/bridge.js L18272~L18331）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createPrivateTurnWatchdogTick(deps) {
  const privateTurnWatchdog = deps.privateTurnWatchdog;
  const isDeepSleep = deps.isDeepSleep;
  const log = deps.log;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const hasRealInflightV2 = deps.hasRealInflightV2;
  const privateTurnWatchdogMs = deps.privateTurnWatchdogMs;
  const rollbackReadStateIfNoReplyV2 = deps.rollbackReadStateIfNoReplyV2;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const disarmPendingWakeLease = deps.disarmPendingWakeLease;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const TURN_BUSY_LEASE_MS = deps.TURN_BUSY_LEASE_MS;
  const pendingWakeStats = deps.pendingWakeStats;
  const api = deps.api;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getState = deps.getState;

  function privateTurnWatchdogTick() {
    if (cfg.socialV2?.enabled === false || socialV2.paused) return;
    const now = Date.now();
    for (const [key, st] of socialV2.conversations) {
      try {
        if (!st || !venueOf(key).isPrivate) { privateTurnWatchdog.delete(key); continue; }
        if (isDeepSleep(st.wakeConfig)) continue;
        if (!isSessionAllowedInCurrentMode(key)) continue;
        const turnAt = Number(st.wakeTurn?.at) || 0;
        const lastReply = Number(st.lastAiReplyAt) || 0;
        // 本轮已开口 / 显式允许静默 / bootstrap 读规则轮：都不该被看门狗推着说话。
        if (!turnAt || st.wakeTurn?.silentAllowed === true || String(st.wakeTurn?.reason || '') === 'bootstrap'
          || (Number(st.wakeTurn?.sent) || 0) > 0 || lastReply > turnAt) {
          privateTurnWatchdog.delete(key);
          continue;
        }
        const current = Array.isArray(st.unread) ? st.unread : [];
        const snap = st.readSnapshot && Number(st.readSnapshot.at) === turnAt && Array.isArray(st.readSnapshot.unread)
          ? st.readSnapshot.unread : [];
        const newestAt = (arr) => arr.reduce((mx, m) => Math.max(mx, Number(m?.time) || 0), 0);
        const newestCurrent = newestAt(current);
        const newestSnap = newestAt(snap);
        // ① 已读被吞：快照里有没回的消息，但 unread 里已经没有晚于最后发言的消息了。
        const swallowed = snap.length > 0 && newestSnap > lastReply
          && !current.some((m) => (Number(m?.time) || 0) > lastReply);
        // ② 僵尸忙：还挂着 pendingWake / 回合租约，但真实调用早已不在。
        const sid = getState().sessions[key];
        const turnStartedAt = sid ? Number(v2TurnStartAt.get(sid)) || 0 : 0;
        const busyMarker = pendingWakeKeys.has(key) || (turnStartedAt > 0 && now - turnStartedAt < TURN_BUSY_LEASE_MS);
        const unansweredCurrent = newestCurrent > lastReply;
        // 纯「有未读但静静躺着」交给 staleUnread 巡检，不重复唤醒。
        if (!swallowed && !(unansweredCurrent && busyMarker)) { privateTurnWatchdog.delete(key); continue; }
        if (st.pendingWakeTimer) continue; // 已有计划唤醒在排队，等它跑
        if (hasRealInflightV2(key)) continue; // 模型在跑 / 有排队 / 在 wait，绝不打断
        let wd = privateTurnWatchdog.get(key);
        if (!wd || wd.turnAt !== turnAt) {
          privateTurnWatchdog.set(key, { turnAt, since: now, lastFireAt: Number(wd?.lastFireAt) || 0, strikes: Number(wd?.strikes) || 0 });
          continue;
        }
        if (lastReply > wd.lastFireAt) wd.strikes = 0;
        if (now - wd.since < privateTurnWatchdogMs(wd.strikes)) continue;
        wd.lastFireAt = now;
        wd.since = now;
        wd.strikes += 1;
        pendingWakeStats.watchdog += 1;
        const rolled = rollbackReadStateIfNoReplyV2(key, '私聊回合看门狗');
        dropPendingWakeKey(key);
        disarmPendingWakeLease(key);
        if (sid) {
          v2TurnStartAt.delete(sid);
          try { Promise.resolve(api.stopSessionWork(sid)).catch(() => {}); } catch {}
        }
        log(`[reserved2] 私聊回合看门狗 ${key}：本轮 ${Math.round((now - turnAt) / 60000)} 分钟零发送`
          + `${swallowed ? '且已读被吞' : '且忙标记僵尸'} → ${rolled ? '退回未读并' : ''}重投一次（第 ${wd.strikes} 次）`);
        scheduleWakeV2(key, 'privateWatchdog', { deferMs: 2000 });
      } catch (error) {
        log(`[reserved2] 私聊回合看门狗异常 ${key}: ${error?.message ?? error}`);
      }
    }
  }

  return privateTurnWatchdogTick;
}
