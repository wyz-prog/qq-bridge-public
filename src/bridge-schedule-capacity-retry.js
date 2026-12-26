// 整函数搬出：scheduleCapacityRetry（27 行，原 src/bridge.js L10999~L11025）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createScheduleCapacityRetry(deps) {
  const capacityRetryState = deps.capacityRetryState;
  const modelFailureCooldown = deps.modelFailureCooldown;
  const log = deps.log;
  const sendWakePromptV2 = deps.sendWakePromptV2;

  function scheduleCapacityRetry(key, minDelayMs = 0) {
    const prev = capacityRetryState.get(key);
    // 上一轮已经在排队：不重复排，直接报当前剩余时间（日志用）。
    if (prev?.timer) return Math.max(1, Math.round((prev.delay ?? 0) / 1000));
    // 距上次失败超过 5 分钟就算新的一轮（别让白天的偶发 503 把晚上的退避推得很长）。
    const fresh = !prev || Date.now() - Number(prev.at || 0) > 300000;
    const count = fresh ? 1 : (Number(prev.count) || 1) + 1;
    // 2026-11-15：minDelayMs 给「必须等够」的场景用（码道并发槽约 60s 才释放）。
    // 只抬高下限，不压缩原有指数退避：正常 503 的 15s→30s→60s 节奏完全不变。
    // 2026-12-14 改：首退避 15s → 3s（±15% 抖动），之后才 15s→30s 指数；抖动防 thunder herd。
    // minDelayMs 仍是硬下限（码道并发槽等 65s 的场景不受影响）。
    const jitter = 0.85 + Math.random() * 0.3;
    const expo = count <= 1 ? 3000 : 15000 * Math.pow(2, Math.min(4, count - 2));
    const delay = Math.max(Number(minDelayMs) || 0, Math.min(300000, Math.round(expo * jitter)));
    // 与退避时间对齐的失败冷却：这段时间内别的唤醒入口（replyCheck / question /
    // 主动机会 / 补排）也一律不发起回合，避免把退避架空成紧密循环。
    // 取较晚的那个，别把 parkOnAllFailed 的 5 分钟静默覆盖成 15 秒。
    const cooldownUntil = Date.now() + delay;
    if ((modelFailureCooldown.get(key) || 0) < cooldownUntil) modelFailureCooldown.set(key, cooldownUntil);
    const timer = setTimeout(() => {
      capacityRetryState.delete(key);
      void sendWakePromptV2(key, 'replyCheck').catch((error) => log(`[capacity] 重试唤醒异常 ${key}: ${error?.message ?? error}`));
    }, delay);
    timer.unref?.();
    capacityRetryState.set(key, { count, at: Date.now(), timer, delay });
    return Math.round(delay / 1000);
  }

  return scheduleCapacityRetry;
}
