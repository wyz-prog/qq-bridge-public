// 好感度 · 多轴账本（2026-11-26）
//
// 为什么做多轴：现有好感度只有一根轴——「被夸 +2、被骂 −14」。这根轴量的是
// **好感（affection）**，但一个人对关系的影响远不止这一根：他说话算不算数（信任）、
// 他尊不尊重她（尊重）、他聊得有没有意思（兴奋）、他上不上心（投入）。
// 只看一根轴的必然结果：吵吵闹闹的人（骂得多）被压成敌人，真正天天陪她的人反而没份。
//
// ── 社区机制出处（详见 docs/好感度判定-社区调研与优化方案.md）──────────────
//   waifustack《Building an Affection System for AI Characters》
//     · 五轴各 1~10：Trust 信任 / Affection 好感 / Respect 尊重 / Excitement 兴奋 / Devotion 投入
//     · **Affinity（综合亲近度）= 平均(Trust, Affection)**
//     · 阶段闸与里程碑：Affection 4「解冻」/ 5「舒适区」/ Affinity≥7「秘密」
//     · 行为闸：分数要能改变角色行为（阶段化提示词），不是只显示一个数字
//     · 模型自评（update_evaluation）：让 AI 自己更新分数，变化要小、要有理由
//   拨测网《AI陪伴聊天好感度系统》
//     · **base + dynamics 双线**；关键记忆正 +7% / 负 −15% 的**非对称衰减**
//   virtualship《How Affection Systems Work and Fail》
//     · 单次变动封顶、每次变动附理由、长期 OU 回中
//   misskey-bot affinity.go
//     · **高低位阻力机制**（越接近上限越难涨、越接近下限越难跌）+ 近重复去重
//   艾宾浩斯遗忘曲线
//     · 遗忘**先快后慢**、非线性（动态项的衰减用指数而不是线性）
//
// ── 硬规矩（别改坏）──────────────────────────────────────────────────
//   1. 单次变动封顶 ±1；每日每轴正/负各最多 1 分 —— 关系是慢慢变的，不是弹幕。
//   2. 变动必附理由（reason + 原话摘要），账本可核。
//   3. 负向更难发生：负向必须命中强信号（真骂/真失约）；失约覆盖守信。
//   4. 近重复去重：同一人 30 分钟内说近似同一句（归一化后相似度≥0.85）不重复计分。
//   5. 阻力机制：轴值已在高位（≥9）时，正向信号要连着来两次才生效；低位（≤2）同理。
//   6. 双线：base 是长期基线（缓慢移动），dyn 是近期动态（快涨快落）。
//      每天按**非对称**比例把 dyn 并进 base（正 7% / 负 15%），dyn 余量按艾宾浩斯式衰减。
//   7. OU 回中：长时间没互动，轴值缓慢回到 5（恨意与热络都会淡）。
//   8. 本模块**不改变现有行为**：Affection 轴与原单轴账本并行存在；
//      阶段闸先只读展示 + 提示词注入（只放宽不收紧），接不接决策是下一步（有评测门禁）。
//
// 存储：state/affinity-axes.json（每人一组轴值）+ state/affinity-axes-history.jsonl（变动流水，500 行上限）。

import fs from 'node:fs';
import path from 'node:path';

export const AXIS_KEYS = Object.freeze(['trust', 'affection', 'respect', 'excitement', 'devotion']);

export const AXIS_META = Object.freeze({
  trust: { name: '信任', hint: '这人让我觉得安全：说话算不算数、认不认错' },
  affection: { name: '好感', hint: '多喜欢这个人（现有「被夸被骂」就是这一轴）' },
  respect: { name: '尊重', hint: '多敬重这个人：认不认真听、越不越界' },
  excitement: { name: '兴奋', hint: '多有意思：有没有梗、聊得下去吗' },
  devotion: { name: '投入', hint: '多上心：主动找我、深夜长聊、惦记我' }
});

export const AXES_DEFAULTS = Object.freeze({
  base: 5,
  min: 1,
  max: 10,
  perEventCap: 1,
  dailyGainCap: 1,
  dailyDropCap: 1,
  dupWindowMs: 30 * 60 * 1000,
  dupSimilarity: 0.85,
  revertHalfLifeDays: 21,
  idleDecayDays: 2,          // Mio v0.14：2 天不聊，分数自己往下掉
  idleDecayHalfLifeDays: 2,  // 过了 2 天后，每再 2 天淡掉一半与中位的差距
  dynHalfLifeDays: 7,        // 艾宾浩斯式：动态项先快后慢
  mergeGainRate: 0.07,       // 拨测网：正 +7% 并入基线
  mergeDropRate: 0.15,       // 负 −15%（非对称，负向更快固化）
  resistanceHigh: 7,         // 高位阻力：≥7 时正向要连来两次（1~10 制，7 以上算「高位区」）
  resistanceLow: 4,            // 低位阻力：≤4 时负向要连来两次
  enabled: true
});

// ── 信号词表（保守：宁可少记，不可乱记）──────────────────────────────────
const TRUST_UP = ['说好了', '我改好了', '已经改好', '已经补了', '我保证', '不骗你', '说到做到', '对不起', '抱歉', '我的错', '我错了'];
const TRUST_DOWN = ['我忘了', '忘了说', '又忘了', '我食言', '又没做到', '我爽约', '说话不算数'];
const RESPECT_UP = ['听你的', '你说得对', '受教', '打扰了', '谢谢', '辛苦了', '认真想了想'];
const EXCITEMENT_UP = ['哈哈', '笑死', '233', '有意思', '好家伙', '离谱', '芜湖', '梗', '笑不活', '太逗', '好玩', '经典', '绝了'];
const DEVOTION_UP = ['吃了吗', '睡了吗', '早点睡', '注意身体', '多喝水', '天冷', '别熬夜', '等你', '我在这儿', '找你', '给你留', '想着你'];
const SPAM = ['沙发', '前排', '顶', '好顶', '打卡', '+1', '666', '233333'];

/** 去标点 + 小写，用于近重复比较。 */
export function normalizeForDup(text) {
  return String(text || '').replace(/[\s，。！？!?,.、~～…"'“”‘’()（）【】\[\]<>《》]+/g, '').toLowerCase();
}

/** Levenshtein 距离（近重复去重用；misskey-bot 思路）。 */
export function levenshtein(a, b) {
  const s = String(a || ''), t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= t.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[t.length];
}

export function similarity(a, b) {
  const x = normalizeForDup(a), y = normalizeForDup(b);
  const max = Math.max(x.length, y.length);
  if (!max) return 1;
  return 1 - levenshtein(x, y) / max;
}

/**
 * 从一条入站消息里抽多轴信号。
 * @param {string} text 正文
 * @param {{isPrivate?:boolean, isOwner?:boolean, hour?:number, wordVerdict?:object}} ctx
 * @returns {Array<{axis:string, delta:number, reason:string}>}
 */
export function extractAxisSignals(text, ctx = {}) {
  const s = String(text || '').toLowerCase();
  if (!s) return [];
  const out = [];
  const hit = (list) => list.find((w) => s.includes(w));
  const push = (axis, delta, reason) => out.push({ axis, delta, reason });

  // ① 好感轴：复用词表判定（夸/骂）——与现有单轴账本同源，不另造口径。
  const v = ctx.wordVerdict || null;
  if (v && v.attack) {
    push('affection', -1, `被骂（${(v.types || []).join('/') || '攻击'}）`);
    push('respect', -1, '骂人不算尊重');
  } else if (v && v.kind) {
    push('affection', 1, `被夸（${(v.kindKinds || []).join('/') || '夸'}）`);
    push('respect', 1, '夸她、认错、说软话，算尊重');
  }

  // ② 信任轴：失约优先（同一句既像守信又像失约时，负向强信号覆盖正向）。
  const tDown = hit(TRUST_DOWN);
  const tUp = hit(TRUST_UP);
  if (tDown) {
    push('trust', -1, `失约信号：「${tDown}」`);
  } else if (tUp) {
    push('trust', 1, `守信信号：「${tUp}」`);
    push('respect', 1, `认错/守诺：「${tUp}」`);
  }

  // ③ 尊重轴：把话头让给她（听你的/你说得对/谢谢/辛苦了）。
  // 2026-12-01 补：RESPECT_UP 词表从 11-26 写下就**没接过线**——respect 只能靠
  // 「被夸/认错」联动涨，而群里根本没人直球夸，实测 249 人里 respect 只有 3 次上涨、
  // 全是负的。词表写了不用，等于这条轴天生不涨。
  const rUp = hit(RESPECT_UP);
  if (rUp) push('respect', 1, `把话头让给她：「${rUp}」`);

  // ④ 兴奋轴：有趣的互动才加分；灌水不加分（misskey-bot 阻力思路）。
  const eUp = hit(EXCITEMENT_UP);
  if (eUp && !hit(SPAM)) push('excitement', 1, `有意思的互动：「${eUp}」`);

  // ⑤ 投入轴：主动关心 / 私聊 / 深夜长聊 → 升（这是「不靠夸骂」的第二个来源）。
  const dUp = hit(DEVOTION_UP);
  if (dUp) push('devotion', 1, `主动关心：「${dUp}」`);
  if (ctx.isPrivate) push('devotion', 1, '私聊（愿意单独说话）');
  const hour = Number.isFinite(Number(ctx.hour)) ? Number(ctx.hour) : null;
  if (hour != null && (hour >= 23 || hour < 5)) push('devotion', 1, `深夜还在聊（${hour} 点）`);

  return out;
}

const todayKey = (ts = Date.now()) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * 多轴账本存储（双线 base + dynamics）。
 */
export function createAxesStore(filePath, historyPath = '', { log = () => {}, config = {} } = {}) {
  // 配置既支持平铺（测试里传 {base:3}），也支持 config.socialV2.affinityAxes（生产走这条）。
  // 平铺时**只取已知键**——生产传进来的是整个 app config，整包展开会撞 key。
  const nested = (config?.socialV2 && config.socialV2.affinityAxes) || {};
  const flat = {};
  for (const k of Object.keys(AXES_DEFAULTS)) {
    if (config && Object.prototype.hasOwnProperty.call(config, k)) flat[k] = config[k];
  }
  const cfg = { ...AXES_DEFAULTS, ...flat, ...(nested || {}) };
  let cache = null;
  let loaded = false;

  function load() {
    if (loaded) return cache;
    loaded = true;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.people) {
          cache = { version: 2, people: parsed.people };
          return cache;
        }
      }
    } catch (error) {
      log(`[多轴] 账本读取失败，按新账本处理：${error?.message ?? error}`);
    }
    cache = { version: 2, people: {} };
    return cache;
  }

  function save() {
    if (!cache) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      log(`[多轴] 账本写入失败：${error?.message ?? error}`);
    }
  }

  function emit(row) {
    if (!historyPath) return;
    try {
      fs.appendFileSync(historyPath, JSON.stringify(row) + '\n');
      const lines = fs.readFileSync(historyPath, 'utf8').split('\n').filter(Boolean);
      if (lines.length > 500) fs.writeFileSync(historyPath, lines.slice(-500).join('\n') + '\n');
    } catch { }
  }

  function emptyAxis() { return { base: cfg.base, dyn: 0 }; }

  /** 熟悉度统计（互动条数与互动天数）——关系阶梯的「亲密度代理」用。 */
  function touchFamiliarity(rec, now) {
    rec.msgs = (rec.msgs || 0) + 1;
    rec.lastActive = now;   // 真实互动时钟：Mio 两日衰减按它算
    const d = todayKey(now);
    rec.dayKeys = Array.isArray(rec.dayKeys) ? rec.dayKeys : [];
    if (!rec.dayKeys.includes(d)) rec.dayKeys.push(d);
    if (rec.dayKeys.length > 60) rec.dayKeys = rec.dayKeys.slice(-60);
    const days = rec.dayKeys.length;
    // 代理分：互动天数是主，条数是辅；上限 100
    const score = Math.max(0, Math.min(100, Math.round(days * 12 + Math.log2(1 + rec.msgs) * 6)));
    return { msgs: rec.msgs, days, score };
  }

  function person(key, sender, now) {
    const store = load();
    const id = `${String(key || '?')}::${String(sender || '未知')}`;
    let rec = store.people[id];
    if (!rec) {
      rec = {
        axes: Object.fromEntries(AXIS_KEYS.map((a) => [a, emptyAxis()])),
        dayGain: { date: todayKey(now), gain: {} },
        resist: {},
        lastTouch: now,
        lastEvent: 0,
        events: 0,
        recent: []
      };
      store.people[id] = rec;
    }
    rec.axes = rec.axes || {};
    for (const a of AXIS_KEYS) {
      const ax = rec.axes[a];
      // 兼容 v1（单值轴）：老值当 base，动态从 0 起。
      if (!ax || typeof ax !== 'object') rec.axes[a] = { base: Number.isFinite(Number(ax)) ? Number(ax) : cfg.base, dyn: 0 };
      if (!Number.isFinite(Number(rec.axes[a].base))) rec.axes[a].base = cfg.base;
      if (!Number.isFinite(Number(rec.axes[a].dyn))) rec.axes[a].dyn = 0;
    }
    if (!Array.isArray(rec.recent)) rec.recent = [];
    if (!rec.resist || typeof rec.resist !== 'object') rec.resist = {};
    rec.k = String(key || '');
    rec.s = String(sender || '未知');
    return rec;
  }

  /** 有效值 = clamp(base + dyn)。 */
  function effective(rec, axis) {
    const ax = rec.axes[axis];
    return clamp(Math.round((Number(ax.base) + Number(ax.dyn)) * 10) / 10, cfg.min, cfg.max);
  }

  /**
   * 跨天结算（拨测网双线 + 艾宾浩斯 + Mio 两日衰减）：
   *   · 把 dyn 按**非对称**比例并进 base（正 7% / 负 15%）
   *   · dyn 余量按指数衰减（先快后慢）
   *   · 2 天不聊开始往中性掉（Mio：关系不让养着，隔两天自己会淡）
   *   · 再叠 OU 回中（virtualship：长期不互动缓慢回中）
   */
  function settle(rec, now) {
    // 两个时钟，别混：
    //   sinceSettle = 距上次结算（用来算 dyn 并入 base 与 dyn 衰减）
    //   idleDaysRaw = 距**最后一次真实互动**（用来算 Mio 两日衰减与 OU 回中）
    // 早先用同一个时钟，导致「每天读一次账」把空闲计时冲掉 → 衰减永远只结算一次。
    const sinceSettle = Math.max(0, (now - Number(rec.lastTouch || now)) / 86400_000);
    const lastActive = Number(rec.lastActive || rec.lastTouch || now);
    const idleDaysRaw = Math.max(0, (now - lastActive) / 86400_000);
    const days = idleDaysRaw;
    if (sinceSettle < 0.02 && idleDaysRaw < 0.02) return { days, idleDays: days, decayed: false };
    for (const a of AXIS_KEYS) {
      const ax = rec.axes[a];
      const dyn = Number(ax.dyn) || 0;
      if (Math.abs(dyn) < 0.001) { ax.dyn = 0; continue; }
      const rate = dyn > 0 ? cfg.mergeGainRate : cfg.mergeDropRate;
      const merge = dyn * rate;
      ax.base = clamp(Number(ax.base) + merge, cfg.min, cfg.max);
      let rest = dyn - merge;
      rest *= Math.pow(0.5, sinceSettle / cfg.dynHalfLifeDays);   // 艾宾浩斯式：先快后慢
      ax.dyn = Math.round(rest * 100) / 100;
    }
    // 回中：两个来源叠加（Mio 两日衰减 + virtualship OU 回中）
    //   ① Mio：2 天不聊就开始往中性掉，之后每再 2 天淡掉一半差距
    //   ② OU ：长期不互动按 21 天半衰期缓慢回中
    const idleDays = Math.max(0, days - cfg.idleDecayDays);
    const fIdle = idleDays > 0 ? Math.pow(0.5, idleDays / Math.max(0.5, cfg.idleDecayHalfLifeDays)) : 1;
    const fOu = Math.pow(0.5, days / Math.max(1, cfg.revertHalfLifeDays));
    const keep = fIdle * fOu;                 // 保留比例：1 = 完全不淡
    let decayed = false;
    if (keep < 1) {
      for (const a of AXIS_KEYS) {
        const ax = rec.axes[a];
        const before = Number(ax.base);
        const after = Math.round((cfg.base + (before - cfg.base) * keep) * 100) / 100;
        if (after === before) continue;
        ax.base = after;
        decayed = true;
        // 2026-12-01 减噪：每 30 分钟一条消息就结算一次，OU 项会掉 0.01 级的碎屑，
        // 两天写出 43 条「0 天没聊，关系自然淡一点」，把真正的变动全淹了。
        // 只记 ≥0.05 的可见变动（base 照样已经改了，只是不写流水）。
        const dd = Math.round((after - before) * 100) / 100;
        if (Math.abs(dd) < 0.05) continue;
        emit({
          at: now, key: String(rec.k || ''), sender: String(rec.s || ''), axis: a,
          delta: dd, from: before, to: after,
          base: after, dyn: Number(ax.dyn) || 0,
          reason: `${Math.floor(days)} 天没聊，关系自然淡一点（Mio 两日衰减）`,
          snippet: '—'
        });
      }
    }
    rec.lastTouch = now;
    rec.idleDays = Math.floor(days);
    return { days, idleDays, decayed };
  }

  /**
   * 记一条消息带来的轴变动。返回实际发生的变动列表。
   */
  function recordMessage(key, sender, text, ctx = {}, now = Date.now()) {
    const rec = person(key, sender, now);
    settle(rec, now);
    touchFamiliarity(rec, now);
    const signals = extractAxisSignals(text, ctx);
    if (!signals.length) { save(); return []; }

    // 近重复去重：同一人 30 分钟内说近似同一句，不重复计分（Levenshtein 相似度）。
    const dup = rec.recent.find((r) => now - Number(r.at) < cfg.dupWindowMs
      && similarity(r.text, text) >= cfg.dupSimilarity);
    if (dup) { dup.hit = (dup.hit || 0) + 1; save(); return []; }

    if (!rec.dayGain || rec.dayGain.date !== todayKey(now)) {
      rec.dayGain = { date: todayKey(now), gain: {} };
      rec.resist = {};   // 阻力计数按天重置：高位要「连来两次」是同一天的事，不该跨天攒着
    }
    const applied = [];
    for (const sig of signals) {
      const axis = sig.axis;
      if (!AXIS_KEYS.includes(axis)) continue;
      const cur = effective(rec, axis);
      const dayKey = axis + (sig.delta > 0 ? '+' : '-');
      const used = Number(rec.dayGain.gain[dayKey] || 0);
      const cap = sig.delta > 0 ? cfg.dailyGainCap : cfg.dailyDropCap;
      if (used >= cap) continue;                      // 每日封顶：关系是慢慢变的

      // 阻力机制（misskey-bot）：高位时正向要连来两次，低位时负向要连来两次。
      let delta = Math.max(-cfg.perEventCap, Math.min(cfg.perEventCap, sig.delta));
      const rKey = axis + (sig.delta > 0 ? '+' : '-');
      const atEdge = (sig.delta > 0 && cur >= cfg.resistanceHigh) || (sig.delta < 0 && cur <= cfg.resistanceLow);
      if (atEdge) {
        rec.resist[rKey] = (Number(rec.resist[rKey] || 0) + 1);
        if (rec.resist[rKey] < 2) {
          log(`[多轴] 阻力挡住一次${sig.delta > 0 ? '高位正向' : '低位负向'}：${axis} 现在 ${cur}，要连来两次才生效`);
          continue;                                   // 第一次只攒着，不动分
        }
        rec.resist[rKey] = 0;
      } else {
        rec.resist[rKey] = 0;
      }

      const ax = rec.axes[axis];
      ax.dyn = Math.round((Number(ax.dyn) + delta) * 100) / 100;
      const next = effective(rec, axis);
      if (next === cur) { ax.dyn = Math.round((Number(ax.dyn) - delta) * 100) / 100; continue; }
      rec.dayGain.gain[dayKey] = used + 1;
      rec.lastTouch = now;
      rec.lastEvent = now;
      rec.events = (rec.events || 0) + 1;
      const row = {
        at: now, key: String(key || ''), sender: String(sender || ''), axis, delta: next - cur,
        from: cur, to: next, base: Math.round(Number(ax.base) * 100) / 100, dyn: ax.dyn,
        reason: sig.reason, snippet: String(text || '').replace(/\s+/g, ' ').slice(0, 100)
      };
      applied.push(row);
      emit(row);
    }
    // 去重表按**消息**记一条（不是每个轴一条），否则一条夸同时动两轴会被记成两条。
    if (applied.length) rec.recent.push({ at: now, text: String(text || '').slice(0, 60) });
    if (rec.recent.length > 30) rec.recent = rec.recent.slice(-30);
    save();
    return applied;
  }

  /** 读某人的五轴（有效值 + 双线）+ 综合亲近度 + 阶段。 */
  function read(key, sender, now = Date.now()) {
    const store = load();
    const rec = store.people[`${String(key || '?')}::${String(sender || '未知')}`];
    if (!rec) return null;
    const axes = {};
    const lines = {};
    for (const a of AXIS_KEYS) {
      axes[a] = effective(rec, a);
      lines[a] = { base: Math.round(Number(rec.axes[a].base) * 100) / 100, dyn: Math.round(Number(rec.axes[a].dyn) * 100) / 100 };
    }
    const affinity = Math.round(((axes.trust + axes.affection) / 2) * 10) / 10;
    const days = Array.isArray(rec.dayKeys) ? rec.dayKeys.length : 0;
    const familiarity = { msgs: rec.msgs || 0, days, score: Math.max(0, Math.min(100, Math.round(days * 12 + Math.log2(1 + (rec.msgs || 0)) * 6))) };
    return {
      axes, lines, affinity, familiarity,
      stage: stageOf(axes),
      events: rec.events || 0,
      lastEvent: rec.lastEvent || 0,
      idleDays: Math.floor(Math.max(0, (now - Number(rec.lastActive || rec.lastTouch || now)) / 86400_000))
    };
  }

  /** 全部人的五轴快照（控制台用）。 */
  function snapshot(now = Date.now()) {
    const store = load();
    return Object.entries(store.people || {}).map(([id, rec]) => {
      const sep = id.indexOf('::');
      const axes = {};
      const lines = {};
      for (const a of AXIS_KEYS) {
        axes[a] = effective(rec, a);
        lines[a] = { base: Math.round(Number(rec.axes[a]?.base ?? cfg.base) * 100) / 100, dyn: Math.round(Number(rec.axes[a]?.dyn ?? 0) * 100) / 100 };
      }
      const affinity = Math.round(((axes.trust + axes.affection) / 2) * 10) / 10;
      const fDays = Array.isArray(rec.dayKeys) ? rec.dayKeys.length : 0;
      const familiarity = { msgs: rec.msgs || 0, days: fDays, score: Math.max(0, Math.min(100, Math.round(fDays * 12 + Math.log2(1 + (rec.msgs || 0)) * 6))) };
      return {
        id,
        key: sep < 0 ? '' : id.slice(0, sep),
        sender: sep < 0 ? id : id.slice(sep + 2),
        axes, lines, affinity, familiarity,
        stage: stageOf(axes),
        events: rec.events || 0,
        lastEvent: rec.lastEvent || 0,
        idleDays: Math.floor(Math.max(0, (now - Number(rec.lastActive || rec.lastTouch || now)) / 86400_000))
      };
    }).sort((a, b) => b.affinity - a.affinity || (b.events || 0) - (a.events || 0));
  }

  /**
   * 只结算不记账：把「2 天不聊自然淡」这笔补上（评估阶梯/查关系时可以先碰一下）。
   * 不改分数结构，只推进结算时钟。
   */
  function touch(key, sender, now = Date.now()) {
    const rec = person(key, sender, now);
    const r = settle(rec, now);
    save();
    return r;
  }

  return { recordMessage, read, snapshot, save, touch, config: cfg, effectiveOf: effective };
}

// ── 阶段闸与行为（waifustack 里程碑 + 行为闸）─────────────────────────────
export const STAGES = Object.freeze({
  stranger: { name: '陌生', behavior: '客气、简短，不主动找话说' },
  thaw: { name: '解冻', behavior: '开始主动回应，不再句句客套' },
  comfort: { name: '舒适区', behavior: '放松、话多，可以开点玩笑' },
  secret: { name: '秘密', behavior: '愿意讲心里话，说些不便说的' }
});

export function stageOf(axes) {
  const affection = Number(axes?.affection || 0);
  const trust = Number(axes?.trust || 0);
  const affinity = (affection + trust) / 2;
  if (affinity >= 7) return { key: 'secret', name: '秘密', note: '深度信任（Affinity≥7）——她开始跟你讲心里话' };
  if (affection >= 5) return { key: 'comfort', name: '舒适区', note: 'Affection≥5——放松、话多、不端着' };
  if (affection >= 4) return { key: 'thaw', name: '解冻', note: 'Affection≥4——开始主动回应、不再客套' };
  return { key: 'stranger', name: '陌生', note: '还在客套阶段' };
}

/** 阶段 → 给模型看的一行行为提示（只放宽不收紧：负面阶段不给负面指令）。 */
export function stageInstruction(stageKey) {
  if (stageKey === 'secret') return '【关系阶段·秘密】他已经被你放进心里了：可以说不便说的话、可以提你俩之间的旧事。';
  if (stageKey === 'comfort') return '【关系阶段·舒适区】你跟他已经熟了：说话放松点，可以开玩笑、可以主动接话。';
  if (stageKey === 'thaw') return '【关系阶段·解冻】你对他不再客套了：正常接话、偶尔反问。';
  return '';
}
