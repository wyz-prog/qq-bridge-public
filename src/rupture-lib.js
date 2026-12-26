/**
 * rupture-lib.js — 破裂-修复弧（2026-11-20）
 *
 * ── 要解决的具体现象 ─────────────────────────────────────────────────
 * 老大 11-20 那句「你走的时候，我不拦」不是单点失误，是**结构问题**：
 * 她认错 → 情绪归零 → 下一轮恢复正常客服 → 这件事在她身上没留下任何后续。
 * 真人不是这样。真人的顺序是 摩擦 → 破裂 → 距离 → 修复 → 更深
 * （Pocket Animus 的 relationship arc；Replika 研究正是在这一步失分：
 *  它「立刻重申忠诚」，把距离这一步跳过去了，所以和好也变得廉价）。
 *
 * ── 为什么用时间窗而不是轮数 ─────────────────────────────────────────
 * 轮数要维护「第几轮了」的计数，而 buildWakePromptV2 一轮可能被调用多次
 * （bootstrap / 正式 / 重投），递减会重复扣。时间窗无状态、幂等、可重入，
 * 代价只是「他连发十条也只算一段」，而这恰好是我们要的语义。
 *
 * ── 三条纪律 ─────────────────────────────────────────────────────────
 * 1. 只在私聊用。群里冷脸是社交事故，不是人味。
 * 2. 默认 18 分钟，可配。宁可短——她要的是「有脾气」，不是「难哄」。
 * 3. 对方一递软话立刻清。人设是「心软藏不住、一秒破功」，端着就不是她了。
 */

import fs from 'node:fs';
import path from 'node:path';

const FILE_NAME = 'rupture.json';

/** 默认时长：18 分钟。够跨过「吵完那几句」，又不至于让人以为她记仇。 */
export const RUPTURE_DEFAULTS = Object.freeze({
  enabled: true,
  ms: 18 * 60 * 1000,
  /** 最多保留多少条会话记录，防文件无限长 */
  maxKeys: 40
});

/** 他递软话 = 立刻和好。宁可多认几种说法，也别让她把台阶踩空。 */
export const SOFT_RE = /对不起|我错了|是我不好|别生气|不气了|不气啦|哄你|哄哄|原谅|抱抱|抱一下|乖|回来吧|我回来|不吵了|和好|sorry|错怪你/;

function statePath(dir) {
  return path.join(dir, FILE_NAME);
}

function readAll(dir) {
  try {
    const raw = fs.readFileSync(statePath(dir), 'utf8');
    const j = JSON.parse(raw);
    return (j && typeof j === 'object' && j.byKey && typeof j.byKey === 'object') ? j : { version: 1, byKey: {} };
  } catch {
    return { version: 1, byKey: {} };
  }
}

function writeAll(dir, data) {
  const p = statePath(dir);
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

/**
 * 记一段「还没好」。已存在且未过期时不重置计时（否则他每说一句就续一次，永远好不了）。
 * @returns {{until:number, created:boolean}}
 */
export function noteRupture(dir, key, { now = Date.now(), reason = '', ms = RUPTURE_DEFAULTS.ms } = {}) {
  const cur = readAll(dir);
  const prev = cur.byKey[key];
  if (prev && Number(prev.until) > now) {
    return { until: Number(prev.until), created: false };
  }
  cur.byKey[key] = {
    at: now,
    until: now + Math.max(60 * 1000, Number(ms) || RUPTURE_DEFAULTS.ms),
    reason: String(reason || '').slice(0, 120)
  };
  // 顺手清过期 + 限长（按时间保留最近的）
  const entries = Object.entries(cur.byKey).filter(([, v]) => Number(v?.until) > now - 24 * 3600 * 1000);
  entries.sort((a, b) => Number(b[1].until) - Number(a[1].until));
  cur.byKey = Object.fromEntries(entries.slice(0, RUPTURE_DEFAULTS.maxKeys));
  try { writeAll(dir, cur); } catch { /* 写不进去就当作没有——宁可少一次冷淡，不能报错拖垮回复 */ }
  return { until: cur.byKey[key]?.until ?? 0, created: true };
}

/**
 * 读当前是否还在冷淡期。过期即视为没有（不写盘，读多遍结果一致）。
 * @returns {{active:boolean, remainsMs:number, cause:string}|null}
 */
export function readRupture(dir, key, { now = Date.now() } = {}) {
  const cur = readAll(dir);
  const it = cur.byKey?.[key];
  if (!it) return null;
  const until = Number(it.until) || 0;
  if (until <= now) return null;
  return { active: true, remainsMs: until - now, cause: String(it.reason || '') };
}

/** 他递软话 / 事情过去了 → 清掉。返回是否真的清了一条。 */
export function clearRupture(dir, key) {
  const cur = readAll(dir);
  if (!cur.byKey?.[key]) return false;
  delete cur.byKey[key];
  try { writeAll(dir, cur); } catch { /* 清不掉不影响主链路，最多多冷一轮 */ }
  return true;
}

/** 他这句话是软话吗 */
export function isSoftSignal(text) {
  return SOFT_RE.test(String(text || ''));
}
