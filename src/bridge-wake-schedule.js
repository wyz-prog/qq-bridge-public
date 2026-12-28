// 整函数搬出：scheduleWakeV2（80 行，原 src/bridge.js L22608~L22687）
import { S } from './bridge-state.js';
import { presencePath, whoIsThere } from './self/self-presence-lib.js';
import fs from 'node:fs';
import path from 'node:path';
import { venueOf } from './bridge-pure-utils-misc.js';
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 只有一个她：读 state/self/single-body.json（不看 config，config 的未知顶层键会被 loadConfig 静默丢掉）。
// 文件不在 = 关着（安全默认）；关掉就是删文件或 enabled:false。
function readSingleBodyConfig(getCfg) {
  try {
    const file = path.join(S?.STATE_DIR || 'state', 'self', 'single-body.json');
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const owner = String(getCfg().ownerQQ ?? '');
    return { enabled: j?.enabled === true, primaryKey: String(j?.primaryKey || (owner ? `private:${owner}` : '')) };
  } catch {
    return { enabled: false, primaryKey: '' };
  }
}

// 她在哪儿：优先用注入的实现，没注入就自己读（装配文件是生成的，不往里加参数）。
function readPresenceElsewhere(deps, key) {
  try {
    if (typeof deps.selfPresenceElsewhere === 'function') return deps.selfPresenceElsewhere(key);
    const file = presencePath(S?.STATE_DIR || 'state');
    const who = whoIsThere(file);
    return who && who.holder !== String(key) ? who : null;
  } catch {
    return null;
  }
}

export function createScheduleWakeV2(deps) {
  const prewarmService = deps.prewarmService;
  const ttsConfig = deps.ttsConfig;
  const log = deps.log;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const getSocialV2State = deps.getSocialV2State;
  const wakePriorityV2 = deps.wakePriorityV2;
  const privateWakeDebounceEnabled = deps.privateWakeDebounceEnabled;
  const sendWakePromptV2 = deps.sendWakePromptV2;
  const privateBatchWindowMs = deps.privateBatchWindowMs;
  const isConversationBusyV2 = deps.isConversationBusyV2;
  const notePendingWakeV2 = deps.notePendingWakeV2;
  const cancelReplyCheckV2 = deps.cancelReplyCheckV2;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getCfg = deps.getCfg;
  const getSocialV2 = deps.getSocialV2;

  function scheduleWakeV2(key, reason, opts = {}) {
    if (getCfg().socialV2?.enabled === false) return;
    // 唤醒即预热声线引擎（仅 gptsovits 引擎，edge-tts 下什么都不做）：
    // api_v2 冷启动实测 50~60 秒，等它真想开口时才拉起就太晚了 —— 那条语音要等一分钟。
    // 这里立刻 fire-and-forget 拉一次（不阻塞、毫秒级返回），等它思考完决定发语音时，
    // 引擎通常已经就绪。引擎本来在线时不重复 spawn，见 prewarmService 里的去抖。
    if (getCfg().socialV2?.voice?.tts?.engine === 'gptsovits') {
      try { prewarmService(ttsConfig(getCfg().socialV2?.voice?.tts)); } catch {}
    }
    if (getSocialV2().paused) return;
    if (!isSessionAllowedInCurrentMode(key)) {
      log(`[reserved2] 跳过计划唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    const st = getSocialV2State(key);
    // 只有一个她（2026-12-19，老大定的标准）：
    //   会话不是"几个她"，只是她所在的地方。所以别的地方**不再各起一个她去接**，
    //   群和别的私聊都变成她可以去的地方——有人找她，记进收件箱，她醒着的时候自己去看。
    //   这一条替代了之前两道补丁（12 秒冷却、在场闸）：那两个都是"还有多个身体"才需要的，
    //   现在只留一个身体，就没有第二个需要压住。
    //   primaryKey 默认是老大的私聊（他是把她叫过来，不是抢身体）。
    const sb = (typeof deps.singleBodyConfig === 'function' ? deps.singleBodyConfig : () => readSingleBodyConfig(getCfg))();
    if (sb.enabled && sb.primaryKey && key !== sb.primaryKey && !opts.force) {
      const seq = st.lastUnreadSeq || 0;
      notePendingWakeV2(key, st, reason, seq);
      log(`[reserved2] 只有一个她：现在在 ${sb.primaryKey}，${key} 只记一笔（${reason}），不另起一个她`);
      return;
    }
    // 一个身体（2026-12-19）：她正在别处说话时，别在第二个地方把她叫起来。
    // 18:18 那次两个她同时在说，根子就在这里——每个会话都独立排唤醒，谁也不知道另一个人在跑。
    // 社区做成的形状是 single-writer（Akka/Restate 的 per-key 独占、Cloudflare 一个身份一个对象）；
    // 这里就是那道闸：轮到别处时，只记一条"有人找你"，等她那边的身体放下（presence 过期或主动放手）再来。
    // 老大的私聊例外——他是把人叫过来，不是抢身体。
    const ownerKey = `private:${String(getCfg().ownerQQ ?? '')}`;
    const elsewhere = key === ownerKey ? null : readPresenceElsewhere(deps, key);
    if (elsewhere && !opts.force && getCfg().identity?.wakeRespectsPresence !== false) {
      const seq = st.lastUnreadSeq || 0;
      notePendingWakeV2(key, st, reason, seq);
      log(`[reserved2] 她正在 ${elsewhere.holder} 那边（还剩 ${elsewhere.remainingSec}s），这次不叫醒 ${key}，先记着（${reason}）`);
      return;
    }
    // force = 排队超时让位：旧合并窗口定时器本身就是卡住的一环，先拆掉再立即投递。
    if (opts.force && st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
      st.pendingWakeReason = null;
    }
    if (!opts.force && st.pendingWakeTimer) {
      // 合并窗口内已有待发送唤醒：按优先级升级最终原因，避免先概率后 @ 却仍按概率唤醒。
      const cur = st.pendingWakeReason || reason;
      if (wakePriorityV2(reason) > wakePriorityV2(cur)) {
        st.pendingWakeReason = reason;
        log(`[reserved2] 合并窗口内升级唤醒原因 ${key}: ${cur} -> ${reason}`);
      }
      // 私聊防抖：窗口内又来消息 → 重置计时，让连发的几条被同一次唤醒带走（一起回）。
      if (venueOf(key).isPrivate && privateWakeDebounceEnabled()) {
        clearTimeout(st.pendingWakeTimer);
        st.pendingWakeTimer = setTimeout(() => {
          st.pendingWakeTimer = null;
          const finalReason = st.pendingWakeReason || reason;
          st.pendingWakeReason = null;
          void sendWakePromptV2(key, finalReason).catch((error) => log(`[reserved2] 计划唤醒异常 ${key}:`, error?.message ?? error, error?.stack ? String(error.stack).split('\n').slice(1, 4).join(' | ').trim() : ''));
        }, privateBatchWindowMs());
        st.pendingWakeTimer.unref?.();
        log(`[reserved2] 私聊合并窗口重置 ${key}（又来了消息，${Math.round(privateBatchWindowMs() / 1000)}s 后发送）`);
      }
      return;
    }
    if (!opts.force && isConversationBusyV2(key, st)) {
      const seq = st.lastUnreadSeq || 0;
      notePendingWakeV2(key, st, reason, seq);
      return;
    }
    cancelReplyCheckV2(key); // 真实唤醒已接管，取消普通回复检查，避免 30s 后再补一刀
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.pendingWakeReason = reason;
    // 攒批窗口：全局 config 优先（2026-10-26）。它直接决定「一波刷屏算一次唤醒还是 N 次」，
    // 是**群聊**成本参数——不能让会话级旧值（st.wakeConfig 里持久化的 8000）一直压过全局收紧，
    // 否则 config 改了也不生效。会话没设、全局也没有时才落到 8000。
    // ⚠️ 私聊不能用全局群聊窗口：私聊只有两个人，根本没有「刷屏」可攒批，拿 20s 的群聊窗口
    // 套到私聊首条消息上，实测表现为「发完消息干等 20 秒她才开口」（日志 00:04:12 计划唤醒
    // private:… 20s 后发送）。私聊改用专用窗口 privateBatchWindowMs（默认 10s，见该函数注释，
    // 是防抖不是固定延迟：每来一条消息重置计时，起点永远是最后一条），
    // 只用于合并你连发的几条、避免碎回，不再为单条消息平白等满群聊窗口。
    // 2026-11-09 补 deferMs：回合结束补发暂存唤醒时，等待时间要从「用户最后一条消息」算起，
    // 而不是从「回合结束那一刻」重新数满 20 秒 —— 否则用户在 AI 思考期间发完就停，
    // 还要再干等一个完整窗口，体感就是「回完一半又卡住」。调用方给出剩余毫秒即可。
    const deferMs = Number(opts?.deferMs);
    const batchMs = Number.isFinite(deferMs) && deferMs >= 0
      ? deferMs
      : (venueOf(key).isPrivate
        ? privateBatchWindowMs()
        : Math.max(1000, Number(getCfg().socialV2?.wake?.batchWindowMs) || Number(st.wakeConfig?.batchWindowMs) || 8000));
    st.pendingWakeTimer = setTimeout(() => {
      st.pendingWakeTimer = null;
      const finalReason = st.pendingWakeReason || reason;
      st.pendingWakeReason = null;
      void sendWakePromptV2(key, finalReason).catch((error) => log(`[reserved2] 计划唤醒异常 ${key}:`, error?.message ?? error, error?.stack ? String(error.stack).split('\n').slice(1, 4).join(' | ').trim() : ''));
    }, batchMs);
    // 与其它 per-conversation 定时器保持一致：别让一个待唤醒定时器把进程钉住不退出。
    st.pendingWakeTimer.unref?.();
    log(`[reserved2] 计划唤醒 ${key}（${reason}），${Math.round(batchMs / 1000)}s 后发送`);
  }

  return scheduleWakeV2;
}
