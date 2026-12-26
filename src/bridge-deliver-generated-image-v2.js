// 整函数搬出：deliverGeneratedImageV2（57 行，原 src/bridge.js L5737~L5793）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
const IMG_DUP_WINDOW_MS = 10 * 60_000;
const IMG_RECENT_CAP = 50;

export function createDeliverGeneratedImageV2(deps) {
  const shouldBlockSilentReply = deps.shouldBlockSilentReply;
  const groupBudgetSendError = deps.groupBudgetSendError;
  const getSocialV2State = deps.getSocialV2State;
  const sendGeneratedImageV2 = deps.sendGeneratedImageV2;
  const saveSocialV2State = deps.saveSocialV2State;
  const scheduleReplyCheckV2 = deps.scheduleReplyCheckV2;
  const cfg = deps.cfg;

  // 在途锁：同一 imageId 并发第二次调用复用首个在途 Promise，避免都过幂等检查后双发包。
  const inFlight = new Map();

  async function doDeliver(key, imageId, options = {}) {
    if (!/^(group|private):\d+$/.test(key)) throw new Error('key 格式应为 group:群号 或 private:QQ号');
    if (shouldBlockSilentReply(key)) throw new Error('静默模式已开启，当前不允许发送');
    const budgetDenied = groupBudgetSendError(key);
    if (budgetDenied) throw new Error(budgetDenied);
    const sendCfgImg = cfg.socialV2?.send ?? {};
    const nowImg = Date.now();
    const st = getSocialV2State(key);
    // 图片幂等闸：窗口内同一张图已成功发过，不再重发包（拦模型/重试对同一 imageId 的二次发送）。
    // 注意：拦不住「首试超时其实已送达、本轮还没记账」这条黑盒路径——那要靠 native 回执区分，另挂优化。
    if (!Array.isArray(st.recentImages)) st.recentImages = [];
    if (!Array.isArray(st.recentMessages)) st.recentMessages = [];
    if (!Array.isArray(st.sendTimes)) st.sendTimes = [];
    if (!st.wakeConfig || typeof st.wakeConfig !== 'object') st.wakeConfig = {};
    const dupHit = [...st.recentImages].reverse().find((r) => r.imageId === String(imageId) && nowImg - Number(r.ts) < IMG_DUP_WINDOW_MS);
    if (dupHit) {
      return { ...(dupHit.sent || {}), dedup: true, imageId: String(imageId) };
    }
    const maxPerMinuteImg = Number(sendCfgImg.maxSendPerMinute) || 0;
    const maxPerHourImg = Number(sendCfgImg.maxSendPerHour) || 0;
    const recentMinuteImg = (st.sendTimes || []).filter((t) => nowImg - t < 60000).length;
    const recentHourImg = (st.sendTimes || []).filter((t) => nowImg - t < 3600000).length;
    if ((maxPerMinuteImg > 0 && recentMinuteImg + 1 > maxPerMinuteImg) || (maxPerHourImg > 0 && recentHourImg + 1 > maxPerHourImg)) {
      const err = new Error('发送频率超限，请稍后再试');
      err.statusCode = 429;
      throw err;
    }
    st.sendTimes.push(nowImg);
    if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
    try {
      const sentImg = await sendGeneratedImageV2(key, imageId, { replyToMessageId: options.replyToMessageId });
      st.recentMessages.push({
        messageId: sentImg.messageId ? String(sentImg.messageId) : null,
        sender: '我',
        text: '[图片:AI生成]',
        plain: '[图片:AI生成]',
        quoteTargetIsSelf: false,
        isOwner: false,
        ownerLabel: '',
        isSelf: true,
        // 2026-12-24：以前这里是 media: [] / hasMedia: false，她自己发过的图在状态里
        // 等于「查无此图」，事后想看只会得到「该消息没有可读取的图片/表情元数据」。
        // 记本机路径（state/generated 白名单内），qq_get_message_images 就能原样取回。
        media: sentImg.file ? [{ kind: 'image', localPath: String(sentImg.file), mimeType: 'image/png', summary: 'AI生成图' }] : [],
        hasMedia: !!sentImg.file,
        forwardIds: [],
        hasForward: false,
        time: Date.now()
      });
      const recentLimitImg = Number(cfg.socialV2?.context?.recentLimit) || 100;
      if (st.recentMessages.length > recentLimitImg) st.recentMessages.splice(0, st.recentMessages.length - recentLimitImg);
      st.recentImages.push({ imageId: String(imageId), ts: nowImg, sent: { messageId: sentImg.messageId ?? null } });
      if (st.recentImages.length > IMG_RECENT_CAP) st.recentImages.splice(0, st.recentImages.length - IMG_RECENT_CAP);
      st.lastAiReplyAt = nowImg;
      // 发图也算「说过话」（2026-11-15）：只发表情/图片、没打字的一轮，以前 wakeTurn.sent 仍是 0，
      // 收尾时被「醒来说话」闸门判成「一句没说」而多付一次重试。
      if (st.wakeTurn && typeof st.wakeTurn === 'object') st.wakeTurn.sent = (Number(st.wakeTurn.sent) || 0) + 1;
      st.lastActionAt = nowImg;
      st.wakeConfig.noActionCount = 0;
      st.preSleepWaitSatisfiedAt = 0;
      st.preSleepWaitObservedAt = 0;
      st.preSleepWaitAccumMs = 0;
      saveSocialV2State();
      scheduleReplyCheckV2(key);
      return sentImg;
    } catch (error) {
      const idxImg = st.sendTimes.indexOf(nowImg);
      if (idxImg >= 0) st.sendTimes.splice(idxImg, 1);
      saveSocialV2State();
      throw error;
    }
  }

  async function deliverGeneratedImageV2(key, imageId, options = {}) {
    const imageKey = `${key}::${String(imageId)}`;
    const existing = inFlight.get(imageKey);
    if (existing) return existing;
    const p = doDeliver(key, imageId, options);
    inFlight.set(imageKey, p);
    const cleanup = () => inFlight.delete(imageKey);
    p.then(cleanup, cleanup);
    return p;
  }

  return deliverGeneratedImageV2;
}
