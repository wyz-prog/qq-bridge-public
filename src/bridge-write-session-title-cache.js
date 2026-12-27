// 整函数搬出：writeSessionTitleCache（9 行，原 src/bridge.js L12280~L12288）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createWriteSessionTitleCache(deps) {
  const state = deps.state;
  const saveState = deps.saveState;


  function writeSessionTitleCache(key, name) {
    if (!key || !name) return;
    if (!state.sessionTitleCache || typeof state.sessionTitleCache !== 'object') state.sessionTitleCache = {};
    state.sessionTitleCache[key] = { name: String(name), at: Date.now() };
    // 有界：key 本身也是有限的（一私聊一群），但别指望它永远不涨。
    const keys = Object.keys(state.sessionTitleCache);
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete state.sessionTitleCache[k];
    try { saveState(); } catch { /* 写盘失败不影响本次命名 */ }
  }

  return writeSessionTitleCache;
}
