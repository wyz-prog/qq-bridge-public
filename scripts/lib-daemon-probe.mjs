// lib-daemon-probe.mjs —— 守护判活三态纯判定（2026-12-22）。
//
// 现场（#68）：detached + windowsHide 的长跑守护里，tasklist / CIM 会间歇
// `Command failed`（一次性诊断脚本能跑通，常驻每 60s 长跑时隔三差五漏）。
// 旧 pidAlive 把"探测通道失败"直接当成"进程不存在"，活的 guard/sup/daemon
// 被误判死 → 看护重复拉起，实例一路膨胀。
//
// 这里只放不依赖外部命令的纯判定，便于单测；外部命令调用留在 bridge-daemon.mjs。
//
// 三态：
//   ALIVE    确证活着
//   DEAD     确证已死
//   UNKNOWN  探测不到（通道失败 / 信息不足）——不判死，本轮不动作

export const ALIVE = 'alive';
export const DEAD = 'dead';
export const UNKNOWN = 'unknown';

/**
 * kill(0) 抛错归类。
 * - EPERM：进程存在但当前无权打开句柄 = 活着（Windows 常见）。
 * - ESRCH：确证不存在。
 * - 其余错误（访问拒绝变体等）：信息不足，归 UNKNOWN，交给复核命令兜底。
 */
export function triageKill0(err) {
  const code = err?.code;
  if (code === 'EPERM') return ALIVE;
  if (code === 'ESRCH') return DEAD;
  return UNKNOWN;
}

/** tasklist 输出归类：行内命中该 PID = 活着；空输出 / 不命中 = 已死。 */
export function triageTasklist(out, pid) {
  return new RegExp(`\\b${pid}\\b`).test(String(out || '')) ? ALIVE : DEAD;
}

/**
 * 看护决策纯函数：根据本轮三态 + 累计计数，返回本轮动作与新计数。
 *
 * - ALIVE：计数清零，保持观察（hold）。
 * - DEAD：连续 dead 达 limitDead 才拉起（spawn）；否则继续 hold。
 * - UNKNOWN：攒 unknown 计数，绝不拉起；连续达 limitUnknown 返回 warn（提示探测通道
 *   可能故障，需人工看），但仍不动作。
 *
 * @param {string} state ALIVE/DEAD/UNKNOWN
 * @param {{dead:number, unknown:number}} streak
 * @param {number} limitDead 连续确证死亡多少轮才拉起
 * @param {number} limitUnknown 连续存疑多少轮打 WARN
 */
export function watchDecision(state, streak, limitDead, limitUnknown) {
  const next = { dead: streak.dead || 0, unknown: streak.unknown || 0 };
  if (state === ALIVE) {
    next.dead = 0;
    next.unknown = 0;
    return { action: 'hold', streak: next };
  }
  if (state === DEAD) {
    next.dead += 1;
    next.unknown = 0;
    return { action: next.dead >= limitDead ? 'spawn' : 'hold', streak: next };
  }
  // UNKNOWN
  next.unknown += 1;
  next.dead = 0;
  return { action: next.unknown >= limitUnknown ? 'warn' : 'hold', streak: next };
}

/**
 * bridge 以 code=0 退出之后该怎么动（2026-12-23）。
 *
 * 背景：重复实例起来后，bridge 自己的端口守卫会打一句「端口已被一个健康实例占用 → 本次启动自动退出」，
 * 那也是 code=0，被守护当成「主动重启」无限重拉（实测每 15s 一轮、当天 45 次）。
 * 判据：控制台端口还通 = 真身在跑 → 不拉；只有真退了才按存活时长做防抖。
 *
 * @param {{consoleAlive:boolean, ageMs:number, debounceMs?:number, recheckMs?:number}} input
 * @returns {{relaunch:boolean, delayMs:number, reason:string}}
 */
export function cleanExitPlan({ consoleAlive, ageMs, debounceMs = 20_000, recheckMs = 10_000 } = {}) {
  if (consoleAlive) return { relaunch: false, delayMs: recheckMs, reason: 'console-alive' };
  const age = Number.isFinite(ageMs) ? ageMs : Number.POSITIVE_INFINITY;
  const delayMs = age >= debounceMs ? 0 : Math.max(0, debounceMs - age);
  return { relaunch: true, delayMs, reason: delayMs ? 'debounce' : 'relaunch-now' };
}
