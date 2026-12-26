// 整函数搬出：reconcileSessionPolicies（15 行，原 src/bridge.js L7115~L7129）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReconcileSessionPolicies(deps) {
  const isCurrentSession = deps.isCurrentSession;
  const retireSession = deps.retireSession;
  const getDshPresetIds = deps.dshPresetIds;
  // 2026-12-20：接线契约当场校验。这个 dep 是**函数**（bridge-stage-02 传 `() => scope.dshPresetIds`），
  // 但测试里被写成数组字面量，于是错误一路拖到 `getDshPresetIds().length` 才炸，报
  // `getDshPresetIds is not a function` —— 看着像「函数不存在」，其实是「接线传错了类型」。
  // 构造时就判一次，报错直接说清要传什么，测试写错一眼可见。
  if (typeof getDshPresetIds !== 'function') {
    throw new TypeError(`createReconcileSessionPolicies: deps.dshPresetIds 必须是函数（返回 preset id 数组），拿到 ${typeof getDshPresetIds}`);
  }
  const state = deps.state;

  function reconcileSessionPolicies() {
    // DSH preset 清单未知时**绝不能**做退役判定。
    //
    // 为什么：`sessionPolicy()` 包含 `modePreset()` 的结果，而 `modePreset()` 依赖
    // `dshPresetIds`（来自 DSH 的 `agentPresets/list`）。启动瞬间或一次瞬时失败时
    // 这个清单可能是空的，`resolvePresetName(strict)` 于是返回 ''，算出来的策略就变成
    // `["reserved2","",null]` —— 与已存的 `["reserved2","qq-chat-v2",null]` 不等，
    // 于是**所有** QQ 会话在这一个 tick 里被集体退役：DSH 会话被停掉归档、agentToken 轮换、
    // 映射删除，每个群的上下文全丢，日志里只有一句「会话权限已变化」。
    // 一次网络抖动换来全体失忆，代价完全不成比例。清单为空时宁可不判定，等下一轮。
    if (getDshPresetIds().length === 0) return;
    for (const [key, sessionId] of Object.entries(state.sessions)) {
      if (!isCurrentSession(key, sessionId)) retireSession(key);
    }
  }

  return reconcileSessionPolicies;
}
