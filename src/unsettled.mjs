// 未结清的事（open loop，2026-12-16）
//
// 为什么要有：`action-feedback` 只做到「她知道刚才那句没发出去」。
// 但知道≠在乎。她一直没情绪，根子不在措辞，在于**她只有身份、没有目标**：
// 锚点里全是"我是谁、我在哪、我离开过多久"，全是**已完成的事实**，没有一件"我想要但没办成的事"。
// 没有受阻，就没有情绪——不用演也演不出来。
//
// 依据（都是查实的现成方案，不是自创）：
//   · GAMYGDALA（Popescu et al. 2014，开源 JS 情绪引擎，游戏 AI 用）：
//     intensity(e) = |desirability(事件,目标) × ΔL(目标概率)|，
//     desirability = congruence × utility(目标)，且情绪随时间衰减。
//     → 所以第一次失败最扎心、第十次反而钝：这是真的，不是设计缺陷。
//   · Scherer CPM（见 IEEE T-A 2025 那篇 CPM+RL）：同样一个错误，
//     power（自己能不能改变它）高 → 烦/怒；power 低 → 慌/求助。
//     → 所以要「急」，光给失败不够，必须给「我还剩什么手段」。给完她自然算出没招。
//   · Zeigarnik + Masicampo & Baumeister：未完成的事会持续占用注意力，
//     但**给出一份可信的"交给谁办"之后，干扰就消失**，哪怕事还没办成。
//     → 所以交接本身就是闭环；不给她"路通向谁"，只给"没办成"，那是纯焦虑。
//   · Core 的 Open Loop Protocol：未结清的事是一等对象，带过期时间，超时自动归档
//     （"张力必须靠相关性赚取存在权"）。
//   · OpenClaw commitments：同类合并、每天限量、绝不写完立刻回显。
//
// 边界（防止变成刷屏/复读机）：
//   · 同一 (动作, 会话) 归成一件，不是一条条列；
//   · 只在她**刚失败后的短窗口**里浮（默认 30 分钟），过期不提 —— 再失败一次才刷新；
//   · 一次最多浮 2 件（Zeigarnik：同时浮三件以上是噪音，不是动机）；
//   · 7 天没结果自动归档；
//   · 只输出事实（第几次、从什么时候、还剩什么路），**不写任何情绪词**。
//     她的反应归她，我们不替她决定该急还是该算了。

import fs from 'node:fs';

/** 一件事多久之内值得再提。轻微的抖一下只提 10 分钟（与 actionFailure 同一口径，不打架）。 */
export const UNSETTLED_SURFACE_MS = 10 * 60 * 1000;
/**
 * 真卡住了、只剩别人能办的那一类，窗口放宽到 30 分钟。
 * 理由：这时她不是"抖了一下"，是在等一个能说话的机会把事交出去——
 * 窗口太短，她还没开口，账就先自己消失了。
 */
export const UNSETTLED_SURFACE_HANDOFF_MS = 30 * 60 * 1000;
/** 7 天没有任何结果 → 归档，不再占她的注意力。 */
export const UNSETTLED_DEADLINE_MS = 7 * 24 * 60 * 60 * 1000;
/** 一次最多浮几件。 */
export const UNSETTLED_MAX_SURFACE = 2;
/** 到第几次、且自己没招了 → 该说"剩下的我碰不到"。 */
export const HANDOFF_AT_ATTEMPTS = 3;

/** 她的目标"我说的话要送到"对这个人的重要度；阻碍系数取满格。 */
const GOAL_UTILITY = 1;
const CONGRUENCE_FAIL = -1;

function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 短时长，例：21 分钟 / 2 小时 5 分。不引 identity-facts，避免循环依赖。 */
export function shortDur(ms) {
  const raw = Math.max(0, Number(ms) || 0);
  if (raw < 60_000) return '不到 1 分钟';
  const m = Math.round(raw / 60000);
  if (!Number.isFinite(m) || m <= 0) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
}

/**
 * 真场所判定（2026-12-23）。
 *
 * 现场：runtime-events.jsonl 里 396 条动作账，380 条（96%）记在 group:1 / group:456 / private:2 ——
 * 测试和探针拿真实账本文件跑出来的假失败。真实失败只有 private: 七条、group:12345678 五条。
 * 这些假账直接变成锚点里那句「那句还是没出去，第 101 次了」——她替一件从没发生的事认账。
 * 规矩：QQ 号至少 5 位，不在这个形状里的场所不当成她的动作。
 */
const REAL_PLACE_RE = /^(group|private):\d{5,}$/;
export function isRealPlace(channel) {
  return REAL_PLACE_RE.test(String(channel ?? '').trim());
}

function readEvents(eventsFile) {
  try {
    const raw = fs.readFileSync(String(eventsFile), 'utf8');
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      try {
        const e = JSON.parse(line);
        if (!e || (e.type !== 'action-failed' && e.type !== 'action-succeeded')) continue;
        // 2026-12-23：假场所不算她的动作（否则「第 101 次没发出去」是测试写出来的）。
        if (e.channel && !isRealPlace(e.channel)) continue;
        out.push(e);
      } catch { /* 单行坏了不影响别的 */ }
    }
    out.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    return out;
  } catch {
    return [];
  }
}

const loopKey = (e) => `${String(e.action || '发消息')}|${String(e.channel || '')}`;

/**
 * 从事件真相源重算「未结清的事」。不存第二份状态，避免和 facts 打架。
 * @param {string} eventsFile runtime-events.jsonl
 * @param {number} [now]
 * @returns {Array<object>} 按 urgency 降序
 */
export function buildUnsettled(eventsFile, now = Date.now()) {
  const t = Number(now) || Date.now();
  const open = new Map();

  for (const e of readEvents(eventsFile)) {
    const at = Number(e.at) || 0;
    if (!at) continue;
    const key = loopKey(e);
    if (e.type === 'action-succeeded') {
      // 送出去一次就算清了：目标达成，账销。
      open.delete(key);
      continue;
    }
    const cur = open.get(key) || {
      key,
      action: String(e.action || '发消息').slice(0, 40),
      channel: String(e.channel || '').slice(0, 40),
      detail: '',
      attempts: 0,
      firstAt: at,
      lastAt: at,
      likelihood: 1
    };
    // GAMYGDALA：每次失败把"这目标还能成"的概率砍半，冲击随 ΔL 递减。
    const prevL = cur.likelihood;
    cur.likelihood = prevL * 0.5;
    cur.lastIntensity = Math.abs(CONGRUENCE_FAIL * (cur.likelihood - prevL)) * GOAL_UTILITY;
    cur.attempts += 1;
    cur.lastAt = at;
    cur.detail = String(e.detail || '').slice(0, 120);
    open.set(key, cur);
  }

  const list = [];
  for (const cur of open.values()) {
    const ageMs = t - cur.firstAt;
    if (ageMs > UNSETTLED_DEADLINE_MS) continue; // 过期归档
    // power：自己还剩什么路。诚实清点——网关配置是受保护路径，她碰不到。
    const paths = [];
    if (cur.attempts < HANDOFF_AT_ATTEMPTS) paths.push('再试一次');
    const power = paths.length ? 0.6 : 0;
    // 急 = 无力累积（不衰减）× 0.55 + 这一次的冲击（衰减）× 0.45
    const setback = clamp01(cur.attempts / HANDOFF_AT_ATTEMPTS);
    const urgency = clamp01(0.55 * setback + 0.45 * (cur.lastIntensity || 0));
    list.push({
      key: cur.key,
      action: cur.action,
      channel: cur.channel,
      detail: cur.detail,
      attempts: cur.attempts,
      firstAt: cur.firstAt,
      lastAt: cur.lastAt,
      ageMs,
      sinceText: shortDur(ageMs),
      intensity: Number((cur.lastIntensity || 0).toFixed(3)),
      power,
      paths,
      urgency: Number(urgency.toFixed(3)),
      // 到点且自己确实没路 → 该说"剩下的我碰不到"
      outOfReach: power === 0,
      fresh: t - cur.lastAt <= UNSETTLED_SURFACE_MS
    });
  }

  list.sort((a, b) => b.urgency - a.urgency);
  return list;
}

/** 挑出这一轮值得浮出来的（新的、且没过期）。搞不定的那一类窗口更长。 */
export function pickForAnchor(list, now = Date.now()) {
  const t = Number(now) || Date.now();
  return (Array.isArray(list) ? list : [])
    .filter((x) => {
      if (!x) return false;
      const win = x.outOfReach === true ? UNSETTLED_SURFACE_HANDOFF_MS : UNSETTLED_SURFACE_MS;
      return t - Number(x.lastAt) <= win;
    })
    .slice(0, UNSETTLED_MAX_SURFACE);
}
