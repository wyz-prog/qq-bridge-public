/**
 * 豆包签到调度闸门 · 社区防封共识版
 *
 * 来源（2026-12-05 四层检索）：
 *   - dsh-doubao-signin（官方插件）：多账号自动择号、失效换号；每天 UTC+8 跳一次；
 *     网页代签返回 <qq-id> 会作废当天额度，绝不盲试。
 *   - doubaowork-connect（官方插件）：池内按顺序服务；登录失效 12h / 人工验证 30min /
 *     账号级限流 3min 分级冷却；网络错与上游格式错不换号（换了也只是重放同一个错）。
 *   - Doubao Dock（官方插件）：仅在明确「额度不足 / 账号级限流」时试下一个成员；
 *     每个账号每轮最多一次；暂避 60 秒。
 *   - tututashu/doubao-auto-checkin：双端定时 + 轮询兜底 + 全程幂等。
 *
 * 只管「什么时候跑、失败后等多久、该不该换号」，不碰推理链（模型轮换仍走 smartRegulate）。
 */

export const UTC8_OFFSET_MS = 8 * 3600_000;
export const DAILY_HOUR_UTC8 = 9;
export const DAILY_MINUTE_UTC8 = 30;
export const PATROL_MS = 30 * 60_000;
export const BOOT_DELAY_MS = 90_000;
export const MAX_FAILS_PER_DAY = 3;
// 社区口径（Doubao Dock 官方）：每个账号当天最多自动尝试 3 次；临时错误至少间隔 1 小时。
// 这是「访问活动页」的按号次数硬上限，独立于整轮闸门（整轮失败 3 次封顶）——
// 否则一个没签上的号会被 30min 巡检一天打开活动页 48 次，行为层直接把号搞疯。
export const MAX_VISITS_PER_ACCOUNT_PER_DAY = 3;

/** 分级冷却）：账号级错误才换号，网络错/参数错只短避让 */
export const COOLDOWN_MS = Object.freeze({
  expired: 12 * 3600_000,   // 登录失效
  verify: 30 * 60_000,      // 人工验证
  throttle: 3 * 60_000,     // 账号级限流
  quota: 3 * 60_000,        // 额度不足
  risk: 24 * 3600_000,      // 风控码（710010702 等，废当天额度）
  transient: 60 * 60_000,   // 跨轮：网络错/未知至少隔 1h 再试（社区口径）
});
// 脚本内单次 retry 的短避让：与跨轮冷却解耦。拉到 1h 会把 execFile 挂住直到 timeout。
export const RETRY_SLEEP_MS = 60_000;

/**
 * 按号每日访问预算（纯函数，不碰文件）。
 * visits: { 'YYYY-MM-DD': { profile: count } } —— 北京日 key，跨天自然归零。
 */
export function visitsExhausted(visits, profile, day, max = MAX_VISITS_PER_ACCOUNT_PER_DAY) {
  const n = Number(visits?.[day]?.[profile] || 0);
  return n >= max;
}
export function bumpVisit(visits, profile, day) {
  const next = { ...(visits || {}) };
  const d = { ...(next[day] || {}) };
  d[profile] = Number(d[profile] || 0) + 1;
  next[day] = d;
  return next;
}

/** 脚本的控频/并发/浏览器拦截结果——这些不是签到失败，桥接层不能计入 fails 或封顶。 */
export function isVisitBlocked(result) {
  return !!result && ['TOO_SOON', 'LOCKED', 'BROWSER'].includes(result.result);
}

export function utc8DayKey(now = Date.now()) {
  return new Date(now + UTC8_OFFSET_MS).toISOString().slice(0, 10);
}

export function msSinceUtc8Midnight(now = Date.now()) {
  const d = new Date(now + UTC8_OFFSET_MS);
  return ((d.getUTCHours() * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000;
}

export function inDailyWindow(now = Date.now(), hour = DAILY_HOUR_UTC8, minute = DAILY_MINUTE_UTC8) {
  return msSinceUtc8Midnight(now) >= (hour * 60 + minute) * 60_000;
}

export function msUntilNextDailyWindow(now = Date.now(), hour = DAILY_HOUR_UTC8, minute = DAILY_MINUTE_UTC8) {
  const since = msSinceUtc8Midnight(now);
  const target = (hour * 60 + minute) * 60_000;
  return since < target ? target - since : 24 * 3600_000 - since + target;
}

/**
 * 今天是否真的都签上了。只有 success/already 算完成；
 * submitted（点击后页面未确认）/ frozen / error 都算没办完，留给下一轮巡检补。
 */
export function stampSaysDone(stamp, today) {
  const s = stamp || {};
  const list = Array.isArray(s.results) ? s.results : [];
  return s.date === today && list.length > 0
    && list.every((a) => a && (a.status === 'success' || a.status === 'already'));
}

/**
 * 从脚本结果里分出失败类型，决定冷却时长与是否换号。
 * 只认账号级错误；网络错与参数错不换号（换了也是同一个错重放）。
 */
export function classifyFailure(results) {
  const list = Array.isArray(results) ? results : [];
  // 账号级错误优先于网络瞬错：先整轮扫账号级，扫不到才落到 transient。
  // 否则「账号1 网络错 + 账号2 限流」会被判成瞬错，漏掉真正该换号的信号。
  for (const r of list) {
    const s = `${r?.status || ''} ${r?.reason || ''}`;
    let kind = null;
    if (/710010702|710022004|710010202|风控|代签/.test(s)) kind = 'risk';
    else if (/人机验证|滑块|安全验证|verify/i.test(s)) kind = 'verify';
    else if (/登录失效|未登录|need-login|登录态过期|401|403/.test(s)) kind = 'expired';
    else if (/限流|throttle|429|Too Many/i.test(s)) kind = 'throttle';
    else if (/额度不足|余额不足|额度用尽|quota/i.test(s)) kind = 'quota';
    if (kind) return { kind, label: String(r?.label || ''), cooldownMs: COOLDOWN_MS[kind], switchAccount: true };
  }
  const bad = list.find((r) => r && ['error', 'unknown', 'submitted'].includes(r.status));
  if (bad) return { kind: 'transient', label: String(bad.label || ''), cooldownMs: COOLDOWN_MS.transient, switchAccount: false };
  return { kind: null, label: '', cooldownMs: 0, switchAccount: false };
}

/**
 * 单账号结果 → 下一步动作（显式轮换，避免"任何错误都换号"或"风控后继续点"）。
 *   stop  — 风控 / 人工验证：停整池，继续点别的号只会连锁触发风控
 *   next  — 登录失效 / 限流 / 额度不足 / 已成功：账号级已处理，换下一个
 *   retry — 网络错 / 未找到按钮：只重试当前号一次，不换号（换了也是同一个错重放）
 * @returns {{action:'stop'|'next'|'retry', kind:string|null, cooldownMs:number}}
 */
export function decideRotation(r) {
  const s = `${r?.status || ''} ${r?.reason || ''}`;
  let kind = null;
  if (/710010702|710022004|710010202|风控|代签|熔断/.test(s)) kind = 'risk';
  else if (/人机验证|滑块|安全验证|verify/i.test(s)) kind = 'verify';
  else if (/登录失效|未登录|need-login|登录态过期|401|403/.test(s)) kind = 'expired';
  else if (/限流|throttle|429|Too Many/i.test(s)) kind = 'throttle';
  else if (/额度不足|余额不足|额度用尽|quota/i.test(s)) kind = 'quota';
  if (kind === 'risk' || kind === 'verify') {
    return { action: 'stop', kind, cooldownMs: COOLDOWN_MS[kind] };
  }
  if (kind) return { action: 'next', kind, cooldownMs: COOLDOWN_MS[kind] };
  if (r?.status === 'success' || r?.status === 'already' || r?.status === 'budget') {
    // budget：本号今日访问次数到顶，换下一个号（不是停整池，别的号可能还没访问够）。
    return { action: 'next', kind: null, cooldownMs: 0 };
  }
  return { action: 'retry', kind: 'transient', cooldownMs: RETRY_SLEEP_MS };
}

/**
 * 本轮该不该跑。
 * @returns {{run:boolean, reason:string, gate:object}}
 */
export function decide({ day, fails, done, cooldownUntil, stamp, now = Date.now(),
                         why = '巡检', hour = DAILY_HOUR_UTC8, minute = DAILY_MINUTE_UTC8 }) {
  const today = utc8DayKey(now);
  const gateReset = { day: today, fails: 0, done: false, cooldownUntil: 0 };
  // 已真签必须先判，且在跨天重置之前——否则闸门文件缺失时，明明今天签过了也会白跑。
  if (stampSaysDone(stamp, today)) {
    return { run: false, reason: '当天已成功', gate: { day: today, fails: 0, done: true, cooldownUntil: 0 } };
  }
  if (day !== today) return { run: true, reason: '跨天重置', gate: gateReset };
  const g = { day, fails: Number(fails) || 0, done: !!done, cooldownUntil: Number(cooldownUntil) || 0 };
  if (g.done) return { run: false, reason: '当天已成功', gate: { ...g, done: true } };
  if (g.fails >= MAX_FAILS_PER_DAY) {
    return { run: false, reason: `当天失败 ${g.fails} 次封顶`, gate: g };
  }
  if (g.cooldownUntil > now) {
    return { run: false, reason: `冷却至 ${new Date(g.cooldownUntil).toISOString()}`, gate: g };
  }
  // 09:30 前的巡检不签（启动补签、09:30 定点不受此限）——社区：活动未刷新时不要空点。
  if (why === '巡检' && !inDailyWindow(now, hour, minute)) {
    return { run: false, reason: '签到窗前巡检不签', gate: g };
  }
  return { run: true, reason: 'ok', gate: g };
}
