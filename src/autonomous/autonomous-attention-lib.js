// 注意力：一次只做一件事，但「值不值得放下」由她自己判（2026-12-09）
//
// 依据：Horvitz 的期望打断成本（ECI）——打断与否是「价值 vs 成本」的权衡；
// BusyBody——可打断性由「当前在做什么」推断。
//
// 关键设计（2026-12-09 按用户意见改）：
//   成本与价值**不由代码表决定**。写死一张 0.3/0.45/0.6 的表等于我们替她做决定，
//   那就又变成限制了。所以：
//     - 投入度由她自己写进 focus（她开始做一件事时自己说有多投入）；
//     - 一条消息值不值得，由她自己判（judgement）；
//     - 代码没拿到她的判断时，返回 'ask'——把事实递给她，不替她猜。
//   唯一硬规则：主人私聊一定回（用户拍板），只是慢。
//
// 铁律：
//   1. 不内置任何「某类消息分值」；缺省一律 ask。
//   2. 她的判断优先于任何缺省值。
//   3. defer 有上限、留痕；skip 只在群里允许，且可查。
//   4. 本模块不发消息、不改别人的状态。
import fs from 'node:fs';
import path from 'node:path';

export const ATTENTION_DEFAULTS = Object.freeze({
  enabled: true,
  ownerAlwaysAttend: true,   // 主人私聊一定回（只是慢）——用户拍板
  threshold: 0,              // 她给出价值/成本后，value - cost ≥ 这个数才放下手头的事
  maxDeferMs: 1800000,       // 最多记 30 分钟
  focusExpectedMs: 900000,   // 一件事默认"还要多久"（她自己没给时长时用）
  focusFile: 'state/autonomous/focus.json',
  priorsFile: 'state/autonomous/focus-priors.json',
  pendingFile: 'state/autonomous/attention-pending.jsonl'
});

// 本地 num 与 shared-utils 的 clampNumLoose 逐字相同（jscpd 报一处 7 行克隆），
// 2026-12-14 直接别名过来，调用点保持 num(...) 不变。
import { clampNumLoose as num } from '../shared-utils.js';

export function resolveAttentionConfig(cfg = {}) {
  const raw = cfg?.autonomous?.attention;
  if (raw === false) return { ...ATTENTION_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = ATTENTION_DEFAULTS;
  return {
    enabled: r.enabled !== false,
    ownerAlwaysAttend: r.ownerAlwaysAttend !== false,
    threshold: num(r.threshold, d.threshold, -1, 1),
    maxDeferMs: num(r.maxDeferMs, d.maxDeferMs, 60000, 6 * 3600000),
    focusExpectedMs: num(r.focusExpectedMs, d.focusExpectedMs, 60000, 6 * 3600000),
    focusFile: typeof r.focusFile === 'string' && r.focusFile.trim() ? r.focusFile.trim() : d.focusFile,
    priorsFile: typeof r.priorsFile === 'string' && r.priorsFile.trim() ? r.priorsFile.trim() : d.priorsFile,
    pendingFile: typeof r.pendingFile === 'string' && r.pendingFile.trim() ? r.pendingFile.trim() : d.pendingFile
  };
}

function abs(root, f) { return path.isAbsolute(f) ? f : path.join(root || '', f); }

// 她自己的历史自评（BusyBody：可打断性用本人报告建模）。只存统计，不存结论。
function priorsPath(root, cfg) {
  return abs(root, resolveAttentionConfig(cfg).priorsFile);
}

export function readPriors({ root = '', cfg = {}, fsImpl = fs } = {}) {
  try { return JSON.parse(String(fsImpl.readFileSync(priorsPath(root, cfg), 'utf8'))) || {}; } catch { return {}; }
}

export function priorFor({ root = '', cfg = {}, activity = '', fsImpl = fs } = {}) {
  const p = readPriors({ root, cfg, fsImpl })[activity];
  if (!p || !p.n) return null;
  return { mean: Math.round((Number(p.sum) / p.n) * 100) / 100, n: p.n };
}

export function readFocus({ root = '', cfg = {}, at = Date.now(), fsImpl = fs } = {}) {
  const c = resolveAttentionConfig(cfg);
  try {
    const rec = JSON.parse(String(fsImpl.readFileSync(abs(root, c.focusFile), 'utf8')));
    if (!rec || !rec.activity || rec.endedAt) return null;
    const expectedEnd = Number(rec.startedAt || 0) + Number(rec.expectedMs || 0);
    // 超时太久没结束的 focus 视为失效：她不会真的刷视频刷到天荒地老。
    if (expectedEnd > 0 && at > expectedEnd + 10 * 60000) return null;
    return rec;
  } catch { return null; }
}

/**
 * 她自己开始做一件事时调用。cost 是**她给的投入度**（0~1，越高越不想被打断）；
 * 她没说就记 null，表示「不知道多投入」——后面裁决时会原样告诉她，不替她填。
 */
export function beginFocus({ root = '', cfg = {}, activity = '', title = '', cost = null, expectedMs = null, at = Date.now(), fsImpl = fs } = {}) {
  const c = resolveAttentionConfig(cfg);
  if (!c.enabled || !activity) return null;
  // 她没说投入度 → 沿用她自己在同类活动上的历史自评（不是我们给的分）。
  let costVal = null;
  let costSource = 'her';
  if (cost === null || cost === undefined) {
    const p = priorFor({ root, cfg, activity, fsImpl });
    if (p) { costVal = p.mean; costSource = 'her-history'; }
  } else {
    costVal = num(cost, null, 0, 1);
  }
  const rec = {
    activity: String(activity).slice(0, 40),
    title: String(title || '').slice(0, 120),
    cost: costVal,
    costSource,
    startedAt: at,
    expectedMs: Math.max(60000, Number(expectedMs) || c.focusExpectedMs),
    updatedAt: at
  };
  try {
    const f = abs(root, c.focusFile);
    fsImpl.mkdirSync(path.dirname(f), { recursive: true });
    fsImpl.writeFileSync(f, JSON.stringify(rec, null, 2), 'utf8');
    return rec;
  } catch { return null; }
}

export function endFocus({ root = '', cfg = {}, at = Date.now(), fsImpl = fs } = {}) {
  const c = resolveAttentionConfig(cfg);
  try {
    const f = abs(root, c.focusFile);
    const rec = JSON.parse(String(fsImpl.readFileSync(f, 'utf8')));
    // 把她这次的自评累计到同类活动的先验里（只统计，不覆盖她的判断）。
    if (rec.cost !== null && rec.cost !== undefined && rec.activity && rec.costSource === 'her') {
      const pf = priorsPath(root, cfg);
      const all = readPriors({ root, cfg, fsImpl });
      const cur = all[rec.activity] || { n: 0, sum: 0 };
      all[rec.activity] = { n: cur.n + 1, sum: Number(cur.sum) + Number(rec.cost), lastAt: at };
      fsImpl.mkdirSync(path.dirname(pf), { recursive: true });
      fsImpl.writeFileSync(pf, JSON.stringify(all, null, 2), 'utf8');
    }
    fsImpl.writeFileSync(f, JSON.stringify({ ...rec, endedAt: at }, null, 2), 'utf8');
    return true;
  } catch { return false; }
}

/**
 * 到点自动结账（2026-12-14）：
 * focus 超点超过 graceMs 还没写 endedAt，就替它补一个 endedAt（= 预计终点）。
 *
 * 为什么需要：动作做成后 focus 会被故意留 15 分钟（让"有人找她"时能问她要不要放下），
 * 但如果下一跳没开新动作，这条 focus 就一直挂着。裁决侧（readFocus）超点 10 分钟已经
 * 不认它了，可文件还在 —— 影子账本于是把同一件事记成几百次"她还在忙/在拖"。
 * 3 天实测：435 次所谓"真拖"只是 9 个动作的残留，她真在忙时被叫其实只有 68 次。
 *
 * 边界：只补 endedAt，不写 priors、不碰投入度、不改 title；不认识的动作一律不碰。
 */
export function sweepStaleFocus({ root = '', cfg = {}, at = Date.now(), fsImpl = fs, graceMs = 10 * 60000 } = {}) {
  const c = resolveAttentionConfig(cfg);
  if (!c.enabled) return { settled: false, why: 'off' };
  try {
    const f = abs(root, c.focusFile);
    const rec = JSON.parse(String(fsImpl.readFileSync(f, 'utf8')));
    if (!rec || !rec.activity) return { settled: false, why: 'no-focus' };
    if (rec.endedAt) return { settled: false, why: 'done' };
    const expectedEnd = Number(rec.startedAt || 0) + Number(rec.expectedMs || 0);
    if (!expectedEnd) return { settled: false, why: 'unplanned' };
    // 与 readFocus 的失效线同一个数：那边已经不认它了，这边才替它结账
    if (at <= expectedEnd + graceMs) return { settled: false, why: 'alive' };
    fsImpl.writeFileSync(f, JSON.stringify({ ...rec, endedAt: expectedEnd, endedBy: 'sweep' }, null, 2), 'utf8');
    return { settled: true, why: 'settled', title: rec.title || '', expectedEnd };
  } catch {
    return { settled: false, why: 'error' };
  }
}

/**
 * 要不要现在理这条消息。
 *
 * judgement 必须是**她自己给的**：{ decision?: 'attend'|'defer'|'skip', value?: 0~1, cost?: 0~1, delayMs? }
 * 没给她判断时返回 'ask'——把事实递给她，不替她猜。
 *
 * 返回 { decision: 'attend'|'defer'|'skip'|'ask', reason, value, cost, score, delayMs, facts }
 */
export function evaluateInterrupt({ focus = null, kind = 'group', owner = false, directed = false, judgement = null, cfg = {}, at = Date.now() } = {}) {
  const c = resolveAttentionConfig(cfg);
  const facts = {
    activity: focus?.activity || '',
    title: focus?.title || '',
    focusCost: focus && focus.cost !== null && focus.cost !== undefined ? Number(focus.cost) : null,
    kind, owner: !!owner, directed: !!directed
  };
  if (!c.enabled) return { decision: 'attend', reason: 'attention-off', delayMs: 0, facts };

  // 唯一硬规则：主人私聊一定回，只是慢。
  if (kind === 'private' && owner && c.ownerAlwaysAttend) {
    return { decision: 'attend', reason: 'owner-always', delayMs: 0, facts };
  }
  if (!focus) return { decision: 'attend', reason: 'free', delayMs: 0, facts };

  // 她自己已经做了决定 → 照办。
  const d = judgement && typeof judgement === 'object' ? judgement : null;
  if (d && ['attend', 'defer', 'skip'].includes(d.decision)) {
    const delayMs = d.decision === 'defer'
      ? Math.min(c.maxDeferMs, Math.max(60000, Number(d.delayMs) || Number(focus.expectedMs) || 60000))
      : 0;
    return { decision: d.decision, reason: 'her-call', value: d.value ?? null, cost: d.cost ?? facts.focusCost, score: null, delayMs, facts };
  }
  // 她自己给了价值/成本但没给结论 → 用她自己的两个数比一下（不是我们的表）。
  if (d && Number.isFinite(Number(d.value)) && Number.isFinite(Number(d.cost))) {
    const value = Number(d.value);
    const cost = Number(d.cost);
    const score = value - cost;
    if (score >= c.threshold) return { decision: 'attend', reason: 'her-numbers', value, cost, score, delayMs: 0, facts };
    const remain = Math.max(0, Number(focus.startedAt || 0) + Number(focus.expectedMs || 0) - at);
    return { decision: 'defer', reason: 'her-numbers', value, cost, score, delayMs: Math.min(c.maxDeferMs, Math.max(60000, remain || 60000)), facts };
  }
  // 她还没表态 → 原样把事实递回去，让她自己判（不猜）。
  return { decision: 'ask', reason: 'needs-her-call', delayMs: 0, facts };
}

export function queueDeferred({ root = '', cfg = {}, at = Date.now(), kind = 'group', from = '', text = '', focus = null, fsImpl = fs } = {}) {
  const c = resolveAttentionConfig(cfg);
  try {
    const f = abs(root, c.pendingFile);
    fsImpl.mkdirSync(path.dirname(f), { recursive: true });
    const row = { at, kind, from: String(from).slice(0, 40), text: String(text || '').slice(0, 200), focus: focus?.activity || '' };
    fsImpl.appendFileSync(f, JSON.stringify(row) + '\n', 'utf8');
    return row;
  } catch { return null; }
}

export function drainDeferred({ root = '', cfg = {}, limit = 20, fsImpl = fs } = {}) {
  const c = resolveAttentionConfig(cfg);
  const f = abs(root, c.pendingFile);
  try {
    const rows = String(fsImpl.readFileSync(f, 'utf8')).split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    if (!rows.length) return [];
    fsImpl.writeFileSync(f, '', 'utf8');
    return rows.slice(-limit);
  } catch { return []; }
}

/** 递给她判断的那段事实（不写结论，只说发生了什么）。 */
export function formatInterruptFacts({ focus = null, kind = 'group', from = '', text = '', at = Date.now(), owner = false, directed = false, cfg = {}, root = '' } = {}) {
  const mins = focus ? Math.max(0, Math.round((at - Number(focus.startedAt || at)) / 60000)) : 0;
  const remainMin = focus ? Math.max(0, Math.round((Number(focus.startedAt || at) + Number(focus.expectedMs || 0) - at) / 60000)) : 0;
  const who = owner ? '主人' : (kind === 'private' ? `${from || '一个陌生人'}（私聊）` : `${from || '群里'}${directed ? '（点了你名）' : ''}`);
  const hist = focus?.activity ? priorFor({ root, cfg, activity: focus.activity }) : null;
  const doing = focus
    ? `你正在${focus.title || focus.activity}，已经 ${mins} 分钟，你自己说还要 ${remainMin} 分钟${focus.cost !== null && focus.cost !== undefined ? `，投入度 ${focus.cost}${focus.costSource === 'her-history' ? '（沿用你上次的自评）' : ''}` : ''}`
    : '你手头没事';
  const hint = hist ? `\n【你自己的记录】这类事你做过 ${hist.n} 次，平均投入度 ${hist.mean}。` : '';
  return `【你正忙】${doing}。${hint}\n【这会儿】${who}说：「${String(text || '').slice(0, 120)}」\n你要不要放下手里的事？——现在回、等会儿回、还是不理，你自己定。`;
}

export const DEFAULTS = ATTENTION_DEFAULTS;
