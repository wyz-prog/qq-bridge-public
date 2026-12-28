// 好感度·五轴模型自评影子（2026-11-26）
//
// ── 为什么做这件事（社区依据 + 我们的问题）────────────────────────────────
// waifustack《Building an Affection System for AI Characters》原文：
//   the character updates its own scores. We don't calculate affection externally
//   based on keyword matching.
// 理由：单轴太钝——「信任高但兴奋低」「兴奋高但信任低」演出完全不同的行为。
// 它的规矩：模型自评、变化要小、必须附理由、必须引用证据。
//
// 我们的问题（生产实测）：五轴账本上线后第一小时只记到 devotion 一轴——
// 群里真实消息是「你聊天用的是 low 还是 high」这种，词表穷举不出「信任/尊重/兴奋」。
// 纯词表 → 五轴里三轴常年是 5，等于白做；纯模型自评 → 模型会飘、会编证据、还贵。
//
// ── 两全的口径（本模块的取舍，别改坏）────────────────────────────────────
//   1. 词表继续管硬信号：夸、骂、失约、守信——快、免费、可核、不飘。
//   2. 模型自评管软轴：信任/尊重/兴奋/投入——每轴只给 −1/0/1（社区口径：变化要小）。
//   3. 自评只是提案，不直接改账（影子模式）：先在真实流量上量分布与分歧。
//   4. 证据必须能核：evidence 片段必须真出现在原文里（去标点后子串匹配），
//      否则该条提案作废（evidenceOk=false）——这是模型自评的刹车，
//      也是社区「附理由 + 可核」原则的机械落地：编不出证据就别想改分。
//   5. 分歧要分类：conflict（词表与自评方向相反）与 gap（词表 0、自评 ±1）
//      分开统计——conflict 是危险信号（谁在乱判），gap 是词表的漏记候选。
//
// 存储：state/affinity-axis-selfeval.jsonl（流水）+ state/affinity-axis-selfeval-state.json（计数）。
import fs from 'node:fs';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import path from 'node:path';
import { tierChat, JUDGE_TIER_DEFAULTS } from '../bailian-api.js';
import { extractAxisSignals, AXIS_KEYS } from './affinity-axes.js';

export const AXIS_SELF_EVAL_DEFAULTS = Object.freeze({
  enabled: false,
  model: 'qwen-plus',
  maxTokens: 800,
  temperature: 0,
  timeoutMs: 60000,
  dailyBudget: 60,        // 自评比判定贵，单独控预算
  sampleEvery: 5,         // 每 N 条抽一条；词表判为夸/骂时必抽
  maxRows: 2000,
  evidenceMaxLen: 80
});

export function resolveAxisSelfEvalConfig(cfg = {}) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.affinityAxisSelfEval) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== undefined ? !!raw.enabled : AXIS_SELF_EVAL_DEFAULTS.enabled,
    model: String(raw.model || AXIS_SELF_EVAL_DEFAULTS.model),
    maxTokens: num(raw.maxTokens, AXIS_SELF_EVAL_DEFAULTS.maxTokens, 100, 4000),
    temperature: num(raw.temperature, AXIS_SELF_EVAL_DEFAULTS.temperature, 0, 1),
    timeoutMs: num(raw.timeoutMs, AXIS_SELF_EVAL_DEFAULTS.timeoutMs, 5000, 180000),
    dailyBudget: num(raw.dailyBudget, AXIS_SELF_EVAL_DEFAULTS.dailyBudget, 0, 5000),
    sampleEvery: num(raw.sampleEvery, AXIS_SELF_EVAL_DEFAULTS.sampleEvery, 1, 100),
    maxRows: num(raw.maxRows, AXIS_SELF_EVAL_DEFAULTS.maxRows, 100, 50000),
    evidenceMaxLen: num(raw.evidenceMaxLen, AXIS_SELF_EVAL_DEFAULTS.evidenceMaxLen, 10, 300),
    // 2026-12-13：与情感判官同一套档位链，不再单押百炼 qwen-plus。
    judgeTiers: Array.isArray(raw.judgeTiers) && raw.judgeTiers.length
      ? raw.judgeTiers
        .filter((t) => t && t.provider && t.model)
        .map((t) => ({ provider: String(t.provider), model: String(t.model) }))
      : JUDGE_TIER_DEFAULTS
  };
}

const SYSTEM = [
  '你在扮演群聊里的角色「小鲸鱼」。看完对方这句话，判断它对你们关系五轴的影响。',
  '五轴：trust 信任（说话算不算数、认不认错）/ affection 好感（多喜欢）/ respect 尊重（认不认真听、越不越界）',
  '/ excitement 兴奋（有没有意思、聊得下去吗）/ devotion 投入（是不是上心、主动、惦记你）。',
  '只输出 JSON：{"axes":{"trust":0,"affection":0,"respect":0,"excitement":0,"devotion":0},"reason":"一句话","evidence":"原文里的一段话"}',
  '每轴只能 −1/0/1；没有证据就填 0；玩梗、昵称、讲技术、正常闲聊都不该扣分；evidence 必须逐字抄自对方这句话，不能改写。'
].join('\n');

const todayKey = (ts = Date.now()) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};

/** 归一化后比较（去空白与标点、大小写），evidence 必须真在原文里。 */
export function normalizeForEvidence(text) {
  return String(text || '').replace(/[\s，。！？!?,.、~～…"'“”‘’()（）【】\[\]<>《》]/g, '').toLowerCase();
}

export function evidenceCheck(evidence, text) {
  const ev = normalizeForEvidence(evidence);
  if (!ev) return false;
  return normalizeForEvidence(text).includes(ev);
}

/** 解析模型输出：JSON + 每轴 clamp 到 −1/0/1；解析失败返 null（宁可漏不可误）。 */
export function parseAxisProposal(out) {
  const text = typeof out === 'string' ? out : String((out && out.text) || '');
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let j = null;
  try { j = JSON.parse(text.slice(a, b + 1)); } catch { return null; }
  if (!j || typeof j !== 'object' || !j.axes || typeof j.axes !== 'object') return null;
  const axes = {};
  for (const k of AXIS_KEYS) {
    const n = Number(j.axes[k]);
    axes[k] = Number.isFinite(n) ? Math.max(-1, Math.min(1, Math.round(n))) : 0;
  }
  return {
    axes,
    reason: String(j.reason || '').slice(0, 160),
    evidence: String(j.evidence || '').slice(0, 200)
  };
}

/** 词表给的每轴净方向（用于与模型提案比）。 */
export function wordAxisDeltas(text, ctx = {}) {
  const out = {};
  for (const k of AXIS_KEYS) out[k] = 0;
  for (const sig of extractAxisSignals(text, ctx)) {
    if (out[sig.axis] === undefined) continue;
    out[sig.axis] += Number(sig.delta) > 0 ? 1 : -1;
  }
  return out;
}

/** 分歧分类：conflict=方向相反；gap=词表 0、模型给了方向（词表漏记候选）。 */
export function classifyDisagreement(wordAxes, modelAxes) {
  const conflict = [];
  const gap = [];
  for (const k of AXIS_KEYS) {
    const w = Number((wordAxes || {})[k] || 0);
    const m = Number((modelAxes || {})[k] || 0);
    if (w * m < 0) conflict.push(k);
    else if (w === 0 && m !== 0) gap.push(k);
  }
  return { conflict, gap };
}
export function createAxisSelfEval({ root, config = {}, log = () => {}, judge = null } = {}) {
  const cfg = resolveAxisSelfEvalConfig(config);
  const stateDir = path.join(root || '.', 'state');
  const statePath = path.join(stateDir, 'affinity-axis-selfeval-state.json');
  const rowsPath = path.join(stateDir, 'affinity-axis-selfeval.jsonl');

  let counter = { date: todayKey(), calls: 0, used: 0, errors: 0, evidenceOk: 0, evidenceBad: 0 };
  try {
    if (fs.existsSync(statePath)) {
      const j = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (j && j.date === counter.date) counter = { ...counter, ...j };
    }
  } catch { /* 状态坏了就当今天没用过预算 */ }

  function saveCounter() {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      atomicWriteTextSync(statePath, JSON.stringify(counter, null, 2));
    } catch (error) {
      log('[轴自评] 计数写入失败：' + String((error && error.message) || error));
    }
  }

  function appendRow(row) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.appendFileSync(rowsPath, JSON.stringify(row) + '\n');
      const lines = fs.readFileSync(rowsPath, 'utf8').split('\n').filter(Boolean);
      if (lines.length > cfg.maxRows) atomicWriteTextSync(rowsPath, lines.slice(-cfg.maxRows).join('\n') + '\n');
    } catch { /* 流水写失败不影响主链路 */ }
  }

  async function defaultJudge(text, prev) {
    const ctx = (Array.isArray(prev) ? prev : []).slice(-2)
      .map((p) => String((p && p.text) || '').slice(0, 120)).filter(Boolean).join(' / ');
    const input = (ctx ? ctx + '\n→ ' : '') + String(text || '').slice(0, 300);
    const res = await tierChat({
      tiers: cfg.judgeTiers, system: SYSTEM, prompt: input,
      maxTokens: cfg.maxTokens, temperature: cfg.temperature, timeoutMs: cfg.timeoutMs,
      requireJson: true, log
    });
    return res ? res.text : null;
  }

  /**
   * 影子自评一条入站消息：只记录，不改账。永不抛。
   */
  async function judgeMessage(key, sender, text, { prev = [], isOwner = false, wordVerdict = null, isPrivate = false, hour = null } = {}) {
    try {
      if (!cfg.enabled) return { skipped: 'disabled' };
      if (counter.date !== todayKey()) counter = { date: todayKey(), calls: 0, used: 0, errors: 0, evidenceOk: 0, evidenceBad: 0 };
      counter.calls += 1;
      if (counter.used >= cfg.dailyBudget) { saveCounter(); return { skipped: 'daily-budget' }; }
      // 抽样：词表判为夸/骂的必抽；其余每 N 条抽一条（省成本）。
      const must = !!(wordVerdict && (wordVerdict.attack || wordVerdict.kind));
      if (!must && counter.used % cfg.sampleEvery !== 0) { saveCounter(); return { skipped: 'not-sampled' }; }
      counter.used += 1;
      saveCounter();

      const body = String(text || '');
      let proposal = null;
      try {
        const raw = judge ? await judge(body, prev) : await defaultJudge(body, prev);
        proposal = parseAxisProposal(raw);
      } catch (error) {
        counter.errors += 1;
        saveCounter();
        log('[轴自评] 模型调用失败：' + String((error && error.message) || error));
        return { skipped: 'error' };
      }
      if (!proposal) { counter.errors += 1; saveCounter(); return { skipped: 'no-proposal' }; }

      const evOk = evidenceCheck(proposal.evidence, body);
      if (evOk) counter.evidenceOk += 1; else counter.evidenceBad += 1;
      saveCounter();

      const wordAxes = wordAxisDeltas(body, { wordVerdict, isPrivate, isOwner, hour });
      const { conflict, gap } = classifyDisagreement(wordAxes, proposal.axes);
      const row = {
        at: Date.now(),
        key: String(key || ''),
        sender: String(sender || ''),
        isOwner: !!isOwner,
        text: body.slice(0, 200),
        axes: proposal.axes,
        reason: proposal.reason,
        evidence: proposal.evidence,
        evidenceOk: evOk,
        wordAxes,
        conflict,
        gap,
        allZero: AXIS_KEYS.every((k) => !proposal.axes[k])
      };
      appendRow(row);
      return { proposal, evidenceOk: evOk, conflict, gap };
    } catch {
      return { skipped: 'error' };
    }
  }

  function stats() {
    const out = {
      enabled: cfg.enabled, today: todayKey(), model: cfg.model,
      calls: counter.calls, used: counter.used, errors: counter.errors,
      budget: cfg.dailyBudget, sampleEvery: cfg.sampleEvery,
      evidenceOk: counter.evidenceOk, evidenceBad: counter.evidenceBad,
      axisPositive: {}, axisNegative: {}, conflict: 0, gap: 0, samples: []
    };
    for (const k of AXIS_KEYS) { out.axisPositive[k] = 0; out.axisNegative[k] = 0; }
    try {
      if (!fs.existsSync(rowsPath)) return out;
      const lines = fs.readFileSync(rowsPath, 'utf8').split('\n').filter(Boolean).slice(-500);
      for (const line of lines) {
        let row = null;
        try { row = JSON.parse(line); } catch { continue; }
        for (const k of AXIS_KEYS) {
          const v = Number((row.axes || {})[k] || 0);
          if (v > 0) out.axisPositive[k] += 1;
          else if (v < 0) out.axisNegative[k] += 1;
        }
        if ((row.conflict || []).length) out.conflict += 1;
        if ((row.gap || []).length) out.gap += 1;
      }
      out.samples = lines.slice(-8).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { /* 读流水失败不影响主流程 */ }
    return out;
  }

  return { get config() { return { ...cfg }; }, judgeMessage, stats, statePath, rowsPath };
}

export default createAxisSelfEval;
