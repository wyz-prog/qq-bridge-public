// 整函数搬出：persistTurnStarts（9 行，原 src/bridge.js L5989~L5997）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPersistTurnStarts(deps) {
  const fs = deps.fs;
  const get_turnStartsSaveTimer = deps.get_turnStartsSaveTimer;
  const set_turnStartsSaveTimer = deps.set_turnStartsSaveTimer;
  // 2026-12-17 修：v2TurnStartAt 曾经按值注入，而 stage-07 是在
  // `new PersistedTurnStartMap(...)` **构造期间**首次触发 persistTurnStarts()，
  // 那一刻 scope.v2TurnStartAt 还没赋值 → 缓存成 undefined → 本文件 L17
  // `for (const [k,v] of undefined)` 抛 "v2TurnStartAt is not iterable"，
  // 桥接启动即崩（12-17 15:51 事故，靠清空 turn-starts.json 才绕过去）。
  // 改为 getter：每次调用读当前值；旧调用方只传 v2TurnStartAt 也仍然可用。
  const getV2TurnStartAt = typeof deps.get_v2TurnStartAt === 'function'
    ? deps.get_v2TurnStartAt
    : () => deps.v2TurnStartAt;
  const TURN_STARTS_FILE = deps.TURN_STARTS_FILE;

  function persistTurnStarts() {
    if (get_turnStartsSaveTimer()) return;
    set_turnStartsSaveTimer(setTimeout(() => {
      set_turnStartsSaveTimer(null);
      const obj = {};
      for (const [k, v] of getV2TurnStartAt()) obj[k] = v;
      try { fs.writeFileSync(TURN_STARTS_FILE, JSON.stringify(obj)); } catch {}
    }, 400));
  }

  return persistTurnStarts;
}
