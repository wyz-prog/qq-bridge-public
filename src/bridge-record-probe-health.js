// 整函数搬出：recordProbeHealth（9 行，原 src/bridge.js L11347~L11355）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRecordProbeHealth(deps) {
  const recordTierOutcome = deps.recordTierOutcome;

  function recordProbeHealth(tier, kind) {
    const map = {
      ok: 'ok', pool: 'ok', usage: 'ok',
      quota: 'quota', throttle: 'throttle', hard: 'fail', fail: 'fail',
    };
    const mapped = map[String(kind || '')];
    if (!mapped) return;
    try { recordTierOutcome(tier, mapped, 0, 0.35); } catch { /* 打点失败不影响探针 */ }
  }

  return recordProbeHealth;
}
