// 整函数搬出：markStableInjectDirty（15 行，原 src/bridge.js L14597~L14611）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMarkStableInjectDirty(deps) {
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const saveSocialV2State = deps.saveSocialV2State;

  function markStableInjectDirty(key) {
    try {
      const st = getSocialV2State(key);
      if (!st) return;
      st.stableInject = { ...(st.stableInject && typeof st.stableInject === 'object' ? st.stableInject : {}), dirty: true };
      // 增量记忆同理：压缩会把"上文那份记忆"折进摘要，下一轮必须全量重发，
      // 否则她读到「没写到的部分沿用上文」却找不到上文，等于凭空丢了记忆。
      if (st.injectMemo && typeof st.injectMemo === 'object') st.injectMemo.dirty = true;
      saveSocialV2State();
      log(`[stable-dedup] ${key} 上下文已压缩，下次唤醒全量重发记忆段`);
    } catch (error) {
      // 去重失效最多多送一轮全量，绝不能影响主链路。
      log(`[stable-dedup] 标记失效失败 ${key}: ${error?.message ?? error}`);
    }
  }

  return markStableInjectDirty;
}
