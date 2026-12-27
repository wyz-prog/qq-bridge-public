/**
 * 唤醒配置的归一化与判定（2026-12-13 从 bridge.js 搬出，第三组「纯函数群」）。
 *
 * 这一族管的是「她还能不能被叫醒」和「她有多困」：
 *   · defaultWakeConfigV2        默认唤醒配置（含随机休眠时长与硬上下界夹取）
 *   · refreshDefaultWakeConfigV2 只刷新「仍用默认值」的会话，绝不覆盖 AI/管理员设过的
 *   · isWakeableV2               防永眠：至少还剩一条能叫醒她的路吗
 *   · fatigueTierV2              疲惫四档（只对群聊生效）
 *
 * 它们的共同特征是**错了不报错**：配置写反了，她就永远不醒（静默）或者一直赖着不睡（刷屏），
 * 日志里都不一定看得出来。所以全部改成纯函数、可独立单测。
 *
 * 副作用一律留在桥接侧：写盘、定时器、日志都由调用方做，这里只回答「应该是什么」。
 */

import { venueOf } from '../bridge-pure-utils-misc.js';

/**
 * 默认唤醒配置。
 *
 * @param {object} wakeCfg  cfg.socialV2.wake
 * @param {number} now      当前时间（毫秒）
 * @param {() => number} random 随机数源（默认 Math.random，测试可注入）
 */
export function defaultWakeConfigV2(wakeCfg = {}, now = Date.now(), random = Math.random) {
  const w = wakeCfg || {};
  const defaultMode = w.defaultMode === 'active' ? 'active' : 'diving';
  const defaultInfinite = w.recommendedDefaultInfinite !== false;
  const recMin = Number(w.recommendedSleepMinMs) || 300000;
  const recMax = Number(w.recommendedSleepMaxMs) || 7200000;
  let finiteMs = recMin + random() * Math.max(0, recMax - recMin);
  const hardMin = Math.max(0, Number(w.sleepMinMs) || 0);
  const hardMax = Number(w.sleepMaxMs) || 0;
  if (hardMin > 0 && finiteMs < hardMin) finiteMs = hardMin;
  if (hardMax > 0 && finiteMs > hardMax) finiteMs = hardMax;
  return {
    mode: defaultMode,
    infinite: defaultInfinite,
    sleepUntil: defaultInfinite ? null : new Date(now + Math.round(finiteMs)).toISOString(),
    triggers: {
      atMention: w.recommendedAtMention !== false,
      nameMention: w.recommendedNameMention !== false,
      speakerIds: [],
      keywords: Array.isArray(w.recommendedKeywords) ? w.recommendedKeywords.map(String) : [],
      question: w.recommendedQuestion !== false,
      poke: w.recommendedPoke !== false,
      anyMessage: defaultMode === 'active',
      probability: Math.min(1, Math.max(0, Number(w.recommendedProbability) || 0)),
      // 语音默认开：有人发语音就是有人在说话，默认该接（老大 2026-10-31）。
      voice: w.recommendedVoice !== false
    },
    batchWindowMs: Math.max(1000, Number(w.batchWindowMs) || 8000),
    lastWakeAt: 0,
    wakeCount: 0,
    noActionCount: 0,
    confirmedAt: 0,
    confirmedBy: 'default'
  };
}

/**
 * 把「仍使用默认唤醒配置」的会话刷新为当前推荐/默认参数。
 * 只有 confirmedBy === 'default' 的会话才会被刷新；AI 或管理员显式设置过的
 * （set_wake_config / mark_read）不会被覆盖。
 *
 * @returns {boolean} 是否真的改了
 */
export function refreshDefaultWakeConfigV2(st, wakeCfg = {}, now = Date.now(), random = Math.random) {
  if (!st || !st.wakeConfig) return false;
  if (st.wakeConfig.confirmedBy !== 'default') return false;
  const def = defaultWakeConfigV2(wakeCfg, now, random);
  const old = st.wakeConfig;
  st.wakeConfig = {
    ...def,
    lastWakeAt: old.lastWakeAt || 0,
    wakeCount: old.wakeCount || 0,
    noActionCount: old.noActionCount || 0,
    confirmedAt: old.confirmedAt || 0,
    confirmedBy: 'default'
  };
  return true;
}

/**
 * 防「永眠」：当前配置是不是至少还剩一条能叫醒她的路。
 *
 * 真睡（有限睡眠 + 未到期的 sleepUntil）只算群聊的合法途径——私聊若被误设
 * finite+sleepUntil，不能让 timed 把它保下来，否则私聊会静默到睡醒。
 *
 * 注意：本函数只判定，不修状态；重置与落盘由调用方做。
 */
export function isWakeableV2(key, wc, now = Date.now()) {
  if (!wc || typeof wc !== 'object') return false;
  const tr = (wc.triggers && typeof wc.triggers === 'object') ? wc.triggers : {};
  const speakerIds = Array.isArray(tr.speakerIds) ? tr.speakerIds : [];
  const isGroup = venueOf(key).isGroup;
  const parsed = wc.sleepUntil ? Date.parse(wc.sleepUntil) : NaN;
  const timed = isGroup && !wc.infinite && Number.isFinite(parsed) && parsed > now;
  return wc.mode === 'active' || tr.anyMessage === true || tr.atMention === true || tr.nameMention === true
    || tr.poke === true || (Array.isArray(tr.keywords) && tr.keywords.length > 0) || tr.question === true
    || Number(tr.probability) > 0 || speakerIds.length > 0 || timed;
}

/**
 * 疲惫分级（2026-12-04，老大要「不同疲惫值在群里有不同表现」）：
 * 清醒 <35 / 轻度 ≥35 / 打盹 ≥55 / 真睡 ≥78。唤醒概率、环境冷却、话术提示都按档位走，
 * 且**只对群聊生效** —— 私聊（老大主号）永远不注入「想睡」，否则疲惫一高她就对着老大一直喊困。
 * 资料口径：临床嗜睡分级（轻度偶发困倦能自控 / 中度频繁打盹少言语效率降 /
 * 重度交谈中入睡反应迟钝），映射到四档行为而不是单一阈值。
 */
export function fatigueTierV2(key, st, wakeCfg = {}) {
  const fatigue = Number(st?.emotionFatigue) || 0;
  const wCfg = wakeCfg || {};
  if (!venueOf(key).isGroup) {
    return { fatigue, tier: 'private', prob: 1, cooldown: 1, hint: '' };
  }
  if (fatigue >= Number(wCfg.autoSleepFatigue ?? 78)) {
    return { fatigue, tier: 'sleep', prob: 0, cooldown: 1, hint: '（撑不住了，眼睛快睁不开）' };
  }
  if (fatigue >= Number(wCfg.autoDrowsyFatigue ?? 55)) {
    return {
      fatigue, tier: 'drowsy',
      prob: Number(wCfg.drowsyProbabilityScale ?? 0.2),
      cooldown: Number(wCfg.drowsyCooldownScale ?? 3),
      hint: '（有点打盹，提不起劲）'
    };
  }
  if (fatigue >= Number(wCfg.autoTiredFatigue ?? 35)) {
    return {
      fatigue, tier: 'tired',
      prob: Number(wCfg.tiredProbabilityScale ?? 0.7),
      cooldown: Number(wCfg.tiredCooldownScale ?? 1.3),
      hint: '（有点乏，脑子转得慢）'
    };
  }
  return { fatigue, tier: 'awake', prob: 1, cooldown: 1, hint: '' };
}