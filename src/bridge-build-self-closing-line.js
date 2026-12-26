// 整函数搬出：buildSelfClosingLine（18 行，原 src/bridge.js L4009~L4026）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildSelfClosingLine(deps) {
  const EXPLICIT_END_RE = deps.EXPLICIT_END_RE;
  const log = deps.log;
  const NO_META_NARRATION = deps.NO_META_NARRATION;
  const cfg = deps.cfg;
  const SELF_CLOSING_WINDOW_MS = deps.SELF_CLOSING_WINDOW_MS;

  function buildSelfClosingLine(key, st) {
    if (cfg.socialV2?.closing?.enabled === false) return '';
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && m.isSelf);
    if (!last) return '';
    const text = String(last.text ?? last.plain ?? last.tail ?? '');
    if (!text) return '';
    // 太久之前的道别不算：这次唤醒是新的话题，翻半小时前的"晚安"属于记错账。
    if (Date.now() - Number(last.time || 0) > SELF_CLOSING_WINDOW_MS) return '';
    // 这里不能用 hasExplicitEndV2（它只看对方），也不能用 detectClosing 的整句判定：
    // 自己那句常常带称呼（「大叔晚安」），整句判定会漏。
    if (!EXPLICIT_END_RE.test(text)) return '';
    // 2026-12-22（老大报「收尾思考漏了，这轮只发了一句梦游啥的」）：
    // 原来只比对「自己最后一句」，完全不看他在这句道别之后有没有再开口。
    // 他明明又发了新消息，收尾口径照样注入「别再打招呼 / 按【这一轮怎么算结束】
    // 的硬条件直接收尾」，模型就照做——把他那句新话敷衍成一句、或者只重复自己的道别。
    // 守卫：他之后还有更新的未读（seq 更大），这是真实对话不是收尾，整个口径不注入。
    const unreadList = Array.isArray(st?.unread) ? st.unread : [];
    const mySeq = Number(last.seq);
    if (Number.isFinite(mySeq)) {
      const heSpokeAfter = unreadList.some(
        (m) => m && !m.isSelf && Number.isFinite(Number(m.seq)) && Number(m.seq) > mySeq,
      );
      if (heSpokeAfter) {
        log(`[收尾] ${key} 他在这句道别之后又说了话（seq>${mySeq}），跳过收尾口径`);
        return '';
      }
    }
    log(`[收尾] ${key} 自己最后一句是收尾话（「${text.slice(0, 12)}」），注入「别再打招呼」口径`);
    return `${NO_META_NARRATION}【你刚说过收尾话】你在这一轮最后说的是「${text.slice(0, 20)}」——这不是新一轮的开始，` +
      `别再打招呼、别重新开场、别把刚才说过的事再说一遍。现在只有两种情况值得开口：` +
      `① 对方在你之后又说了新的东西（直接接那一句，一句带过，不再寒暄）；` +
      `② 确实有非说不可的事（一句话说完）。除此之外按【这一轮怎么算结束】的硬条件直接收尾。\n\n`;
  }

  return buildSelfClosingLine;
}
