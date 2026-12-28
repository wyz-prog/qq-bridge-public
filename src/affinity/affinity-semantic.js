// 好感度语义判定（2026-11-26）——「向量打底 + LLM 兜底」
//
// 为什么做这个：词表判定在真实群聊里错得离谱。2026-11-26 实测 1858 条真实语料，
// 词表判出的「攻击」绝大多数是玩梗、昵称称呼、讲技术——也就是说**词表只能当召回器，
// 定罪必须靠语义**（这与 roast-lib 文件头「召回宽松、定罪交给有上下文的模型」同一哲学）。
//
// 三层结构（按成本从低到高）：
//   ① 硬信号：脏话/明确呼名 → 直接判，不花向量（由调用方先过词表）
//   ② 向量近邻：把「最近 1~2 条上下文 + 本条」向量化，与标注样例库比余弦相似度 →
//      高置信按最近邻标签判（零生成成本，一次 embeddings 调用）
//   ③ 灰区（相似度不够 / 前两名咬得太紧 / 命中硬信号但语义像玩笑）→ 交 LLM 定罪
//      （CA-CoT 风格：先问「有没有伪装/是不是在说自己/对象是谁」，再下结论）
//
// 两条硬规矩：
//   · **默认影子模式**：只记录不改账。切生效必须先过 scripts/verify-affinity-judge.mjs。
//   · **宁可漏记不可误记**：灰区判不出来就不记账（项目一贯口径——误扣一次分，比漏扣十次都伤）。
//
// 成本：embeddings 每次约 0.02 元/千 token 量级（text-embedding-v4），一条消息一次调用；
// LLM 兜底只在灰区触发（按真实语料估计 <10% 的消息）。

import { bailianChat, bailianEmbed, cosine } from '../bailian-api.js';

export const SEMANTIC_DEFAULTS = Object.freeze({
  enabled: false,        // 总开关（默认关，接线后由 verify 门禁决定何时开）
  shadow: true,          // 影子模式：只记录不改账
  topK: 5,               // 近邻投票取几个
  minSim: 0.72,          // 近邻相似度下限：低于此进灰区
  minMargin: 0.04,       // 前两名标签的相似度差下限：太小说明分不清，进灰区
  embedModel: 'text-embedding-v4',
  dimensions: 1024,
  llmEnabled: true,      // 灰区是否交 LLM
  llmModel: 'qwen-plus',
  llmTimeoutMs: 20000,
  // 2026-11-26：maxTokens 300 对 deepseek-v4.1-flash 不够——它是推理模型，
  // reasoning_tokens 常吃掉 175+ token，正文偶发为空（实测判不出来变 null）。
  llmMaxTokens: 800,
  maxContextChars: 160,  // 每条上下文截断长度
  maxSamplesPerLabel: 40 // 样例库每类上限，防止索引无限膨胀
});

export function resolveSemanticConfig(cfg) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.affinitySemantic) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== undefined ? !!raw.enabled : SEMANTIC_DEFAULTS.enabled,
    shadow: raw.shadow !== undefined ? !!raw.shadow : SEMANTIC_DEFAULTS.shadow,
    topK: num(raw.topK, SEMANTIC_DEFAULTS.topK, 1, 20),
    minSim: num(raw.minSim, SEMANTIC_DEFAULTS.minSim, 0, 1),
    minMargin: num(raw.minMargin, SEMANTIC_DEFAULTS.minMargin, 0, 0.5),
    embedModel: String(raw.embedModel || SEMANTIC_DEFAULTS.embedModel),
    dimensions: num(raw.dimensions, SEMANTIC_DEFAULTS.dimensions, 64, 2048),
    llmEnabled: raw.llmEnabled !== undefined ? !!raw.llmEnabled : SEMANTIC_DEFAULTS.llmEnabled,
    llmModel: String(raw.llmModel || SEMANTIC_DEFAULTS.llmModel),
    llmTimeoutMs: num(raw.llmTimeoutMs, SEMANTIC_DEFAULTS.llmTimeoutMs, 1000, 120000),
    llmMaxTokens: num(raw.llmMaxTokens, SEMANTIC_DEFAULTS.llmMaxTokens, 100, 4000),
    maxContextChars: num(raw.maxContextChars, SEMANTIC_DEFAULTS.maxContextChars, 0, 1000),
    maxSamplesPerLabel: num(raw.maxSamplesPerLabel, SEMANTIC_DEFAULTS.maxSamplesPerLabel, 4, 500)
  };
}

/** 判定输入：上下文 + 本条。上下文是必须的——「他/她/这」脱离上文判不了。 */
export function buildJudgeInput(text, prev = [], maxCtx = 160) {
  const t = String(text || '').trim();
  if (!prev || !prev.length || maxCtx <= 0) return t;
  const ctx = prev.slice(-2).map((p) => String(p?.text || '').slice(0, maxCtx)).filter(Boolean);
  if (!ctx.length) return t;
  return ctx.join(' / ') + '\n→ ' + t;
}

const LLM_SYSTEM = [
  '你是中文群聊语境判定员。判断对方这句话对「机器人小吉（小鲸鱼/大肥鱼）」意味着什么。',
  '只输出 JSON：{"label":"...","target":"...","reason":"一句话"}',
  'label 只能取：attack（真骂她）/ praise（夸谢道歉）/ playful（玩笑玩梗斗嘴，不是骂）/ self（说自己）/ other（说别人说事讲技术）/ neutral（无关）',
  'target 只能取：her / others / self / none',
  '要点：群里「大肥鱼/小鲸鱼/本鲸」是昵称，出现不代表在骂；「煮粥/锅/碗」接梗互损属 playful；讲技术属 other；只有明确贬损她本人才是 attack。'
].join('\n');

export function createAffinitySemanticJudge({ index = null, config = {}, log = () => {} } = {}) {
  const scfg = { ...SEMANTIC_DEFAULTS, ...(config || {}) };
  const samples = Array.isArray(index?.samples) ? index.samples : [];
  const vecCache = new Map();

  async function embedOne(text) {
    const key = String(text || '');
    if (!key) return null;
    const hit = vecCache.get(key);
    if (hit) return hit;
    const res = await bailianEmbed({
      model: scfg.embedModel,
      input: [key],
      dimensions: scfg.dimensions,
      timeoutMs: 30000,
      log
    });
    const v = res?.vectors?.[0] || null;
    if (v) vecCache.set(key, v);
    return v;
  }

  /** kNN 近邻投票：按标签取最大相似度，再比前两名的差距。 */
  function vote(vector) {
    if (!vector || !samples.length) return null;
    const byLabel = new Map();
    const top = [];
    for (const s of samples) {
      const sim = cosine(vector, s.vector);
      if (!Number.isFinite(sim)) continue;
      top.push({ id: s.id, label: s.label, target: s.target, text: s.text, sim });
      const cur = byLabel.get(s.label);
      if (cur === undefined || sim > cur.sim) byLabel.set(s.label, { label: s.label, target: s.target, sim, id: s.id, text: s.text });
    }
    if (!top.length) return null;
    top.sort((a, b) => b.sim - a.sim);
    const ranked = Array.from(byLabel.values()).sort((a, b) => b.sim - a.sim);
    const best = ranked[0];
    const second = ranked[1] || { sim: 0 };
    return {
      label: best.label,
      target: best.target,
      sim: best.sim,
      margin: best.sim - second.sim,
      nearest: top.slice(0, scfg.topK).map((t) => ({ id: t.id, label: t.label, sim: Number(t.sim.toFixed(4)), text: String(t.text || '').slice(0, 60) }))
    };
  }

  async function llmJudge(input) {
    if (!scfg.llmEnabled) return null;
    const res = await bailianChat({
      model: scfg.llmModel,
      system: LLM_SYSTEM,
      prompt: '判定这句话：\n' + input,
      maxTokens: scfg.llmMaxTokens,
      temperature: 0,
      timeoutMs: scfg.llmTimeoutMs,
      log
    });
    if (!res) return null;
    const text = String(res.text || '');
    const a = text.indexOf('{');
    const b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try {
      const j = JSON.parse(text.slice(a, b + 1));
      if (!j || typeof j.label !== 'string') return null;
      return { label: j.label, target: String(j.target || 'none'), reason: String(j.reason || '') };
    } catch { return null; }
  }

  return {
    get config() { return { ...scfg }; },
    get sampleCount() { return samples.length; },
    get cacheSize() { return vecCache.size; },
    /** 语义判定。返回 {label,target,method,confidence,reason,nearest}；判不出来 label=null。 */
    async judge(text, { prev = [] } = {}) {
      if (!scfg.enabled) return { label: null, method: 'off' };
      const input = buildJudgeInput(text, prev, scfg.maxContextChars);
      const vec = await embedOne(input);
      if (!vec) {
        // 向量不可用 → 直接交 LLM（不猜）
        const llm = await llmJudge(input);
        return llm ? { ...llm, method: 'llm', confidence: 0.6 } : { label: null, method: 'skip' };
      }
      const v = vote(vec);
      if (!v) return { label: null, method: 'skip' };
      if (v.sim >= scfg.minSim && v.margin >= scfg.minMargin) {
        return { label: v.label, target: v.target, method: 'vector', confidence: Number(v.sim.toFixed(4)), nearest: v.nearest };
      }
      const llm = await llmJudge(input);
      if (llm) return { ...llm, method: 'llm+vector', confidence: 0.7, nearest: v.nearest };
      // 灰区判不出来 → 不记账（宁可漏记不可误记）
      return { label: null, method: 'gray-skip', nearest: v.nearest, sim: v.sim, margin: v.margin };
    },
    /** 批量向量化（建样例库用）。 */
    async embedBatch(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += 10) {
        const chunk = texts.slice(i, i + 10);
        const res = await bailianEmbed({ model: scfg.embedModel, input: chunk, dimensions: scfg.dimensions, timeoutMs: 60000, log });
        for (const v of res?.vectors || []) out.push(v);
      }
      return out;
    }
  };
}
// 见 ADR-0060：注释式准入 minSim 0.1→0.3（拒答 80%→90%）。