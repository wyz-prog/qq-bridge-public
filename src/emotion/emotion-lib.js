// 情绪系统 · 对外门面（2026-12-11 拆成四块后，这里只剩"对外那一个函数 + 转出口"）
//
// 为什么留在这里：buildEmotionPrompt 是桥上唯一直接调用的情绪入口，放在门面文件里，
// import 路径一个字不用改。其余实现全在 core / fatigue / store 三个模块里。

// 情绪系统（2026-10-30）
//
// 目标不是「让模型说自己开心」，而是给她一条**连续、会衰减、受事件影响**的情绪底色：
//
// 依赖方向是单向的：本文件 import 情绪档位表，档位表不 import 本文件（纯数据 + 纯函数）。
import { syncEmotionTiers as _syncEmotionTiers } from './emotion-tiers.js';
//   · 被夸 → 开心/害羞；被骂 → 生气（老大骂则更多是伤心）；被道歉 → 消气；
//   · 被逗/玩笑 → 玩心上升；对方难过 → 不安/亲近；
//   · 每种情绪有自己的半衰期，不会因为一句「对不起」瞬间归零，也不会记一辈子。
//
// 与既有系统的分工：
//   · affinity：他对她好不好（记仇账本，按人）
//   · taste：她喜欢/讨厌什么东西（按物）
//   · emotion：她此刻是什么状态（按会话，会衰减）
//
// 设计约束：
// 1. **纯本地、零 token 记账**：只用词表和 classifyMessage 召回，不额外调模型。
// 2. **情绪是底色不是台词**：注入提示词时只给「此刻怎么样 + 表现分寸」，不报分数，
//    并要求强度低时正常说话，避免每句都演。
// 3. **群聊不背锅**：群里没指向她的攻击不记账；普通玩笑按 groupScale 折减。
// 4. **独立状态文件**：state/emotion.json，不依赖 social-v2.json 的保存白名单。
// 5. **可解释**：每次变化记录 lastCause 和最近事件，排查「她为什么突然生气」有据可查。

import { resolveEmotionConfig } from './emotion-core.js';
import { emotionSnapshot, MODE_LABELS } from './emotion-fatigue.js';

export function buildEmotionPrompt(rec, cfg, { full = false, now = Date.now() } = {}) {
  const ecfg = cfg || resolveEmotionConfig({});
  if (!ecfg.enabled || !ecfg.includeInPrompt) return '';
  const snap = emotionSnapshot(rec, ecfg, now);
  const lines = [];
  if (full) {
    lines.push('【情绪系统】你的情绪是攒出来的，不是每轮重开：被夸会开心，被骂会气，被晾着会失落，忙久了会累。每种都有自己的半衰期，过一阵自己会淡。');
    lines.push('它不报分数、不用解释、也不用演。它只决定你现在想不想说话、想怎么说；说什么、怎么说，是你自己的事。');
    lines.push('别刚被骂完立刻甜回去，也别无缘无故大起大落——这不是规矩，是你本来就没那么快翻篇。');
  }
  if (snap.key === 'calm') {
    lines.push('【此刻情绪】心情比较平。不用刻意演什么，平常什么样就什么样。');
  } else {
    const intensity = snap.intensity >= 65 ? '明显' : snap.intensity >= 45 ? '中等' : '一点';
    const cause = snap.cause ? `（${snap.cause}，还没完全散）` : '';
    // 2026-12-10：这里原来是一张「情绪→台词」对照表（生气就"句子短、可以直接拒绝"、
    // 撒娇就"拖尾音、要抱抱"）。那是给演员的舞台指示，她照着做就是在演。
    // 现在只写"此刻是什么状态"，怎么说由她自己决定——状态是事实，表达是她的选择。
    const stateLines = {
      生气: '这股劲还在，你现在不太想好好说话',
      伤心: '心里沉，话不太想往外拿',
      不安: '有点悬着，想知道对方还在不在',
      开心: '心里轻，愿意多说两句',
      困倦: '脑子慢，有点撑不住',
      害羞: '有点想躲，不想被盯着看',
      孤独: '有点空，想有人陪，但不一定说得出口',
      失落: '提不起劲，不想主动找谁',
      烦躁: '有点躁，听什么都嫌吵',
      安心: '踏实，不用找话说'
    };
    const state = stateLines[snap.label] || '';
    lines.push(`【此刻情绪】${intensity}${snap.label}${cause}。${state ? `${state}。` : ''}不用说出来，也不用演——它只是你现在的样子。`);
  }
  if (snap.modeGuides.length) {
    const names = snap.modeGuides.map((m) => MODE_LABELS[m.key] || m.key).join('，');
    lines.push(`这会儿${names}。${snap.modeGuides.map((m) => m.guide).join(' ')}`);
  }
  return lines.join('\n') + '\n\n';
}

// ── 持久化 ────────────────────────────────────────────────────────────────

/**
 * @param {object} [opts.backend] 可选存储后端（2026-11-23 旧账迁 SQLite 用）。
 *   形状：{ loadAll(): {key:record}, load(key): record|null, save(key, record): void }。
 *   传入时 load/save 全走它，不再碰 emotion.json 文件；不传保持原文件行为（单测/离线兼容）。
 *   为什么整份 loadAll：cache 是「所有会话」的内存镜像，applyMessage/mergeInto 都可能
 *   同时读多条，逐条惰性读会让 merge 漏账；一次性读全、写时按脏 key 单点写回最稳。
 */

// ── 转出口：拆分前从本文件导出的名字，一个不少 ──
export { EMOTION_KEYS, EMOTION_LABELS, EMOTION_DEFAULTS, CHATBOOST_SOFT_CAP, CHATBOOST_TAPER_FROM, softGain, resolveEmotionConfig, createEmotionRecord, defaultOutreach, outreachBackoffMs, buildOutreachNote, CIRCADIAN_FATIGUE, circadianFatigueTarget, applyCircadianFatigue } from './emotion-core.js';
export { decayEmotionRecord, applyFatigueLoad, addMessageFatigueLoad, effectiveFatigueOf, chatFatigueFloor, applyChatBoost, detectEmotionEvents, applyEmotionEvent, primaryEmotion, expressionModes, wakeReluctance, emotionSnapshot } from './emotion-fatigue.js';
export { createEmotionStore } from './emotion-store.js';
