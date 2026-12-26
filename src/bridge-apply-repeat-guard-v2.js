// 整函数搬出：applyRepeatGuardV2（23 行，原 src/bridge.js L13703~L13725）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createApplyRepeatGuardV2(deps) {
  const socialV2 = deps.socialV2;

  function applyRepeatGuardV2({ key, messages, config, dryRun = false } = {}) {
    // 2026-12-06：老大「原来的栏杆不用也拆了」——三道事后语义闸（逐字 findRepeat /
    // 同拍 findBeatRepeat / 二次开口 findStaleTurnReply）全部拆除。重复回已从生成端 root fix：
    // buildSelfSaidNudge（生成前预防）+ captureSteeredMessages 的 answered（同一条对方消息只喂一次）。
    // 事后闸 token 已烧才拦，且反复误拦正常接话（seq2651「怎么谢我」被硬拦 3 次），留着只有副作用。
    // 保留三样有用的：
    //   ① recentSelfSent 记账——这是生成端预防 buildSelfSaidNudge 的唯一数据源，拆闸不能拆它；
    //   ② 发送幂等闸 isDuplicateSend（在 sendChain 里）——防工具层机械重发，与语义重复回无关；
    //   ③ 投递账本 turnDeliveredSeqs / seen 收据 retainSeenSeqs——折叠补发去重的基础设施。
    // dryRun 是端点层试算，一个字都不写；只有底层真发送才记账（与旧口径一致）。
    const list = Array.isArray(messages) ? messages : [];
    const st = socialV2.conversations.get(key);
    if (!dryRun && st) {
      for (const m of list) {
        const s = String(m ?? "").trim();
        if (!s) continue;
        if (!Array.isArray(st.recentSelfSent)) st.recentSelfSent = [];
        st.recentSelfSent.push({ text: s, time: Date.now() });
        if (st.recentSelfSent.length > 20) st.recentSelfSent.splice(0, st.recentSelfSent.length - 20);
      }
    }
    return { messages: list, dropped: [] };
  }

  return applyRepeatGuardV2;
}
