// src/memory-affect.js —— C9：记忆带情绪标签 + 召回按当前情绪做有界偏置（2026-12-11）
//
// ## 借鉴了社区哪几样东西
//   1. Bower（1981）情绪一致性记忆（mood-congruent memory）：情绪是记忆网络里的节点，
//      当前情绪会激活同调的记忆。→ 所以要在**写入时**存下当时的情绪指纹，而不是召回时瞎猜。
//   2. Emotional RAG（arXiv:2410.23041 §II-B3）：`score_emotional = 1 - cos(情绪向量)`，
//      最终分 = 语义分与情绪分的**加法融合**（combination-add）。→ 我们照抄"两个分相加"这一层。
//   3. Generative Agents（arXiv:2304.03442 §4.1）：检索分 = α·recency + α·importance + α·relevance，
//      各项先归一化到 0..1 再加权。→ 我们照抄"各项先归一化、再加权"这一层，保证偏置不会压过主排序。
//   4. Sci Rep s41598-020-77715-6 Eq.(6)：`p = max(0, 1 - γ|记忆情绪 - 当前情绪|)`，
//      线性衰减、地板为 0。→ 我们照抄"线性落到底、有界"这一层，避免某条记忆被无限放大。
//
// ## 为什么不用 embedding / 向量库
// 情绪本来就是 12 维固定向量（emotion-lib.js 的 EMOTION_KEYS），直接算重合度即可，
// 引入向量库只会把一次纯函数计算变成一次 IO。绵羊该吃草，别喂它吃 GPU。
//
// ## 与原排序的关系（重要）
// 本模块**不新增排序维度**，只在既有的"时间/新鲜度"排序上叠一个 ≤ weight 的偏置：
//   score = 基础分(0..1) + weight·(2·情绪重合度 - 1)，weight 上限 0.15，重合度 0.5 时偏置为 0。
// 于是：情绪完全同调的记忆最多上浮 0.15，完全反向的最多下沉 0.15，
// 且只有"基础分本来就接近、正在卡在截断线上"的那几条才会换位——刚聊过的事不会被旧账挤掉。
//
// ## 老数据 / 关闭开关
// 没有 affect 字段的旧记忆一律按"重合度 0.5"处理 → 偏置恒为 0，行为与改动前完全一致，无需迁移。
// mode=shadow 时照样算、只写日志不改排序；weight=0 或 enabled=false 时整段短路。
//
// ## 接线位置（谁调我）
//   写入：memory-domain.js 的 appendMemoryV2 调 deps.affectOf(st) 拿标签 → 话题/印象各存一份。
//         affectOf 在 bridge.js 里实现：靠 getSocialV2State() 挂在内存态上的 st.key 找到
//         "这个窗口此刻的情绪记录"（st.key 不落盘，saveSocialV2State 是逐字段白名单）。
//   召回：bridge.js 的 formatMemoryV2(st, fcfg, affectRec) 里两行调用（话题 8 选、印象 20 选 10）。

import { EMOTION_KEYS, resolveEmotionConfig } from '../emotion/emotion-lib.js';

/** 小于这个数的情绪偏差当噪声丢掉（昼夜节律、基线微漂都会造出 0.01 级的数）。 */
const DEADBAND = 0.03;
/** 偏置权重硬上限：老大拍板的 0.15，配置文件写再大也夹回来。 */
const MAX_WEIGHT = 0.15;

export const AFFECT_DEFAULTS = Object.freeze({
  enabled: true,
  // shadow：只记账不改排序（先跑几天看日志）；active：真的按偏置换位。
  mode: 'shadow',
  weight: MAX_WEIGHT,
  // 日程/约定类话题不参与偏置：那种事不该因为"现在心情好"就被推到看不见。
  agendaExempt: true,
  logDedupeMs: 10 * 60 * 1000
});

const AGENDA_RE = /(明天|明早|明晚|后天|今晚|八点|约定|约好|答应|记得|别忘|必须|分工|说好|待会|回头)/;

export function resolveAffectBiasConfig(cfg) {
  const raw = cfg?.socialV2?.memory?.affectBias ?? {};
  const out = { ...AFFECT_DEFAULTS };
  if (raw.enabled === false) out.enabled = false;
  if (raw.mode === 'active' || raw.mode === 'shadow') out.mode = raw.mode;
  const w = Number(raw.weight);
  if (Number.isFinite(w) && w >= 0) out.weight = Math.min(MAX_WEIGHT, w);
  if (raw.agendaExempt === false) out.agendaExempt = false;
  const dm = Number(raw.logDedupeMs);
  if (Number.isFinite(dm) && dm >= 0) out.logDedupeMs = dm;
  return out;
}

/**
 * 情绪指纹：把 0..100 的绝对值换成"相对基线的偏差"，再压到 -1..1。
 * 必须减基线——joy 基线就是 45，不减的话每条记忆都"很开心"，重合度全是假的高。
 */
export function affectFingerprint(emotions, baseline) {
  const v = [];
  for (const k of EMOTION_KEYS) {
    const raw = (Number(emotions?.[k]) - Number(baseline?.[k] ?? 0)) / 100;
    v.push(Math.abs(raw) < DEADBAND ? 0 : Math.round(raw * 100) / 100);
  }
  return v;
}

/** 写入时存下的一份情绪快照。完全在基线上（没有任何情绪）时返回 null，不写垃圾字段。 */
export function affectTag(rec, ecfg, now = Date.now()) {
  if (!rec || !rec.emotions) return null;
  const conf = ecfg || resolveEmotionConfig({});
  const v = affectFingerprint(rec.emotions, conf.baseline);
  let mag = 0;
  let top = 0;
  for (let i = 0; i < v.length; i += 1) {
    mag += Math.abs(v[i]);
    if (Math.abs(v[i]) > Math.abs(v[top])) top = i;
  }
  if (mag <= 0) return null;
  return { v, k: EMOTION_KEYS[top], i: Math.min(100, Math.round((mag / 2) * 100)), at: now };
}

/**
 * 情绪重合度（等价于"1 - 归一化 L1 距离"，也就是 Dice 系数的变体）：
 * 两条指纹完全一致 → 1；恰好反向 → 0；任一边没有情绪 → 0.5（中立，不偏置）。
 */
export function affectSimilarity(a, b) {
  const va = Array.isArray(a?.v) ? a.v : (Array.isArray(a) ? a : null);
  const vb = Array.isArray(b?.v) ? b.v : (Array.isArray(b) ? b : null);
  if (!va || !vb || va.length !== vb.length) return 0.5;
  let diff = 0;
  let total = 0;
  for (let i = 0; i < va.length; i += 1) {
    const x = Number(va[i]) || 0;
    const y = Number(vb[i]) || 0;
    diff += Math.abs(x - y);
    total += Math.abs(x) + Math.abs(y);
  }
  if (total < DEADBAND) return 0.5;
  return Math.max(0, Math.min(1, 1 - diff / total));
}

/** 有限偏置：重合度 0.5 → 0，1 → +weight，0 → -weight。 */
export function affectBias(similarity, weight) {
  return Math.max(-weight, Math.min(weight, weight * (2 * similarity - 1)));
}

/**
 * 在一组"本来按时间排好序"的候选里，按 基础分+情绪偏置 取前 cap 个。
 * @param {Array} list 已按时间升序（越靠后越新）的候选
 * @param {(item:any)=>any} getTag 取该条目的 affect（可能为 undefined）
 * @param {any} snapshot 当前情绪指纹 {v:[]}；为空则整段跳过
 * @param {{mode:string,weight:number}} conf
 * @param {(item:any)=>boolean} [isExempt] 豁免判定（日程类不参与偏置）
 * @returns {Array} 选中的条目，仍按原时间顺序返回
 */
export function selectByAffect(list, getTag, snapshot, conf, cap, isExempt) {
  const n = Array.isArray(list) ? list.length : 0;
  if (!n) return [];
  const keep = Math.max(1, cap);
  if (n <= keep || !snapshot || !(conf?.weight > 0)) return list.slice(-keep);
  const scored = list.map((item, i) => {
    const base = i / (n - 1);
    const exempt = typeof isExempt === 'function' && isExempt(item);
    const sim = exempt ? 0.5 : affectSimilarity(getTag(item), snapshot);
    return { item, i, base, sim, exempt, score: base + (exempt ? 0 : affectBias(sim, conf.weight)) };
  });
  const ranked = [...scored].sort((x, y) => (y.score - x.score) || (y.i - x.i));
  const win = new Set(ranked.slice(0, keep).map((r) => r.i));
  return scored.filter((r) => win.has(r.i)).map((r) => r.item);
}

export function createMemoryAffect({ cfg, log = () => {}, now = () => Date.now() } = {}) {
  const shadowSeen = new Map();

  function config() {
    return resolveAffectBiasConfig(cfg);
  }

  /** 写入用：当前情绪指纹（写入方拿不到情绪记录时返回 null）。 */
  function tag(rec) {
    const conf = config();
    const ecfg = resolveEmotionConfig(cfg);
    if (!conf.enabled || !ecfg.enabled) return null;
    return affectTag(rec, ecfg, now());
  }

  /** 召回用：当前情绪指纹。没有记录 / 关闭 / 全在基线上 → null（等价于不偏置）。 */
  function snapshot(rec) {
    const conf = config();
    const ecfg = resolveEmotionConfig(cfg);
    if (!conf.enabled || !ecfg.enabled || !rec?.emotions) return null;
    const v = affectFingerprint(rec.emotions, ecfg.baseline);
    return v.some((x) => x !== 0) ? { v } : null;
  }

  function logShadow(kind, labelOf, before, after, applied) {
    const out = before.filter((x) => !after.includes(x)).map((x) => labelOf(x));
    const into = after.filter((x) => !before.includes(x)).map((x) => labelOf(x));
    if (!out.length && !into.length) return;
    const sig = `${applied ? 'A' : 'S'}|${kind}|${into.join(',')}|${out.join(',')}`;
    const at = now();
    const last = shadowSeen.get(sig);
    if (last && at - last < config().logDedupeMs) return;
    shadowSeen.set(sig, at);
    if (shadowSeen.size > 200) shadowSeen.clear();
    const head = applied ? '情绪换位（已生效）' : '影子排位（未生效）';
    log(`[memory-affect] ${head} ${kind}：上浮 ${into.length ? into.join('、') : '无'}；下沉 ${out.length ? out.join('、') : '无'}`);
  }

  /** 统一入口：算完再决定是只记账（shadow）还是真的换位（active）。 */
  function apply(list, getTag, rec, cap, isExempt, kind, labelOf) {
    const conf = config();
    const base = Array.isArray(list) ? list.slice(-Math.max(1, cap)) : [];
    if (!conf.enabled || !(conf.weight > 0) || (list?.length || 0) <= Math.max(1, cap)) return base;
    const snap = snapshot(rec);
    if (!snap) return base;
    const picked = selectByAffect(list, getTag, snap, conf, cap, isExempt);
    if (conf.mode === 'active') {
      logShadow(kind, labelOf, base, picked, true);
      return picked;
    }
    logShadow(kind, labelOf, base, picked, false);
    return base;
  }

  function pickTopics(topics, keepIdx, rec, cap) {
    const conf = config();
    const list = (Array.isArray(keepIdx) ? keepIdx : []).map((i) => topics[i]).filter((t) => t && t.text);
    const isExempt = conf.agendaExempt ? (t) => AGENDA_RE.test(String(t.text || '')) : null;
    return apply(list, (t) => t.affect, rec, cap, isExempt, '话题', (t) => String(t.text || '').slice(0, 10));
  }

  function pickImpressions(entries, rec, cap) {
    const list = Array.isArray(entries) ? entries.filter((e) => e && e[0] && e[1]) : [];
    return apply(list, (e) => e[1].affect, rec, cap, null, '印象', (e) => String(e[0]));
  }

  return { config, tag, snapshot, pickTopics, pickImpressions };
}
