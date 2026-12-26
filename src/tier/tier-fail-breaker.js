// tier-fail-breaker.js —— 「某档刚失败过，就先别反复撞」的统一闸（2026-12-18 老大令）。
//
// 为什么要有这一层：桥接自己的选档路径有 modelTierQuarantine / modelTierCooldown，
// 但 DSH 内核（插件 model-picker-auto）拿到「当前模型」后会自己重试，把终态失败写进
// state/desktop-tier-events.jsonl；桥接只是把那批事件灌进健康账（recordTierOutcome），
// **不给冷却、不给隔离** → isTierBlocked() 一直是 false → 下一发立刻又撞同一档。
// 近 26h 台账实测：256 条失败事件全是 src=dsh（qoder 98、raccoon 70+19、our-free 2），
// 而桥接自己的网关决策里那个档还是 attempts:[] —— 撞的是内核，闸在桥接外面。
//
// 这一层的定位：进程级、跨会话、跨来源（桥接自己的失败 + 内核回传的失败）的最小闸。
//   · 按 kind 给基础冷却：throttle 60s / server 180s / transport 180s / fail 180s / hard 600s / other 120s
//   · 连续失败翻倍，封顶 15 分钟；成功（kind=ok）立即清零
//   · 落盘 state/tier-fail-breaker.json，重启不忘（否则重启即复发）
// 它只管「短时间别撞」，长隔离仍归 modelTierQuarantine。
import fs from 'node:fs';
import path from 'node:path';

const BASE_MS = {
  throttle: 60_000,
  server: 180_000,
  transport: 180_000,
  fail: 180_000,
  hard: 600_000,
  other: 120_000,
};
const MAX_MS = 15 * 60_000;
const STATE_FILE_DEFAULT = '/srv/\qq-bridge\\state\\tier-fail-breaker.json';

let entries = null; // Map<tier, {until, strikes, kind, at, code}>
let stateFile = STATE_FILE_DEFAULT;
let lastSaveAt = 0;

function load() {
  if (entries) return entries;
  entries = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    for (const [tier, v] of Object.entries(raw?.entries || {})) {
      if (v && Number(v.until) > Date.now()) entries.set(tier, v);
    }
  } catch { /* 没文件/坏文件：从空开始 */ }
  return entries;
}

function save(force = false) {
  const now = Date.now();
  if (!force && now - lastSaveAt < 5_000) return;
  lastSaveAt = now;
  try {
    const out = {};
    for (const [tier, v] of load()) if (Number(v.until) > now) out[tier] = v;
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ at: new Date(now).toISOString(), entries: out }, null, 2));
  } catch { /* 落盘失败不影响拦截 */ }
}

/** 记一次失败。kind 与健康账一致：ok/quota/throttle/hard/server/transport/fail/other/client/content */
export function noteTierFailure(tier, kind, code = '') {
  const t = String(tier || '');
  const k = String(kind || '') || 'other';
  if (!t.includes('/')) return null;
  if (k === 'ok') { entries = load(); if (entries.delete(t)) save(true); return null; }
  if (k === 'client' || k === 'content') return null; // 参数型拒绝 / 内容拒答：不是档坏了
  const m = load();
  const prev = m.get(t);
  const now = Date.now();
  const stillCooling = prev && Number(prev.until) > now;
  const strikes = stillCooling ? Math.max(1, Number(prev.strikes) || 1) + 1 : 1;
  const base = BASE_MS[k] || BASE_MS.other;
  const ms = Math.min(MAX_MS, base * Math.pow(2, Math.min(3, strikes - 1)));
  const rec = { until: now + ms, strikes, kind: k, at: new Date(now).toISOString(), code: String(code || '').slice(0, 60) };
  m.set(t, rec);
  save();
  return rec;
}

/** 剩余冷却毫秒；0 = 可以撞 */
export function tierFailBlockedFor(tier, now = Date.now()) {
  const m = load();
  const v = m.get(String(tier || ''));
  if (!v) return 0;
  const left = Number(v.until) - now;
  if (left <= 0) { m.delete(String(tier)); return 0; }
  return left;
}

/** 整条链里最早能放行的时间（用于给调用方 429 + Retry-After，让内核别再当场重试） */
export function tierFailChainWait(tiers, now = Date.now()) {
  let min = 0;
  for (const t of tiers || []) {
    const left = tierFailBlockedFor(t, now);
    if (left > 0 && (min === 0 || left < min)) min = left;
  }
  return min;
}

export function tierFailSnapshot(now = Date.now()) {
  const m = load();
  const out = {};
  for (const [tier, v] of m) {
    const left = Number(v.until) - now;
    if (left > 0) out[tier] = { leftMs: left, strikes: v.strikes, kind: v.kind, code: v.code, at: v.at };
  }
  return out;
}

export function configureTierFailBreaker(file) {
  if (file) { stateFile = file; entries = null; }
  return stateFile;
}
