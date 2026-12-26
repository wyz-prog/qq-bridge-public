// 整函数搬出：privateBatchWindowMs（9 行，原 src/bridge.js L14382~L14390）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPrivateBatchWindowMs(deps) {
  const cfg = deps.cfg;

  function privateBatchWindowMs() {
    // 2026-11-09 老大：「私聊让他一次读多条再一起回，别老是断开二次回复」，
    // 随后又补两句定调：「不要固定 20 秒」「3s 太短了」。
    // 口径 = 防抖（debounce）而不是固定延迟：每来一条消息就 clearTimeout 重新计时，
    // 计时起点永远是**你最后一条消息**，所以「窗口」= 你停下之后多久开口，
    // 不是「每句话都要等这么久」。3s 时 17~35s 的连发必被拆开；20s 又嫌单条回得慢。
    // 取 10s：连发（间隔 <10s）全部合并，单条静默 10s 就回。
    return Math.max(1000, Number(cfg.socialV2?.wake?.privateBatchWindowMs) || 10000);
  }

  return privateBatchWindowMs;
}
