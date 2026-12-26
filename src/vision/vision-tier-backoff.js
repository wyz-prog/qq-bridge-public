// src/vision-tier-backoff.js —— 视觉档限流分级退避（2026-12-11，从 bridge.js 外移）
//
// 为什么外移：bridge.js 有行数硬上限（arch-gate 棘轮只许降不许涨），这段逻辑是纯状态机，
// 放模块里既好测又不占 bridge 配额。行为与原实现逐行一致。
//
// 背景（原注释）：视觉链首档 trae-local 撞上游 rate limit 后，旧逻辑只在会话创建时选一次模型，
// 之后永久复用这个坏会话 → 每次识图都卡在限流档，角色重置也注不进去。9 分钟白撞。
// 这里把 ms-pool.js 的分级冷却语义 + quota-scope-policy 的 RATE_ONLY 判据接到视觉档：
//   throttle(429/限流) → 3 分钟；transient(5xx/超时) → 2 分钟；
//   quota(真额度) → 次日 00:05；invalid(401/403) → 30 分钟。
// 连续 3 次容量错误才换档（对齐 MODEL_CHAIN_CAP_FALLBACK_N），避免瞬时抖动就滑档。
// 冷却时长加 full jitter（社区实测：打散重试时刻，防雷鸣效应拖长限流）。
import fs from 'node:fs';
import path from 'node:path';

export const VISION_TIER_COOLDOWN = {
  throttle: 3 * 60_000,
  transient: 2 * 60_000,
  invalid: 30 * 60_000,
  quota: 0 // 0 = 走次日 00:05，单独处理
};
export const VISION_TIER_FULL_JITTER = 0.25; // 冷却时间上加 0~25% 随机量
export const VISION_CAP_FALLBACK_N = 3;

/** 视觉档在状态文件里的键。 */
export function visionTierKey(tier) { return `${tier.provider}/${tier.model}`; }

/** 真额度耗尽的次日重置时刻（与 ms-pool.nextDailyReset 同口径，本地 00:05）。 */
export function nextDailyResetForVision(now = new Date()) {
  const reset = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 5, 0);
  return Math.max(60_000, reset.getTime() - now.getTime());
}

/**
 * @param {{stateDir:string, atomicWriteJson:Function, log:Function, isRateOnly?:Function}} deps
 */
export function createVisionTierBackoff({ stateDir, atomicWriteJson, log = () => {}, isRateOnly = () => false }) {
  const FILE = path.join(stateDir, 'vision-tier-state.json');
  const readState = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const writeState = (st) => {
    try { atomicWriteJson(FILE, st); } catch { /* 落盘失败不影响识图主流程 */ }
  };

  /** 视觉档是否处于冷却中（含 full jitter 已计入 until）。 */
  const cooling = (key, now = Date.now()) => {
    const rec = readState()[key];
    return !!(rec && Number(rec.until) > now);
  };

  /** 识图成功后清零该档的失败计数（冷却不主动清，让它自然到期，防抖）。 */
  const ok = (key) => {
    const st = readState();
    const rec = st[key];
    if (rec && (rec.fails || 0) > 0) {
      st[key] = { ...rec, fails: 0, lastOkAt: Date.now() };
      writeState(st);
    }
  };

  /** 识图失败后回写：分级冷却 + 连续失败计数。返回本次判定的 kind。 */
  const fail = (key, status, errText) => {
    const st = readState();
    const rec = st[key] || {};
    const text = String(errText || '');
    let kind;
    if (status === 402 || /\binsufficient[_\s-]?quota\b|余额不足|额度(已)?(用尽|耗尽|不足|用完)/i.test(text)) {
      kind = 'quota';
    } else if (isRateOnly(text) || status === 429) {
      kind = 'throttle';
    } else if (status === 401 || status === 403 || /unauthorized|invalid.?api.?key|鉴权失败/i.test(text)) {
      kind = 'invalid';
    } else {
      kind = 'transient';
    }
    const fails = (Number(rec.fails) || 0) + 1;
    // 限流类只有连续 N 次才值得换档；额度/鉴权是一次就换（永久失败没必要重试）。
    const shouldCool = kind === 'quota' || kind === 'invalid' || fails >= VISION_CAP_FALLBACK_N;
    let until = Number(rec.until) || 0;
    if (shouldCool) {
      const base = kind === 'quota' ? nextDailyResetForVision() : (VISION_TIER_COOLDOWN[kind] || VISION_TIER_COOLDOWN.transient);
      const jitter = Math.floor(base * VISION_TIER_FULL_JITTER * Math.random());
      until = Date.now() + base + jitter;
    }
    st[key] = {
      ...rec, kind, fails, until, lastFailAt: Date.now(),
      lastError: text.slice(0, 160),
      cooled: shouldCool ? true : !!rec.cooled
    };
    writeState(st);
    const coolNote = shouldCool ? (' → 冷却 ' + Math.round((until - Date.now()) / 1000) + 's') : '（未到换档线）';
    log(`[vision-tier] ${key} 失败分级=${kind} 连续${fails}次${coolNote}`);
    return kind;
  };

  return { readState, writeState, cooling, ok, fail };
}
