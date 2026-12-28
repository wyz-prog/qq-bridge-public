/**
 * 天翼 AI 星辰（TeleAgent）签到调度 · 保险层
 *
 * 扒自 dsh-teleagent-pool 1.1.0（github:836157055）的 schedule 闸门，适配到本机两个号。
 * 只管「什么时候跑、今天还该不该跑」，不碰推理链（推理侧轮换仍走插件 rotation-guard）。
 *
 * 三时机：启动 20s 补签 / UTC+8 09:00 精确触发 / 每 10min 巡检兜底。
 * 闸门：当天成功即停；失败 3 次封顶；UTC+8 跨天归零。
 */

export const UTC8_OFFSET_MS = 8 * 3600_000;
export const DAILY_HOUR_UTC8 = 9;
export const CHECKIN_TICK_MS = 10 * 60_000;
export const BOOT_DELAY_MS = 20_000;
export const MAX_FAILS_PER_DAY = 3;

/** UTC+8 日界键（不用本机时区：服务端按自己账期结算） */
export function utc8DayKey(now = Date.now()) {
  return new Date(now + UTC8_OFFSET_MS).toISOString().slice(0, 10);
}

/** 距 UTC+8 当日 00:00 的毫秒数 */
export function msSinceUtc8Midnight(now = Date.now()) {
  const d = new Date(now + UTC8_OFFSET_MS);
  return ((d.getUTCHours() * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000;
}

/** 现在是否已进入 UTC+8 09:00 之后的签到窗口 */
export function inDailyWindow(now = Date.now(), hour = DAILY_HOUR_UTC8) {
  return msSinceUtc8Midnight(now) >= hour * 3600_000;
}

/** 到下一个 UTC+8 09:00 的毫秒数（用于一次性定时器） */
export function msUntilNextDailyWindow(now = Date.now(), hour = DAILY_HOUR_UTC8) {
  const since = msSinceUtc8Midnight(now);
  const target = hour * 3600_000;
  return since < target ? target - since : 24 * 3600_000 - since + target;
}

/**
 * 戳文件是否显示「今天真的领到了」。
 * 只有 OK / CLAIMED 算完成；NOTASK（今日无可领）/ DRYRUN / UNVERIFIED / FAIL 都算没办完，
 * 留给下一轮巡检补 —— 否则 09:00 前活动未刷新时的 NOTASK 会让闸门当天停摆、积分漏领。
 */
export function stampSaysDone(stamp, today) {
  const s = stamp || {};
  const list = Array.isArray(s.accounts) ? s.accounts : [];
  return s.date === today && list.length > 0
    && list.every((a) => a && (a.result === 'OK' || a.result === 'CLAIMED'));
}

/** 09:00 前拿到「今日无可领任务」：不算成功也不算失败，留给 09:00 后巡检再试 */
export function notaskBeforeWindow(accs, now = Date.now(), hour = DAILY_HOUR_UTC8) {
  const list = Array.isArray(accs) ? accs : [];
  return list.length > 0 && list.every((a) => a && a.result === 'NOTASK') && !inDailyWindow(now, hour);
}

/**
 * 判定这一轮该不该跑。
 * @returns {{run:boolean, reason:string, gate:object}}
 */
export function decide({ day, fails, done, stamp, now = Date.now(), why = '定时', hour = DAILY_HOUR_UTC8 }) {
  const today = utc8DayKey(now);
  const gateReset = { day: today, fails: 0, done: false };
  // 当天已真领到（戳文件为准）即停——必须在跨天重置之前判，否则闸门文件缺失/
  // 首次启动时，明明今天已签也会被「跨天重置」放行、白跑一次脚本。
  if (stampSaysDone(stamp, today)) {
    return { run: false, reason: '当天已成功', gate: { day: today, fails: 0, done: true } };
  }
  // UTC+8 跨天：闸门归零，今天第一次跑
  if (day !== today) {
    return { run: true, reason: '跨天重置', gate: gateReset };
  }
  const g = { day, fails: Number(fails) || 0, done: !!done };
  if (g.done) {
    return { run: false, reason: '当天已成功', gate: { ...g, done: true } };
  }
  // 当天失败封顶，不再骚扰上游
  if (g.fails >= MAX_FAILS_PER_DAY) {
    return { run: false, reason: `当天失败 ${g.fails} 次封顶`, gate: g };
  }
  // 09:00 前的巡检不签（启动补签、09:00 定时不受此限）
  if (why === '巡检' && !inDailyWindow(now, hour)) {
    return { run: false, reason: '09:00 前巡检不签', gate: g };
  }
  return { run: true, reason: 'ok', gate: g };
}
