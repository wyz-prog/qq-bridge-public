// 第 73 刀：把 sendWakePromptV2 的「投递 + 4 种结果处理 + 回滚」搬出。
// 原文 src/bridge.js L25129~L25195（67 行，含 rollbackWakeTime 定义），依赖 18 个。
//
// 语义：唤醒已排好（wakeTimes 已 push、sleepUntil 已清），这里只管「真的把 prompt 投给 DSH」，
// 并处理 4 种结果：拒绝 / 入队 / bootstrap 升级 / 成功；任何异常都回滚 wakeTimes 与有限潜水。
export function createWakeDelivery({
  addPendingWakeKey,
  armPendingWakeLease,
  dropPendingWakeKey,
  disarmPendingWakeLease,
  deliverPrompt,
  enqueueForRetry,
  saveSocialV2State,
  setupSleepTimerV2,
  log,
}) {
  // 传输层断线 ≠ 她这一轮说错了话，只是那一步路断了。
  // 2026-12-23 现场：14:05:55 私聊 prompt 20835 字拼好、分块注入全做完，
  // 14:06:40 投递时 `fetch failed` 撞上 DSH remote.mux 1006 —— 原来这里直接把这轮丢了，
  // 会话被建好、标题也写了，于是外面看着像"她说完了"，实际 0 个 turn，老大永远收不到。
  // 现在：断线就把这条 prompt 放回队列，等 DSH 恢复后重投；连断 5 次才认账。
  const TRANSPORT_FAIL_RE = /fetch failed|ECONNRESET|ECONNREFUSED|socket hang up|aborted|terminated|network|1006/i;
  const TRANSPORT_RETRY_MAX = 5;
  const transportRetries = new Map();
  // 2026-12-23 拆体量：原来「本轮要不要真看图」这段（原 56~73 行）和「回滚有限潜水」这段
  // 都是内联在 deliverWake 里的，后者还被抄了 3 遍（成功拒绝 / 断线重投 / 其它异常）。
  // 纯搬运，判据一字未改：外面那个 102 行的 async 函数因此掉到 100 行以下。
  const detectTurnMedia = (st, now, log) => {
    // 本轮内联的未读里有没有图/表情（2026-11-17）：有就必须让这一轮跑在真能读图的档上，
    // 否则模型只会调 qq_get_message_images 摸到 localPath，然后说「眼睛没开」。
    const inlineMedia = (Array.isArray(st.unread) ? st.unread : [])
      .some((m) => m && (m.hasMedia === true || (Array.isArray(m.media) && m.media.length > 0)));
    // 还有一种漏网：图是「上一轮正忙的时候」进来的，这轮已不在内联未读里，但 30 分钟内
    // buildImageNudge 仍会推【最近有图】叫她去看 —— 档要是看不见图，那趟工具调用就白跑。
    // 判据取「上次看图轮之后进来的带图消息」，所以最多多借一轮，不会把会话长期挂在视觉档上
    // （换档=换模型说话，长期挂会改掉她的声音，也白烧贵档配额）。
    const lastVisionWokeAt = Number(st.lastVisionWokeAt) || 0;
    const freshRecentMedia = !inlineMedia && (Array.isArray(st.recentMessages) ? st.recentMessages : [])
      .some((m) => m && m.hasMedia && !m.isSelf
        && Number(m.time || 0) > lastVisionWokeAt
        && now - Number(m.time || 0) < 30 * 60 * 1000);
    return { inlineMedia, turnHasMedia: inlineMedia || freshRecentMedia };
  };
  /**
   * @param {object} args
   * @param {string} args.key
   * @param {object} args.st  会话状态（就地改写 lastVisionWokeAt / bootstrapSent / wakeConfig.sleepUntil）
   * @param {string} args.reason
   * @param {string} args.promptText
   * @param {number} args.now
   * @param {number} args.wakeTime  本次唤醒 push 进 st.wakeTimes 的那个时间戳，回滚用
   * @param {boolean} args.hadFiniteSleep
   * @param {any} args.prevSleepUntil
   * @param {boolean} args.upgradeToBootstrap
   */
  return async function deliverWake({
    key,
    st,
    reason,
    promptText,
    now,
    wakeTime,
    hadFiniteSleep,
    prevSleepUntil,
    upgradeToBootstrap,
  }) {
    const rollbackWakeTime = () => {
      const idx = st.wakeTimes.lastIndexOf(wakeTime);
      if (idx >= 0) st.wakeTimes.splice(idx, 1);
      saveSocialV2State();
    };
    const restoreFiniteSleep = () => {
      if (!hadFiniteSleep) return;
      st.wakeConfig.sleepUntil = prevSleepUntil;
      st.wakeConfig.infinite = false;
      saveSocialV2State();
      setupSleepTimerV2(key);
    };
    try {
      addPendingWakeKey(key);
      armPendingWakeLease(key);
      const { inlineMedia, turnHasMedia } = detectTurnMedia(st, now, log);
      if (turnHasMedia) {
        st.lastVisionWokeAt = now;
        log(`[vision] ${key} 本轮${inlineMedia ? '内联未读' : '最近消息'}含图片 → 这一轮要真看图`);
      }
      const result = await deliverPrompt(key, promptText, { wakeReason: reason, needVision: turnHasMedia });
      transportRetries.delete(key); // 这一次真的投到了，断线计数清零
      if (result && result.ok === false) {
        dropPendingWakeKey(key);
        disarmPendingWakeLease(key);
        rollbackWakeTime();
        restoreFiniteSleep();
        log(`[reserved2] 唤醒投递被拒 ${key}: ${result.error || '未知错误'}`);
      } else if (result && result.queued === true) {
        // 入队而非真正在途：保留 pendingWakeKeys，等 DSH 恢复后真正投递的 turn/end 再触发收尾保护；
        // 不能在这里删除，否则补投的唤醒回合会丢失“未设置唤醒配置”的安全兜底。
        //
        // 入队**不置** bootstrapSent：队列可能在 DSH 重启时被丢弃，一旦置真就再也不会补发引导
        // （拿不到令牌的会话会永久卡死）。重复 bootstrap 只是多烧一轮，比卡死可控。
        log(`[reserved2] 唤醒已入队 ${key}（${reason}），等待 DSH 恢复后补投`);
      } else if (upgradeToBootstrap) {
        // 真正投递成功：此刻提示（含【会话令牌】）已经进了 DSH，标记引导完成，
        // 后续唤醒不再重复升级。
        st.bootstrapSent = true;
        saveSocialV2State();
        log(`[reserved2] ${key} 首次引导已完成（bootstrapSent 置真）`);
      }
    } catch (error) {
      const msg = String(error?.message ?? error);
      // 断线重投：先把唤醒时间和有限潜水回滚（当作没醒过），再把 prompt 放回队列。
      if (typeof enqueueForRetry === 'function' && TRANSPORT_FAIL_RE.test(msg)) {
        const n = (transportRetries.get(key) ?? 0) + 1;
        transportRetries.set(key, n);
        rollbackWakeTime();
        restoreFiniteSleep();
        dropPendingWakeKey(key);
        disarmPendingWakeLease(key);
        if (n <= TRANSPORT_RETRY_MAX) {
          log(`[reserved2] 唤醒投递断线 ${key}（第 ${n}/${TRANSPORT_RETRY_MAX} 次：${msg}），放回队列等 DSH 恢复后重投`);
          enqueueForRetry(key, promptText, { wakeReason: reason, retryTransport: true });
        } else {
          log(`[reserved2] 唤醒投递失败 ${key}: ${msg}（连断 ${n} 次，本轮放弃）`);
          transportRetries.delete(key);
        }
        return;
      }
      dropPendingWakeKey(key);
      disarmPendingWakeLease(key);
      rollbackWakeTime();
      restoreFiniteSleep();
      log(`[reserved2] 唤醒投递失败 ${key}: ${error?.message ?? error}`);
    }
  };
}