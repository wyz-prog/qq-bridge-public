// 经验库 · 依据核查（2026-12-11 拆出）
//
// 重要度打分、证据是否站得住（字面 + 语义两档）。只读不写。

import fs from 'node:fs';
import path from 'node:path';
import { EXPERIENCE_DEFAULTS, bigrams, IMPORTANCE_WEIGHTS } from './experience-core.js';
import { loadExperiences } from './experience-store.js';
import { bailianEmbed, cosine } from '../bailian-api.js';

export function scoreImportance(item, { at = Date.now(), weights = IMPORTANCE_WEIGHTS } = {}) {
  if (!item || typeof item !== 'object') return 0;
  const ev = typeof item.evidence === 'string' ? item.evidence.length : 0;
  const evidence = Math.min(1, ev / 40);
  const outcome = item.outcome === 'good' || item.outcome === 'bad' ? 1 : 0.3;
  const hits = (Number(item.hitCount) || 0) + (Number(item.reinforcedCount) || 0) * 1.5;
  const validation = Math.min(1, hits / 6);
  const age = Math.max(0, at - (Number(item.lastUsedAt) || Number(item.createdAt) || at));
  const freshness = Math.max(0, 1 - age / (30 * 86400000));
  const s = (Number(weights?.evidence) || 0) * evidence
    + (Number(weights?.outcome) || 0) * outcome
    + (Number(weights?.validation) || 0) * validation
    + (Number(weights?.freshness) || 0) * freshness;
  return Number(s.toFixed(3));
}

// ── transcript 存疑审计（D）───────────────────────────────────
// 本机已有的 isGrounded（experience-autoreflect.js）只管写入时「证据在不在原文」。
// 这里补召回侧对照：拿最近对话核对经验的 evidence 还能不能落地，落不了地只标
// suspect + 写审计，**不删条目、不改内容**——社区共识「存疑不自动改，交人拍板」。
export function auditGrounding(stateDir, transcript, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now() } = {}) {
  const store = loadExperiences(stateDir, ecfg);
  const file = path.join(stateDir, 'experience', 'suspect.jsonl');
  const tx = bigrams(transcript || '');
  const results = [];
  // 没有 transcript 就没有对照基准——不下任何结论，绝不因为「空」就把全库标成存疑。
  if (!tx.size) {
    return {
      ok: true, checked: store.items.length, suspects: [], note: 'no-transcript',
      results: store.items.map((it) => ({ id: it.id, scene: String(it.scene || '').slice(0, 40), covered: null, suspect: false }))
    };
  }
  for (const it of store.items) {
    const ev = bigrams(it.evidence || '');
    const covered = (ev.size && tx.size) ? [...ev].filter((g) => tx.has(g)).length / ev.size : 0;
    const suspect = ev.size > 0 && covered < 0.6;
    results.push({ id: it.id, scene: String(it.scene || '').slice(0, 40), covered: Number(covered.toFixed(2)), suspect });
    if (suspect) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ at, id: it.id, covered: Number(covered.toFixed(2)), reason: 'evidence-not-in-recent-transcript' }) + '\n', 'utf8');
      } catch { /* 审计失败不阻断 */ }
    }
  }
  return { ok: true, checked: results.length, suspects: results.filter((r) => r.suspect), results };
}

// ── 语义库自动审计（D+）─────────────────────────────────────
// 用 text-embedding-v4 中文语义向量核对「经验的 evidence 还能不能在最近对话里落地」。
// 为什么升级：字面 bigram 对不上「早上跑步」和「有晨跑习惯」这类同义改写，
// 会把好经验误标存疑；语义向量按意思比对，覆盖同义/改写/口语缩写。
// 风险规避：
//   ① 双低才标：语义 < minSemantic 且字面 < minLexical，避免语义泛化误判；
//   ② 失败降级：无 key / 报错 / 维度不符 → 退回字面口径，审计不中断；
//   ③ 只标不删：写 suspect.jsonl，经验条目一个字不动，删不删由人拍板；
//   ④ 批量一次调用：句子+证据一次 embed，成本随条数线性可控；
//   ⑤ embedder 可注入：测试零网络、不烧额度。
export const SEMANTIC_AUDIT_DEFAULTS = Object.freeze({
  model: 'text-embedding-v4',
  dimensions: 1024,
  minSemantic: 0.42,
  minLexical: 0.35,
  maxSentences: 200,
  maxSentenceChars: 120,
  batchSize: 8,         // 百炼 embeddings 单次输入硬上限 10 条；留余量取 8，避免 400
  timeoutMs: 30000
});

export function splitTranscript(text, maxSentences, maxChars) {
  const s = String(text || '').replace(/\s+/g, ' ');
  const chunks = s.split(/(?<=[。！？!?；;\n])|，/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const c of chunks) {
    if (c.length > maxChars) {
      for (let i = 0; i < c.length; i += maxChars) out.push(c.slice(i, i + maxChars));
    } else out.push(c);
  }
  return out.slice(-maxSentences);
}

/** 语义库自动审计：返回 {ok,checked,suspects,results,method,model,degraded,usage}。 */
export async function auditGroundingSemantic(stateDir, transcript, {
  ecfg = EXPERIENCE_DEFAULTS,
  at = Date.now(),
  options = {},
  embedder = null
} = {}) {
  const cfg = { ...SEMANTIC_AUDIT_DEFAULTS, ...(options || {}) };
  const store = loadExperiences(stateDir, ecfg);
  const file = path.join(stateDir, 'experience', 'suspect.jsonl');
  const sentences = splitTranscript(transcript, cfg.maxSentences, cfg.maxSentenceChars);
  const writeSuspect = (row) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify({ at, ...row }) + '\n', 'utf8');
    } catch { /* 审计失败不阻断主流程 */ }
  };

  if (!sentences.length) {
    return {
      ok: true, checked: store.items.length, suspects: [], note: 'no-transcript', method: 'semantic',
      results: store.items.map((it) => ({
        id: it.id, scene: String(it.scene || '').slice(0, 40), covered: null, semanticSim: null, suspect: false
      }))
    };
  }

  const items = store.items.filter((it) => String(it.evidence || '').trim());
  const evTexts = items.map((it) => String(it.evidence).slice(0, cfg.maxSentenceChars));
  const inputs = [...sentences, ...evTexts];
  const emb = typeof embedder === 'function' ? embedder : bailianEmbed;
  // 分批：百炼 embeddings 单次输入条数有限，200 句一次性塞进去会 400 → 静默降级。
  const batchSize = Math.max(1, Number(cfg.batchSize) || 20);
  const vectors = [];
  const usage = { prompt_tokens: 0, total_tokens: 0 };
  for (let i = 0; i < inputs.length; i += batchSize) {
    const batch = inputs.slice(i, i + batchSize);
    let r = null;
    try {
      r = await emb({ model: cfg.model, input: batch, dimensions: cfg.dimensions, timeoutMs: cfg.timeoutMs, log: cfg.log });
    } catch { r = null; }
    if (!r || !Array.isArray(r.vectors) || r.vectors.length !== batch.length) {
      vectors.length = 0;
      break;
    }
    vectors.push(...r.vectors);
    if (r.usage) {
      usage.prompt_tokens += Number(r.usage.prompt_tokens) || 0;
      usage.total_tokens += Number(r.usage.total_tokens) || 0;
    }
  }
  const useSemantic = vectors.length === inputs.length && !!vectors[0]?.length;
  const res = useSemantic ? { vectors, usage } : null;
  const txVecs = useSemantic ? res.vectors.slice(0, sentences.length) : [];
  const evVecs = useSemantic ? res.vectors.slice(sentences.length) : [];
  const txB = bigrams(sentences.join(' '));
  const byId = new Map(items.map((it, i) => [it.id, i]));
  const results = [];

  for (const it of store.items) {
    const ev = bigrams(it.evidence || '');
    const lexical = (ev.size && txB.size) ? [...ev].filter((g) => txB.has(g)).length / ev.size : 0;
    const idx = byId.get(it.id);
    let semantic = null;
    if (useSemantic && idx !== undefined) {
      semantic = 0;
      for (const v of txVecs) semantic = Math.max(semantic, cosine(evVecs[idx], v));
      semantic = Number(semantic.toFixed(4));
    }
    const suspect = ev.size > 0 && (
      useSemantic
        ? (semantic < cfg.minSemantic && lexical < cfg.minLexical)
        : lexical < 0.6
    );
    results.push({
      id: it.id,
      scene: String(it.scene || '').slice(0, 40),
      covered: Number(lexical.toFixed(2)),
      semanticSim: semantic,
      suspect,
      method: useSemantic ? 'semantic' : 'lexical-fallback'
    });
    if (suspect) {
      writeSuspect({
        id: it.id,
        covered: Number(lexical.toFixed(2)),
        semanticSim: semantic,
        method: useSemantic ? 'semantic' : 'lexical-fallback',
        model: useSemantic ? cfg.model : null,
        reason: useSemantic ? 'semantic-and-lexical-not-grounded' : 'embedding-unavailable-lexical-only'
      });
    }
  }
  return {
    ok: true, checked: results.length,
    suspects: results.filter((r) => r.suspect), results,
    method: useSemantic ? 'semantic' : 'lexical-fallback',
    model: useSemantic ? cfg.model : null,
    degraded: !useSemantic,
    sentences: sentences.length,
    usage: res?.usage || null
  };
}

// ── 写入 ────────────────────────────────────────────────────
