// 自主调度器：把"总闸开了却不会自己跑"补成 presence 驱动的常驻循环。
// 社区机制借鉴（2026-12-05 四层检索，详见 dsh-autonomous-mvp/docs/autonomous-scheduler.md）：
//   · Agent Autoloop  → TTL 跳数熔断（超 8 跳只记录不派活，防 agent 互相触发死循环）
//   · LIVE WATCH      → 原子领取 + 409 冲突 + 过期接管（防并发重复、进程猝死卡死）
//   · OpenClaw        → heartbeat 周期唤醒（轻量轮询，不做系统级定时器常驻）
//   · DSH 夜班        → 挂起零消耗 + 空转门禁（无事可做就不写、不烧 token）
// 边界：本模块只决定「何时 tick、能不能领、会不会空转」，执行仍走 A2Runner，审计仍走 audit-lib。
import fs from 'node:fs';
import path from 'node:path';

export const SCHEDULER_DEFAULTS = Object.freeze({
  enabled: false,          // 总闸：显式 true 才派活
  maxHops: 8,              // TTL 跳数：agent 交回事件再派，超过 8 跳熔断
  claimTtlMs: 10 * 60_000, // 领取过期：进程猝死后 10min 可被接管
  heartbeatMs: 30 * 60_000,// 心跳基准周期：实际另加 jitter 抖动（见 nextHeartbeatDelay）
  idleSilentRounds: 3,     // 连续 N 轮无实质动作 → 静默，不空转烧 token
  // 自由度（2026-12-06 用户：「别像赶着他每 30min 强制做一件，要更多自由」）：
  jitterRatio: 0.4,        // 心跳间隔有界抖动 ±40% → 18~42min，不再准点打卡
  actChance: 0.7,          // 每次醒来想做事的概率，其余轮次自主选择安静待着
  restStreakMax: 3         // 连歇 N 轮后强制动一下，防躺平（交给调度循环读状态）
});

// 节律预算（2026-12-07）：hops 原本是「每天 8 跳」硬上限，撞上就整天躺平。
// 改成令牌桶：白天按小时缓慢恢复、夜间更慢、最多攒 burst 点，用 1 点做一件事。
// 效果是活动自然摊到全天，而不是上午把一天过完、下午起就死。
export const RHYTHM_DEFAULTS = Object.freeze({
  enabled: true,
  hourly: 0.75,       // 白天每小时恢复 0.75 点（≈ 80min 一件）
  nightHourly: 0.25,  // 夜间每小时 0.25 点（≈ 4h 一件，深夜低频但不断线）
  burst: 2,           // 最多攒 2 点，允许偶尔连做两件，不能囤成一天 20 件
  wakeHour: 8,        // 本地时间白天窗口起
  sleepHour: 23       // 本地时间白天窗口止（含夜班语义）
});

export function resolveRhythmConfig(cfg = {}) {
  const raw = cfg?.autonomous?.scheduler?.rhythm;
  if (raw === false) return { ...RHYTHM_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = RHYTHM_DEFAULTS;
  const dec = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  return {
    enabled: r.enabled !== false,
    hourly: dec(r.hourly, d.hourly, 0.05, 12),
    nightHourly: dec(r.nightHourly, d.nightHourly, 0, 12),
    burst: dec(r.burst, d.burst, 0.5, 24),
    wakeHour: Math.floor(dec(r.wakeHour, d.wakeHour, 0, 23)),
    sleepHour: Math.floor(dec(r.sleepHour, d.sleepHour, 0, 23))
  };
}

/** 本地日期（YYYY-MM-DD）。跨天归零按本机日界，不按 UTC——否则北京 08:00 就重置一天。 */
export function localDayKey(at = Date.now()) {
  const d = new Date(at);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function isWakingHour(hour, r) {
  const w = r.wakeHour;
  const s = r.sleepHour;
  if (w === s) return true;
  return w < s ? (hour >= w && hour < s) : (hour >= w || hour < s);
}

/** 当前时刻的恢复速率（点/小时）。 */
export function rhythmRate({ at = Date.now(), cfg = {} } = {}) {
  const r = cfg?.rhythm?.enabled !== undefined ? cfg.rhythm : resolveRhythmConfig(cfg);
  return isWakingHour(new Date(at).getHours(), r) ? r.hourly : r.nightHourly;
}

/** 令牌桶：按经过时间补 credit，最多到 burst；不改 hops（hops 仍是当日总账）。 */
export function refillCredit({ state = {}, at = Date.now(), cfg = {} } = {}) {
  const r = cfg?.rhythm?.enabled !== undefined ? cfg.rhythm : resolveRhythmConfig(cfg);
  if (!r.enabled) return { ...state, credit: r.burst, lastRefillAt: at };
  const burst = r.burst;
  let credit = Number(state.credit);
  if (!Number.isFinite(credit)) credit = burst; // 旧状态无 credit → 给一桶满额度，平滑迁移
  let last = Number(state.lastRefillAt);
  if (!Number.isFinite(last) || last > at) last = at;
  const hours = Math.max(0, (at - last) / 3600000);
  credit = Math.min(burst, credit + hours * rhythmRate({ at, cfg: { rhythm: r } }));
  return { ...state, credit: Math.round(credit * 1000) / 1000, lastRefillAt: at };
}

/**
 * 空转 / 连歇状态的下一次取值（2026-12-07）。
 * 修「静默只静默一轮」：原实现撞 idleSilentRounds 后每轮继续 +1，CPU 一忙就被
 * 永久静默到跨天。现在静默一次就把计数清零，下轮重新评估。
 * 暂停（资源/冻结）不计空转——那不是她的空转，是外部环境不让动。
 */
export function nextIdleState({ idleRounds = 0, decision = {}, didWork = false, outcome = '', restStreak = 0 } = {}) {
  if (decision?.silent === true) return { idleRounds: 0, restStreak };
  if (decision?.rest === true) return { idleRounds, restStreak: restStreak + 1 };
  if (didWork) return { idleRounds: 0, restStreak: 0 };
  if (outcome === 'denied' || outcome === 'failed') return { idleRounds: idleRounds + 1, restStreak: 0 };
  return { idleRounds, restStreak: 0 }; // paused / frozen / skipped：不算空转
}

export function resolveSchedulerConfig(cfg = {}) {
  const raw = cfg?.autonomous?.scheduler;
  if (raw === false) return { ...SCHEDULER_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = SCHEDULER_DEFAULTS;
  const num = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : def;
  };
  // ratio/chance 是 0~1 的小数，单独解析（num 会 floor 掉）。
  const ratio = (v, def, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };
  return {
    enabled: cfg?.autonomous?.enabled === true && r.enabled !== false,
    maxHops: num(r.maxHops, d.maxHops, 1, 64),
    claimTtlMs: num(r.claimTtlMs, d.claimTtlMs, 1000, 24 * 3600_000),
    heartbeatMs: num(r.heartbeatMs, d.heartbeatMs, 10_000, 24 * 3600_000),
    idleSilentRounds: num(r.idleSilentRounds, d.idleSilentRounds, 1, 100),
    jitterRatio: ratio(r.jitterRatio, d.jitterRatio, 0, 0.9),
    actChance: ratio(r.actChance, d.actChance, 0.01, 1),
    restStreakMax: num(r.restStreakMax, d.restStreakMax, 1, 100),
    rhythm: resolveRhythmConfig(cfg)
  };
}

// ── 自由度：确定性抖动 + 意愿（不用 Math.random，可复现、判据能锁）──────
// 社区做法（OpenClaw heartbeat jitter PR / DynamicInterval bounded jitter）：
// fixed interval 机械、多实例同频，jitter 让节奏 organic。这里用 at 做种子的
// 确定性哈希，同 at 必得同值；生产每次心跳 at 不同，天然散开，日志也可复算。
function seededUnit(at, salt = 0) {
  let h = (Number(at) ^ (0x9e3779b9 + salt)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296; // [0,1)
}

/** 下一次心跳间隔：base ± jitter，确定性不重复打卡。 */
export function nextHeartbeatDelay({ at = Date.now(), cfg = {} } = {}) {
  const c = cfg?.maxHops ? cfg : resolveSchedulerConfig(cfg);
  const base = Number(c.heartbeatMs) || SCHEDULER_DEFAULTS.heartbeatMs;
  const j = Number(c.jitterRatio) || 0;
  if (j <= 0) return base;
  const u = seededUnit(at);
  return Math.max(1, Math.round(base * (1 - j + 2 * j * u)));
}

// hops 按天归零：autoloop TTL 是「单次工作链预算」，不是全局累加器。
// 否则 hops 只涨不降，撞 maxHops 后 decideTick 永远 fused→SKIP = 自主永久停摆。
// day 用**本地日期**（2026-12-07 改）：原来用 UTC，北京 08:00 就翻篇，等于她一早把
// 一天额度用光、下午起整天躺平。旧状态无 day 视为新的一天，平滑归零。
export function rolloverHops(state = {}, at = Date.now()) {
  const day = localDayKey(at);
  if (state?.day === day) return { ...state };
  return {
    hops: 0, idleRounds: 0, restStreak: 0, day,
    // 跨天保留攒下的 credit（最多 burst），但把补点起点拨到此刻，避免把整夜重复算一遍。
    credit: Number.isFinite(Number(state?.credit)) ? Number(state.credit) : undefined,
    lastRefillAt: at
  };
}

/** 一次心跳该不该派活。社区四机制里"派活前"的判据集中在这里。 */
export function decideTick({ hops = 0, presence = 'AWAY', enabled, cfg = {}, at = Date.now(), idleRounds = 0, mood, restStreak = 0, credit } = {}) {
  const c = cfg?.maxHops ? cfg : resolveSchedulerConfig(cfg);
  // 显式 enabled 参数优先（测试/调度循环直接传）；没传才回落到 cfg.enabled。
  const gate = enabled === undefined ? c.enabled : enabled;
  if (gate === false || gate !== true) {
    return { tick: false, reason: '总闸未开', hops, at };
  }
  // 2026-12-06 用户语义：在场只做不抢窗口鼠标的安静动作（写笔记等），
  // 侵入动作（screenshot/ocr/open_app）必须真离场才派。invasive 许可交给
  // intent-lib 用 presence + idleMs 复核，这里先按 presence 粗分档。
  const intrusiveAllowed = presence === 'AWAY';
  if (Number.isInteger(hops) && hops >= c.maxHops) {
    return { tick: false, reason: `TTL 跳数熔断：已达 ${hops}/${c.maxHops} 跳，只记录不派活`, hops, at, fused: true, intrusiveAllowed };
  }
  if (Number.isInteger(idleRounds) && idleRounds >= c.idleSilentRounds) {
    return { tick: false, reason: `空转门禁：连续 ${idleRounds} 轮无实质动作，静默不烧 token`, hops, at, silent: true, intrusiveAllowed };
  }
  // 节律预算（2026-12-07）：有 credit 才算，旧调用不传 → 保持原行为。
  // 白天缓慢补点、夜间更慢，避免"上午把一天过完、下午起躺平"。
  const rhythm = c.rhythm;
  if (Number.isFinite(credit) && rhythm?.enabled && credit < 1) {
    const rate = rhythmRate({ at, cfg: { rhythm } });
    return {
      tick: false, reason: `节律预算不足：${credit.toFixed(2)}/1 点（当前 ${rate}/h）`,
      hops, credit, at, throttled: true, intrusiveAllowed
    };
  }
  // 自由度：醒来后他自己决定这轮做不做。mood（0~1）由调度循环按 at 确定性算出，
  // 低 mood 且未连歇到上限 → 自主选择安静待着；不传 mood 则走旧行为（向后兼容）。
  const actChance = Number.isFinite(c.actChance) ? c.actChance : SCHEDULER_DEFAULTS.actChance;
  const restMax = Number.isInteger(c.restStreakMax) ? c.restStreakMax : SCHEDULER_DEFAULTS.restStreakMax;
  const wantsRest = Number.isFinite(mood) && mood > actChance;
  if (wantsRest && Number.isInteger(restStreak) && restStreak >= restMax) {
    return { tick: true, reason: `连歇 ${restStreak} 轮，该动一动了`, hops, at, intrusiveAllowed, forcedAction: true };
  }
  if (wantsRest) {
    return { tick: false, rest: true, reason: '这轮想安静待着，不派活', hops, at, intrusiveAllowed };
  }
  const reason = intrusiveAllowed
    ? '离场且未熔断，派活'
    : '在场或疑似在场，只派不抢窗口鼠标的安静动作';
  return { tick: true, reason, hops, at, intrusiveAllowed };
}

// ── 原子领取（LIVE WATCH）──────────────────────────────────────────────
// 单文件 JSON 账：同一 task 同时只允许一个 owner；过期自动接管（进程猝死不卡死）。
// 用 rename 式写保证原子语义；读不健全文件当空，不抛错阻断调度。
function readClaims(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
function writeClaims(file, claims) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(claims), 'utf8');
  fs.renameSync(tmp, file);
}

export function tryClaim({ file, task, owner, at = Date.now(), ttlMs = SCHEDULER_DEFAULTS.claimTtlMs } = {}) {
  const claims = readClaims(file);
  const key = String(task);
  const cur = claims[key];
  if (cur && typeof cur === 'object') {
    const expired = Number.isFinite(cur.expiresAt) && at >= cur.expiresAt;
    if (!expired) {
      if (cur.owner === owner) {
        return { ok: false, reason: `幂等：owner=${owner} 已持有 task=${key}，不重复执行`, code: 'ALREADY_HELD', cur };
      }
      return { ok: false, reason: `409 冲突：task=${key} 已被 ${cur.owner} 领取（未过期）`, code: 'CONFLICT', cur };
    }
    // 过期 → 接管
  }
  claims[key] = { owner, claimedAt: at, expiresAt: at + ttlMs };
  writeClaims(file, claims);
  return { ok: true, reason: cur ? '过期领取已接管' : '领取成功', code: cur ? 'RECLAIMED' : 'CLAIMED', cur: claims[key] };
}

// 常驻循环日志：进程自己 append，不依赖启动方把 stdout 重定向到哪个文件。
// 背景（2026-12-06）：15:05 起的调度器被 agent 后台拉起，stdout 落到别处，
// logs/autonomous-scheduler-loop.log 停在 12:39 —— 进程在跑，日志像死了。
// 边界：写文件失败就降级为只打屏（不让日志把调度器带崩），之后不再反复重试。
export function createLoopLogger({ file, write = (s) => process.stdout.write(`${s}\n`) } = {}) {
  let ok = true;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { ok = false; }
  return {
    file,
    get ok() { return ok; },
    line(s = '') {
      try { write(s); } catch { /* 打屏失败不影响调度 */ }
      if (!ok) return;
      try { fs.appendFileSync(file, `${s}\n`, 'utf8'); } catch { ok = false; }
    }
  };
}

export function reclaimExpired({ file, at = Date.now() } = {}) {
  const claims = readClaims(file);
  let removed = 0, kept = 0;
  for (const [k, v] of Object.entries(claims)) {
    if (v && Number.isFinite(v.expiresAt) && at >= v.expiresAt) { delete claims[k]; removed++; }
    else kept++;
  }
  if (removed) writeClaims(file, claims);
  return { removed, kept, claims };
}
