// 整函数搬出：compactionTriggerTokens（18 行，原 src/bridge.js L12605~L12622）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCompactionTriggerTokens(deps) {
  const loadCompactionPolicies = deps.loadCompactionPolicies;
  const lastRoutedModel = deps.lastRoutedModel;
  const modelWindowOf = deps.modelWindowOf;
  const sessionModels = deps.sessionModels;
  const sessionModelCache = deps.sessionModelCache;

  function compactionTriggerTokens(sessionId, key) {
    try {
      const ratios = loadCompactionPolicies();
      if (!ratios.size) return 0;
      // 先看 sessionModels（model/selection 事件记的），拿不到就用账本里最近一次真实路由的
      // provider/model 兜底 —— 2026-11-05 01:30 实测：桥接重启后 sessionModels 是空的，
      // 而 DSH 并不会每轮都发 model/selection，于是 compactionTriggerTokens 恒返回 0，
      // 压缩规避**一次都没触发过**（state/bridge.log 里 grep 不到一条「压缩规避」），
      // 结果 6 小时里 DSH 自己压了 93 次、白白烧请求。账本每步都记 provider/model，最准。
      // 2026-12-24：优先级对调。原来优先用「账本里最近一次真实路由的后端档」，于是同一会话
      // 只要某一轮落到免费小档（如 zhipu/glm-4.5-flash 131072×0.75），触发点就被算成 98K，
      // 桥接下一轮就把本子拆了；而会话真正声明的是 gwchat/private（262144×0.7629=200K）。
      // 结果：压缩点 200K 永远到不了，state/compactions.jsonl 至今不存在。
      // 2026-12-25 00:0x 二次修正：顺序又错了一次，实测证据在这里 ——
      // 修完后群聊仍打印「已越过 DSH 触发点 98K（阈值 103K）」。原因：sessionModels 里存的是
      // **每次请求实际路由到的后端档**（recordSessionUsage → rememberModel 记 selection.model，
      // 也就是网关背后的 zhipu/glm-4.5-flash 131072×0.75=98304），不是会话声明的 gwchat/group。
      // 所以顺序必须是：①sessionModelCache（桥接自己 selectModel 成功的回报，= 声明档 gwchat/*）
      // → ②sessionModels（实际后端档）→ ③账本兜底。声明档永远优先，兜底只防"全空"。
      const cached = sessionModelCache?.get(sessionId) || null;
      const sel = cached || sessionModels.get(sessionId) || lastRoutedModel(key) || null;
      if (!sel?.provider || !sel?.model) return 0;
      const ratio = ratios.get(`${sel.provider}/${sel.model}`);
      if (!ratio) return 0;
      const win = modelWindowOf(sel.provider, sel.model) || 0;
      if (!win) return 0;
      return Math.round(win * ratio);
    } catch { return 0; }
  }

  return compactionTriggerTokens;
}
