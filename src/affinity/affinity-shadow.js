// 好感度语义判定 · 影子模式（2026-11-26）
//
// 为什么要有这一层：词表（P0 止血版）把「豆包那张嘴见谁都判肥胖」也算骂她，
// 词表→语义这条升级路线已经在离线评测里证明有效（留出法一致率 100%、误扣 0），
// 但**没在生产里跑过**，所以两件事都还没数：真实分布长什么样、词表到底漏了多少真骂。
// 影子模式就是把语义判定接进生产入站，**只记录、不改账**：
//   · 记录：每条入站消息的语义标签 + 词表判定 + 两者是否分歧 → state/affinity-semantic-shadow.jsonl
//   · 不改账：账本一分不动，注入的记仇提示、怼人档位仍由词表决定（老规矩不变）
//   · 兜底：判不出来就记 null；外部调用失败/超时一律吞掉，绝不连累消息流
//
// 成本与配额：每条消息一次 embeddings，灰区才加一次 LLM（约 ¥0.0008/条）。
// 用 dailyBudget 兜住（默认 300 条/天 ≈ ¥0.25/天）：超预算直接跳过并计数，
// 不排队、不欠账。并发上限 maxConcurrent，防止群里刷屏时把外部接口打爆。
//
// 什么时候能切生效：影子数据攒够、且 verify-affinity-judge 门禁在生产分布上再过一次。

import fs from 'node:fs';
import { atomicWriteTextSync } from '../atomic-write-sync.js';
import path from 'node:path';
import { createAffinitySemanticJudge } from './affinity-semantic.js';
import { bailianChat } from '../bailian-api.js';
import { classifyMessage } from './affinity-lib.js';

export const SHADOW_DEFAULTS = Object.freeze({
  enabled: false,          // 总开关（默认关，接线后由 owner 拍板打开）
  dailyBudget: 300,       // 每天最多判多少条（成本兜底）
  maxRows: 2000,          // 影子流水上限（行）
  maxConcurrent: 2,       // 同时在跑的判定数
  selfEvalBudget: 60,      // 模型自评每天上限（自评比判定贵，单独控预算）
  selfEvalSampleEvery: 5,  // 每 N 条抽一条做自评（其余在被判定为攻击/夸时才自评）
  indexFile: 'data/affinity-eval/sample-index.json',
  llmModel: 'qwen-plus',
  embedModel: 'text-embedding-v4',
  llmMaxTokens: 800,
  minSim: 0.72,
  minMargin: 0.04
});

export function resolveShadowConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.affinityShadow) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== undefined ? !!raw.enabled : SHADOW_DEFAULTS.enabled,
    dailyBudget: num(raw.dailyBudget, SHADOW_DEFAULTS.dailyBudget, 0, 20000),
    maxRows: num(raw.maxRows, SHADOW_DEFAULTS.maxRows, 100, 20000),
    maxConcurrent: num(raw.maxConcurrent, SHADOW_DEFAULTS.maxConcurrent, 1, 8),
    indexFile: String(raw.indexFile || SHADOW_DEFAULTS.indexFile),
    selfEvalBudget: num(raw.selfEvalBudget, SHADOW_DEFAULTS.selfEvalBudget, 0, 5000),
    selfEvalSampleEvery: num(raw.selfEvalSampleEvery, SHADOW_DEFAULTS.selfEvalSampleEvery, 1, 100),
    llmModel: String(raw.llmModel || SHADOW_DEFAULTS.llmModel),
    embedModel: String(raw.embedModel || SHADOW_DEFAULTS.embedModel),
    llmMaxTokens: num(raw.llmMaxTokens, SHADOW_DEFAULTS.llmMaxTokens, 100, 4000),
    minSim: num(raw.minSim, SHADOW_DEFAULTS.minSim, 0, 1),
    minMargin: num(raw.minMargin, SHADOW_DEFAULTS.minMargin, 0, 0.5)
  };
}

const todayKey = (ts = Date.now()) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export function createAffinityShadow({ root, config = {}, log = () => {} } = {}) {
  const scfg = resolveShadowConfig(config);
  const stateDir = path.join(root, 'state');
  const rowsFile = path.join(stateDir, 'affinity-semantic-shadow.jsonl');
  const stateFile = path.join(stateDir, 'affinity-shadow-state.json');
  const indexPath = path.join(root, scfg.indexFile);

  let judge = null;
  let indexTried = false;
  let inFlight = 0;
  let counter = { date: todayKey(), used: 0, skipped: 0, errors: 0, calls: 0, selfEvals: 0 };
  try {
    if (fs.existsSync(stateFile)) {
      const j = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (j && j.date === counter.date) counter = { ...counter, ...j };
    }
  } catch { /* 状态坏了就当今天没用过预算 */ }

  function saveCounter() {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      atomicWriteTextSync(stateFile, JSON.stringify(counter, null, 2));
    } catch { }
  }

  function ensureJudge() {
    if (judge || indexTried) return judge;
    indexTried = true;
    try {
      if (!fs.existsSync(indexPath)) { log(`[影子] 没有样例库 ${indexPath}，影子判定不启动`); return null; }
      const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      judge = createAffinitySemanticJudge({
        index,
        config: {
          enabled: true,
          llmModel: scfg.llmModel,
          embedModel: scfg.embedModel,
          llmMaxTokens: scfg.llmMaxTokens,
          minSim: scfg.minSim,
          minMargin: scfg.minMargin
        },
        log
      });
      log(`[影子] 样例库已载入：${judge.sampleCount} 条`);
    } catch (error) {
      log(`[影子] 样例库载入失败，影子判定不启动：${error?.message ?? error}`);
      judge = null;
    }
    return judge;
  }

  function appendRow(row) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.appendFileSync(rowsFile, JSON.stringify(row) + '\n');
      const lines = fs.readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean);
      if (lines.length > scfg.maxRows) {
        atomicWriteTextSync(rowsFile, lines.slice(-scfg.maxRows).join('\n') + '\n');
      }
    } catch { }
  }

  // ── 模型自评（waifustack update_evaluation）────────────────────────────────
  // 社区做法：让 AI 自己更新对用户的分数。规矩同源：变化小（每轴 −1/0/1）、
  // 必须附理由、必须引用证据；这里**只记录不改账**，攒够样本再决定要不要采纳。
  const SELF_EVAL_SYSTEM = [
    '你在扮演群聊里的角色「小鲸鱼」（她就是那个大肥鱼）。看完对方这句话，自评他对你的五轴影响。',
    '五轴：trust 信任（说话算不算数）/ affection 好感（多喜欢）/ respect 尊重（认不认真、越不越界）',
    '/ excitement 兴奋（有没有意思）/ devotion 投入（是不是上心、主动、惦记你）。',
    '只输出 JSON：{"axes":{"trust":0,"affection":0,"respect":0,"excitement":0,"devotion":0},"reason":"一句话","evidence":"原文片段"}',
    '每轴只能 −1/0/1；没有证据就填 0；玩梗、昵称、讲技术都不该扣分。'
  ].join('\n');

  async function selfEval(text, prev) {
    try {
      const ctx = (Array.isArray(prev) ? prev : []).slice(-2)
        .map((p) => String(p?.text || '').slice(0, 120)).filter(Boolean).join(' / ');
      const input = (ctx ? ctx + '\n→ ' : '') + String(text || '').slice(0, 300);
      const res = await bailianChat({
        model: scfg.llmModel,
        system: SELF_EVAL_SYSTEM,
        prompt: '对方刚说了：\n' + input,
        maxTokens: scfg.llmMaxTokens,
        temperature: 0,
        timeoutMs: 25000,
        log
      });
      const body = String(res?.text || '');
      const a = body.indexOf('{');
      const b = body.lastIndexOf('}');
      if (a < 0 || b <= a) return null;
      const j = JSON.parse(body.slice(a, b + 1));
      const axes = {};
      for (const k of ['trust', 'affection', 'respect', 'excitement', 'devotion']) {
        const v = Number(j?.axes?.[k]);
        axes[k] = Number.isFinite(v) ? Math.max(-1, Math.min(1, Math.round(v))) : 0;
      }
      return { axes, reason: String(j?.reason || '').slice(0, 120), evidence: String(j?.evidence || '').slice(0, 120) };
    } catch (error) {
      log(`[影子] 自评失败（不影响消息流）：${error?.message ?? error}`);
      return null;
    }
  }

  /**
   * 影子判定一条入站消息（不 await 也能安全调用）。
   * @returns {Promise<void>} 永远 resolve，绝不抛
   */
  async function judgeMessage(key, sender, text, { prev = [], isOwner = false } = {}) {
    try {
      if (!scfg.enabled) return;
      if (counter.date !== todayKey()) counter = { date: todayKey(), used: 0, skipped: 0, errors: 0, calls: 0, selfEvals: 0 };
      counter.calls += 1;   // 入口计数：区分「没接线」与「没流量」——控制台看这个数
      if (counter.used >= scfg.dailyBudget) {
        counter.skipped += 1;
        if (counter.skipped % 20 === 1) { saveCounter(); log(`[影子] 今日预算用尽（${scfg.dailyBudget}），后续只计数不判定`); }
        return;
      }
      if (inFlight >= scfg.maxConcurrent) { counter.skipped += 1; return; }
      const j = ensureJudge();
      if (!j) return;
      inFlight += 1;
      counter.used += 1;
      saveCounter();
      try {
        const verdict = await j.judge(text, { prev });
        const word = classifyMessage(text);
        const semAttack = verdict.label === 'attack' && verdict.target === 'her';
        const wordAttack = !!word.attack;
        // 自评抽样：被判为攻击/夸的必自评，其余每 N 条抽一条（省成本）。
        const selfBudgetLeft = counter.selfEvals < scfg.selfEvalBudget;
        const wantSelf = selfBudgetLeft
          && (verdict.label === 'attack' || verdict.label === 'praise' || (counter.used % scfg.selfEvalSampleEvery === 0));
        let self = null;
        if (wantSelf) {
          counter.selfEvals += 1;
          saveCounter();
          self = await selfEval(text, prev);
        }
        appendRow({
          at: Date.now(),
          key: String(key || ''),
          sender: String(sender || ''),
          isOwner: !!isOwner,
          text: String(text || '').replace(/\s+/g, ' ').slice(0, 140),
          label: verdict.label ?? null,
          target: verdict.target ?? null,
          method: verdict.method ?? null,
          confidence: verdict.confidence ?? null,
          word: { attack: wordAttack, dirty: !!word.dirty, types: word.types || [], kind: !!word.kind },
          disagree: semAttack !== wordAttack,
          self: self || null
        });
      } finally {
        inFlight -= 1;
      }
    } catch (error) {
      counter.errors += 1;
      log(`[影子] 判定失败（不影响消息流）：${error?.message ?? error}`);
    }
  }

  /** 给控制台/统计脚本用：只读今日分布。 */
  function stats() {
    const today = todayKey();
    const out = { enabled: scfg.enabled, today, calls: counter.calls, used: counter.used, skipped: counter.skipped, errors: counter.errors, budget: scfg.dailyBudget, selfEvals: counter.selfEvals, selfEvalBudget: scfg.selfEvalBudget, labels: {}, disagree: 0, samples: [] };
    try {
      if (!fs.existsSync(rowsFile)) return out;
      const lines = fs.readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean).slice(-500);
      for (const line of lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (todayKey(row.at) !== today) continue;
        const key = String(row.label || 'null');
        out.labels[key] = (out.labels[key] || 0) + 1;
        if (row.disagree) out.disagree += 1;
        if (out.samples.length < 8) {
          out.samples.push({ at: row.at, sender: row.sender, label: row.label, target: row.target, method: row.method, wordAttack: !!(row.word && row.word.attack), text: String(row.text || '').slice(0, 50) });
        }
      }
    } catch { }
    return out;
  }

  return {
    get config() { return { ...scfg }; },
    judgeMessage,
    stats,
    saveCounter
  };
}
