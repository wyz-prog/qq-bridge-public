// 她什么时候「醒」（2026-12-08 重写）
//
// 旧做法：固定 30 分钟一跳（带点抖动）。问题是社区早就指出的那条——
// 定时 agent 按钟走，不管有没有变化；大多数轮次什么都没发生，白烧 token，
// 表现上就是「到点被叫起来说一句不想动」。
//
// 现在照两套成熟做法叠加：
//   1. 事件驱动（Agent Patterns Catalog 里的 event-driven agent，成熟模式）：
//      有事件（有人说话 / 意图到期）→ 立刻醒；没事件 → 什么都不做。
//   2. Hawkes 自激点过程（人的行为是「短时爆发 + 长时空档」）：
//      自发念头的等待时间从指数分布采样，且刚发生过事情之后强度临时抬高、
//      随时间指数衰减 → 自然出现「刚做完又想接着做」的 burst。
//
// 铁律：
//   1. 兜底不可省：最长 6 小时一定醒一次，避免「看起来像死了」。
//   2. 采样用可注入的 rand，测试才能锁死；生产用 Math.random。
//   3. 事件要合并（30s 内同类事件只记一条），否则群里刷屏会把她叫醒几十次。
//   4. 本模块只回答「什么时候醒」，不决定「醒了做什么」——那是意愿层的事。
import fs from 'node:fs';
import path from 'node:path';
import { clampNumLoose as clampNum, absPathJoin as absPath } from '../shared-utils.js';

export const CLOCK_DEFAULTS = Object.freeze({
  enabled: true,
  baseGapMs: 2700000,        // 背景平均 45 分钟冒一个念头
  minGapMs: 90000,           // burst 上限：最快 90 秒一次
  maxGapMs: 21600000,        // 兜底 6 小时，必须醒一次
  excitationGain: 2.4,       // 自激强度：刚发生事后，事件率最高 ×3.4
  excitationTauMs: 1500000,  // 自激衰减时间常数 25 分钟
  nightGapMul: 3.0,          // 夜间背景间隔 ×3（更少醒，但不是禁言）
  nightFrom: 23,
  nightTo: 7,
  eventCoalesceMs: 30000,    // 同类事件 30 秒内合并
  eventsFile: 'state/autonomous/events.jsonl',
  pollMs: 15000,             // 等事件时的检查间隔（只读一个文件，不调模型）
  eventsKeep: 500,
  // 2026-12-11 意图过滤：别人在群里闲聊不该叫醒她（每次唤醒烧一次模型问"做不做"）。
  // 关掉即回到"任何事件都叫醒"的旧行为。
  intentFilter: true
});



export function resolveClockConfig(cfg = {}) {
  const raw = cfg?.autonomous?.clock;
  if (raw === false) return { ...CLOCK_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = CLOCK_DEFAULTS;
  return {
    enabled: r.enabled !== false,
    baseGapMs: clampNum(r.baseGapMs, d.baseGapMs, 60000, 12 * 3600000),
    minGapMs: clampNum(r.minGapMs, d.minGapMs, 10000, 3600000),
    maxGapMs: clampNum(r.maxGapMs, d.maxGapMs, 3600000, 48 * 3600000),
    excitationGain: clampNum(r.excitationGain, d.excitationGain, 0, 10),
    excitationTauMs: clampNum(r.excitationTauMs, d.excitationTauMs, 60000, 6 * 3600000),
    nightGapMul: clampNum(r.nightGapMul, d.nightGapMul, 1, 10),
    nightFrom: clampNum(r.nightFrom, d.nightFrom, 0, 23),
    nightTo: clampNum(r.nightTo, d.nightTo, 0, 23),
    eventCoalesceMs: clampNum(r.eventCoalesceMs, d.eventCoalesceMs, 0, 600000),
    eventsFile: typeof r.eventsFile === 'string' && r.eventsFile.trim() ? r.eventsFile.trim() : d.eventsFile,
    pollMs: clampNum(r.pollMs, d.pollMs, 2000, 120000),
    eventsKeep: clampNum(r.eventsKeep, d.eventsKeep, 50, 5000),
    intentFilter: r.intentFilter !== false
  };
}

/**
 * 2026-12-11 意图过滤：这条事件值不值得把她叫醒。
 * 背景：实测 25 条唤醒事件里 19 条是别人在群里闲聊（owner=false），
 * 每条都唤醒 → askWill 烧一次 qwen-flash → 她答"歇" → 记一条 REST。
 * 表现上就是"每 20 多分钟被催一次"。社区做法（proactive agent 意图过滤、
 * 沉默是默认）：只让"找她的"事件叫醒，群闲聊只记账（仍进事件账供 Hawkes 自激用）。
 * @returns {boolean} true=值得唤醒；false=只记账不叫醒
 */
export function shouldWakeOnEvent(event = {}, cfg = {}) {
  const c = resolveClockConfig(cfg);
  if (!c.intentFilter) return true; // 关过滤 → 全放行（向后兼容）
  const kind = String(event?.kind ?? 'event');
  const d = event?.detail && typeof event.detail === 'object' ? event.detail : {};
  if (kind === 'direct-message') return true;       // 找她的私聊
  if (kind === 'group-message') {
    // 群里：老大说话、或明确定向@她，才叫醒；普通闲聊不算。
    return d.owner === true || d.directed === true;
  }
  return true; // 未知事件保守放行，不因过滤弄丢别的唤醒源
}



function isNight(hour, from, to) {
  const h = ((Number(hour) % 24) + 24) % 24;
  if (from === to) return false;
  return from > to ? (h >= from || h < to) : (h >= from && h < to);
}

/**
 * 当前的事件率（每毫秒）。
 * λ = 背景（昼夜调制） × 自激系数
 * 自激系数 = 1 + gain·e^(-Δt/τ)，Δt 是距上一次「有事发生」的时长。
 */
export function currentIntensity({ at = Date.now(), cfg = {}, lastAt = 0 } = {}) {
  const c = resolveClockConfig(cfg);
  const night = isNight(new Date(at).getHours(), c.nightFrom, c.nightTo);
  const base = 1 / (night ? c.baseGapMs * c.nightGapMul : c.baseGapMs);
  const dt = Number(lastAt) > 0 ? Math.max(0, at - Number(lastAt)) : Infinity;
  const excite = Number.isFinite(dt) ? 1 + c.excitationGain * Math.exp(-dt / c.excitationTauMs) : 1;
  return base * excite;
}

/** 采样下一次自发念头的等待时长（指数分布 = 泊松过程的间隔；长尾自然出现）。 */
export function sampleGap({ at = Date.now(), cfg = {}, lastAt = 0, rand = Math.random, drive = null } = {}) {
  const c = resolveClockConfig(cfg);
  // 2026-12-10（对齐 animat-agent 的做法）：驱力只调「念头来得多密」，不决定做不做。
  // drive 是她自己想做事/想说话的劲头（0~1）：劲头大 → 醒得勤；满足够了 → 醒得稀。
  // 这样「想做就做、不想做可以很久不做」是曲线自然长出来的，不是我们排的班。
  const d = drive === null || drive === undefined ? NaN : Number(drive);
  const mul = Number.isFinite(d) ? 0.45 + 1.55 * Math.min(1, Math.max(0, d)) : 1;
  const lam = currentIntensity({ at, cfg, lastAt }) * mul;
  const u = Math.min(1 - 1e-9, Math.max(1e-9, Number(rand()) || 1e-9));
  const gap = -Math.log(1 - u) / lam;
  return Math.min(c.maxGapMs, Math.max(c.minGapMs, gap));
}

export function nextWakeAt({ at = Date.now(), cfg = {}, lastAt = 0, rand = Math.random } = {}) {
  return at + sampleGap({ at, cfg, lastAt, rand });
}

/** 事件队列：谁都可以往里写一行（桥接收到消息时写），调度器只读。 */
export function pushEvent({ root = '', cfg = {}, at = Date.now(), kind = 'event', detail = {}, fsImpl = fs } = {}) {
  const c = resolveClockConfig(cfg);
  const file = absPath(root, c.eventsFile);
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    let rows = [];
    try {
      rows = String(fsImpl.readFileSync(file, 'utf8')).split(/\r?\n/).filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { rows = []; }
    // 合并：同类事件在窗口内只留一条，避免群里刷屏把她叫醒几十次。
    const last = rows[rows.length - 1];
    if (last && last.kind === kind && at - Number(last.at || 0) < c.eventCoalesceMs) {
      last.at = at;
      last.n = (Number(last.n) || 1) + 1;
    } else {
      rows.push({ at, kind: String(kind).slice(0, 40), detail: detail && typeof detail === 'object' ? detail : {}, n: 1 });
    }
    if (rows.length > c.eventsKeep) rows = rows.slice(-c.eventsKeep);
    fsImpl.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    return { ok: true, coalesced: !!(last && last.kind === kind && at - Number(last.at || 0) < c.eventCoalesceMs) };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 80) };
  }
}

export function readEvents({ root = '', cfg = {}, since = 0, fsImpl = fs } = {}) {
  const c = resolveClockConfig(cfg);
  try {
    const rows = String(fsImpl.readFileSync(absPath(root, c.eventsFile), 'utf8')).split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    return rows.filter((r) => Number(r?.at) > Number(since || 0));
  } catch { return []; }
}

export function latestEventAt({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const rows = readEvents({ root, cfg, since: 0, fsImpl });
  const last = rows[rows.length - 1];
  return Number(last?.at) || 0;
}

/**
 * 等到「该醒了」：先按重尾采样定时；期间若有新事件，最多 pollMs 内提前返回。
 * 事件检查只读一个 JSONL 的时间戳，不调模型，成本可以忽略。
 */
export async function waitForWake({
  delayMs, eventsFile, sinceAt = 0, pollMs = 15000, now = () => Date.now(), sleep = null, fsImpl = fs, cfg = {}
} = {}) {
  const started = now();
  const deadline = started + Math.max(0, Number(delayMs) || 0);
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const seen = Number(sinceAt) || 0;
  let lastSize = -1;
  let lastWakeSeen = seen; // 最后一条"值得唤醒"的事件时间；群闲聊不推进它
  for (;;) {
    const t = now();
    if (t >= deadline) return { reason: 'timer', delayMs: t - started };
    // 事件文件变了才去解析，避免每 15 秒都读全量。
    let size = -1;
    try { size = fsImpl.statSync(eventsFile).size; } catch { size = -1; }
    if (size !== lastSize) {
      lastSize = size;
      const rows = (() => {
        try {
          return String(fsImpl.readFileSync(eventsFile, 'utf8')).split(/\r?\n/).filter(Boolean)
            .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        } catch { return []; }
      })();
      // 2026-12-11 意图过滤：只被"值得唤醒"的事件提前叫醒（找她的私聊/定向@）。
      // 群闲聊仍写在事件账里（Hawkes 自激照用），但不打断她的睡眠。
      const last = rows[rows.length - 1];
      if (last && Number(last.at) > lastWakeSeen) {
        if (shouldWakeOnEvent(last, cfg)) {
          lastWakeSeen = Number(last.at);
          return { reason: 'event', delayMs: t - started, event: last };
        }
        // 不值得唤醒（群闲聊）：只记账不打断睡眠，不推进 lastWakeSeen，
        // 这样紧接着来一条"找她的"仍会被判为值得并叫醒。
      }
    }
    await wait(Math.min(pollMs, Math.max(250, deadline - t)));
  }
}

export const DEFAULTS = CLOCK_DEFAULTS;
