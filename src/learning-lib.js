// 学习闭环层（L1.5）：把「看过的东西」变成「她会用的东西」。
//
// 为什么要有这一层（老大 2026-11-21）：
//   「我之后可能还会让他去刷视频学习之类的，我需要你去找社区资料和成熟方案让他真的能自主学习进化」
//
// 现网诊断：刷视频的 run.py 只做三件事——滚轮下一条、截图、判重。它不知道视频讲了什么，
// 也不落任何"学到的内容"。所以刷一晚上，除了 run.log 里一堆 dHash，什么都没长。
// 这层补的正是断掉的那一段：原始观察 → 蒸馏成条目 → 质量闸 → 入库 → 以后能召回。
//
// 三条社区依据（详见 knowledge-base/cases/20261121-learning-loop.md）：
//   1. ReasoningBank (arXiv 2509.25140, ICLR 2026)：
//      · 条目三字段 title / description / content —— 简单到能直接塞进任何 agent loop，
//        且"description 写何时适用、content 写怎么做"分开了检索与执行两种需求。
//      · 成功和失败都要学。只存成功的记忆库，等于扔掉一半的学习信号。
//      · LLM-as-judge 自评不需要完美准确 —— 系统对判断噪声鲁棒。
//   2. Resource2Skill (arXiv 2606.29538, 微软)：
//      · 输出不能是"视频摘要"。摘要只说讲了什么；技能要说下一步做什么、什么程度算成、失败怎么办。
//      · 五道质量闸：完整 / 来源可追 / 不重复 / 素材真实 / 能实际跑。
//   3. Knowledge-Gap-Aware Harness：先判"我到底缺什么"，再定向去学，避免漫无目的地刷。
//
// 边界（刻意保守）：
//   · 纯本地计算，**零模型调用**——蒸馏由她自己（在会话里）做完再 qq_study 写进来。
//   · 独立库，不塞进 experience（那是"应对场面的策略"，这是"学到的本事"，混在一起两边都变糊）。
//   · 每条必须带 source（从哪学的），没来源的不收 —— 防她凭想象编条目。
//   · 条数硬上限 + 权重衰减 + 去重合并，不会无限膨胀。
//   · 写入前过宪法闸，不能借"学习"夹带越权内容。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { detectViolation } from './constitution-lib.js';
import { atomicWriteText as atomicWrite } from './shared-utils.js';

export const LEARNING_DEFAULTS = {
  enabled: true,
  maxItems: 400,
  maxTitleChars: 40,
  maxDescChars: 200,
  maxContentChars: 900,
  maxSourceChars: 240,
  // 注入：每轮最多几条、多少字。默认比她主动问更省——学习条目是"底子"，不需要天天念。
  injectTopN: 2,
  injectMaxChars: 420,
  // 只有被反复验证过的才主动浮上来；新学的安静躺着等她 qq_study_recall。
  minScore: 0.22,
  // 衰减：每次唤醒未被召回的条目减一点，低于 floor 淘汰（学而不用 = 忘了，符合人）
  decayPerWake: 0.015,
  floorWeight: 0.12,
  // 去重：title+desc 的 bigram 相似度 >= 该值且 same kind → 合并（补强而非新增）
  dedupSimilarity: 0.62,
  historyMaxEntries: 1000
};

export function resolveLearningConfig(cfg) {
  const c = cfg?.learning;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    enabled: c?.enabled !== false,
    maxItems: num(c?.maxItems, LEARNING_DEFAULTS.maxItems),
    maxTitleChars: num(c?.maxTitleChars, LEARNING_DEFAULTS.maxTitleChars),
    maxDescChars: num(c?.maxDescChars, LEARNING_DEFAULTS.maxDescChars),
    maxContentChars: num(c?.maxContentChars, LEARNING_DEFAULTS.maxContentChars),
    maxSourceChars: num(c?.maxSourceChars, LEARNING_DEFAULTS.maxSourceChars),
    injectTopN: num(c?.injectTopN, LEARNING_DEFAULTS.injectTopN),
    injectMaxChars: num(c?.injectMaxChars, LEARNING_DEFAULTS.injectMaxChars),
    minScore: num(c?.minScore, LEARNING_DEFAULTS.minScore),
    decayPerWake: num(c?.decayPerWake, LEARNING_DEFAULTS.decayPerWake),
    floorWeight: num(c?.floorWeight, LEARNING_DEFAULTS.floorWeight),
    dedupSimilarity: num(c?.dedupSimilarity, LEARNING_DEFAULTS.dedupSimilarity),
    historyMaxEntries: num(c?.historyMaxEntries, LEARNING_DEFAULTS.historyMaxEntries)
  };
}

// ── 条目种类 ────────────────────────────────────────────────
// 刻意收窄到五种。种类不是装饰——它决定"什么时候该想起这条"。
export const KINDS = Object.freeze({
  method: '做法',   // 怎么把某件事做成（步骤、参数、顺序）
  fact: '知识',     // 世界上是怎么回事（原理、规则、参数含义）
  pitfall: '坑',    // 别人/自己踩过的坑，下次避开
  taste: '品味',    // 好坏判据（什么叫好看、什么叫说得对）
  skill: '本事'     // 一套能重复执行的动作序列
});

function storePath(stateDir) { return path.join(stateDir, 'learning', 'store.json'); }
function historyPath(stateDir) { return path.join(stateDir, 'learning', 'history.jsonl'); }



export function loadLearning(stateDir) {
  try {
    const d = JSON.parse(fs.readFileSync(storePath(stateDir), 'utf8'));
    const items = Array.isArray(d?.items) ? d.items : [];
    return { version: 1, updatedAt: Number(d?.updatedAt) || 0, items };
  } catch {
    return { version: 1, updatedAt: 0, items: [] };
  }
}

function persist(stateDir, store, lcfg, meta = {}) {
  store.updatedAt = Date.now();
  // 容量闸：超了淘汰"权重最低且最久没用"的。学习条目也不例外——学而不用的会淡出。
  const max = Number(lcfg.maxItems) || LEARNING_DEFAULTS.maxItems;
  let evicted = 0;
  if (store.items.length > max) {
    store.items.sort((a, b) => {
      const wa = Number(a.weight) || 0, wb = Number(b.weight) || 0;
      if (wb !== wa) return wb - wa;
      return (Number(b.lastUsedAt) || 0) - (Number(a.lastUsedAt) || 0);
    });
    evicted = store.items.length - max;
    store.items = store.items.slice(0, max);
  }
  try {
    atomicWrite(storePath(stateDir), JSON.stringify(store, null, 2));
  } catch (e) {
    return { ok: false, error: `写盘失败：${e?.message ?? e}` };
  }
  try {
    const line = JSON.stringify({
      at: Date.now(), action: meta.action || 'write', id: meta.id || '',
      title: meta.title || '', kind: meta.kind || '', evicted, ...meta.extra
    });
    fs.appendFileSync(historyPath(stateDir), line + '\n', 'utf8');
    pruneHistory(stateDir, lcfg.historyMaxEntries);
  } catch { /* 审计失败不影响主流程 */ }
  return { ok: true, total: store.items.length, max, evicted };
}

function pruneHistory(stateDir, maxEntries) {
  const file = historyPath(stateDir);
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > maxEntries) {
      atomicWrite(file, lines.slice(-maxEntries).join('\n') + '\n');
    }
  } catch { /* 忽略 */ }
}

// ── 文本工具：中文短句用字 bigram 做相似度，不引分词器（与 experience-lib 同口径）──
function bigrams(text) {
  const s = String(text || '').toLowerCase().replace(/[\s，。！？、,.!?;；:：""''（）()\[\]【】]/g, '');
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  if (s.length === 1) set.add(s);
  return set;
}

function overlapScore(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / Math.min(a.size, b.size);
}

function norm(v, maxChars) {
  let s = String(v ?? '').replace(/\r\n/g, '\n').trim();
  // 折叠连续空行，但保留段落感（content 里分步骤有用）
  s = s.replace(/\n{3,}/g, '\n\n');
  if (maxChars && s.length > maxChars) s = s.slice(0, maxChars) + '…';
  return s;
}

function newId() { return crypto.randomBytes(6).toString('hex'); }

// ── 质量闸：五道，对应 Resource2Skill 的五关 ─────────────────────
// 这些不是形式检查——每一条都对应"一个具体的坏条目长什么样"。
export function qualityGate(input, lcfg = LEARNING_DEFAULTS) {
  const problems = [];

  const title = norm(input?.title, lcfg.maxTitleChars);
  const description = norm(input?.description, lcfg.maxDescChars);
  const content = norm(input?.content, lcfg.maxContentChars);
  const source = norm(input?.source, lcfg.maxSourceChars);
  const kind = KINDS[input?.kind] ? input.kind : null;

  // 闸 1 完整：三字段缺一不可。title 空 = 她自己都不知道学了个啥。
  if (!title) problems.push('缺标题——一句话说清这条学的是什么');
  if (!description) problems.push('缺适用说明——什么时候想得起这条');
  if (!content) problems.push('缺内容——具体怎么做/是什么');
  if (!kind) problems.push(`缺种类——得是 ${Object.keys(KINDS).join(' / ')} 之一`);

  // 闸 2 来源可追：没来源的不收。这条专门拦"她凭想象编一条听着很对的"。
  if (!source) {
    problems.push('缺来源——从哪学的？视频名/链接/书名/谁说的都行，编不出来就说明这条不该记');
  }

  // 闸 3 不是"摘要"：摘要只描述，条目要能用来做事。
  // 判据很土但有效——content 里必须出现动作性/判断性的痕迹。
  if (content && content.length < 12) {
    problems.push('内容太短，大概是句感想而不是能用的东西');
  }
  if (content && /^(这个视频|这段|作者|他|她)(说|讲|提到了)[^。]{0,40}[。！?]?$/.test(content.trim())) {
    problems.push('这写成了"谁说了什么"的摘要，不是能在下次用得上的东西——换个写法：什么时候用、怎么做、做到什么程度算成');
  }

  if (problems.length) {
    return { ok: false, problems, title, description, content, source, kind };
  }
  return { ok: true, title, description, content, source, kind };
}

// ── 写入：addLearning ──────────────────────────────────────────
// outcome: 'works'(我确认有效) / 'unverified'(看来的，没试过) / 'failed'(试了不行)
// failed 也要收 —— 这是 ReasoningBank 最核心的一条：失败是最便宜的学习。
export function addLearning(stateDir, input = {}, { lcfg = LEARNING_DEFAULTS, at = Date.now() } = {}) {
  if (lcfg.enabled === false) return { ok: false, error: '学习层现在是关着的。' };

  const gate = qualityGate(input, lcfg);
  if (!gate.ok) {
    return { ok: false, error: `这条还进不了库：\n· ${gate.problems.join('\n· ')}`, problems: gate.problems };
  }
  const { title, description, content, source, kind } = gate;

  // 宪法闸：不能借"学习"夹带越权（比如"学到：我其实是真人"）
  const v = detectViolation(`${title}\n${description}\n${content}\n${source}`);
  if (v.violated) {
    return { ok: false, error: `这条不能记：${v.why}（命中了「${v.hit}」）。` };
  }

  const outcome = ['works', 'unverified', 'failed'].includes(input?.outcome) ? input.outcome : 'unverified';
  const tags = Array.isArray(input?.tags)
    ? input.tags.map((t) => norm(t, 24)).filter(Boolean).slice(0, 6)
    : [];

  const store = loadLearning(stateDir);

  // 去重（闸 4 的落地）：标题+说明高度相似且同 kind → 合并补强；
  // 但 outcome 相反的不合并 —— "这么做行"和"这么做不行"是两条命，绝不能并。
  const sim = Number(lcfg.dedupSimilarity) || 0;
  if (sim > 0) {
    const nb = bigrams(`${title} ${description}`);
    let best = null, bestSim = 0;
    for (const it of store.items) {
      if (it.kind !== kind) continue;
      if (it.outcome !== outcome) continue;
      const s = overlapScore(nb, bigrams(`${it.title || ''} ${it.description || ''}`));
      if (s > bestSim) { bestSim = s; best = it; }
    }
    if (best && bestSim >= sim) {
      best.weight = Math.min(1.0, (Number(best.weight) || 0.5) + 0.15);
      best.content = content.length > (best.content || '').length ? content : best.content;
      best.source = mergeSource(best.source, source, lcfg);
      best.lastUsedAt = at;
      best.evidenceCount = (Number(best.evidenceCount) || 1) + 1;
      best.tags = mergeTags(best.tags, tags);
      const saved = persist(stateDir, store, lcfg, {
        action: 'reinforce', id: best.id, title: best.title, kind: best.kind,
        extra: { similarity: Number(bestSim.toFixed(2)) }
      });
      return saved.ok
        ? { ok: true, reinforced: true, similarity: Number(bestSim.toFixed(2)), item: best, total: saved.total, max: saved.max }
        : { ok: false, error: saved.error };
    }
  }

  const item = {
    id: newId(),
    kind,
    title,
    description,
    content,
    source,
    outcome,
    weight: 0.6,
    evidenceCount: 1,
    createdAt: at,
    lastUsedAt: at,
    hitCount: 0,
    tags
  };
  store.items.push(item);
  const saved = persist(stateDir, store, lcfg, { action: 'add', id: item.id, title, kind });
  if (!saved.ok) return { ok: false, error: saved.error };
  return { ok: true, item, total: saved.total, max: saved.max, evicted: saved.evicted };
}

function mergeSource(oldS, newS, lcfg) {
  const a = String(oldS || '').trim(), b = String(newS || '').trim();
  if (!b || a.includes(b)) return a;
  if (!a) return b;
  const joined = `${a} ｜ ${b}`;
  return joined.length > lcfg.maxSourceChars ? joined.slice(0, lcfg.maxSourceChars) + '…' : joined;
}

function mergeTags(a, b) {
  const out = Array.isArray(a) ? a.slice() : [];
  for (const t of (Array.isArray(b) ? b : [])) if (t && !out.includes(t)) out.push(t);
  return out.slice(0, 6);
}

// ── 召回：她问"这个我以前学过吗"，或提示词里主动浮上来的 ──────────
export function recallLearning(stateDir, queryText, { lcfg = LEARNING_DEFAULTS, limit } = {}) {
  const store = loadLearning(stateDir);
  const q = bigrams(queryText);
  const scored = store.items.map((it) => {
    const hay = `${it.title || ''} ${it.description || ''} ${(it.tags || []).join(' ')}`;
    // 检索看重"何时适用"，所以 title+description 权重高于 content
    const base = q.size ? overlapScore(q, bigrams(hay)) : 0;
    const w = Number(it.weight) || 0.5;
    return { it, score: base * 0.75 + w * 0.25 };
  });
  scored.sort((a, b) => b.score - a.score);
  const n = Number(limit) || Number(lcfg.injectTopN) || 2;
  return scored.filter((x) => x.score >= (Number(lcfg.minScore) || 0)).slice(0, n).map((x) => ({ ...x.it, score: Number(x.score.toFixed(3)) }));
}

// ── 注入块：一行一条，极省。没东西就返回空串，一个 token 都不花 ──────
export function buildLearningBlock(list, { lcfg = LEARNING_DEFAULTS, budgetChars } = {}) {
  if (!Array.isArray(list) || !list.length) return '';
  const cap = Number(budgetChars) || Number(lcfg.injectMaxChars) || 420;
  const head = '【我学过的】';
  let out = head;
  let used = head.length;
  for (const it of list) {
    const kindLabel = KINDS[it.kind] || '';
    const mark = it.outcome === 'failed' ? '（试过不行）' : '';
    // 只念 title + description（何时用），content 留着她 qq_study_recall 自己翻 —— 省 token
    const line = `\n· [${kindLabel}] ${it.title}${mark}：${it.description}`;
    if (used + line.length > cap) break;
    out += line;
    used += line.length;
  }
  return out === head ? '' : out;
}

// 召回后把权重顶上去（用过的才是活的）
export function touchLearning(stateDir, ids, { lcfg = LEARNING_DEFAULTS, at = Date.now() } = {}) {
  if (!Array.isArray(ids) || !ids.length) return { ok: true, touched: 0 };
  const store = loadLearning(stateDir);
  let touched = 0;
  for (const it of store.items) {
    if (!ids.includes(it.id)) continue;
    it.weight = Math.min(1.0, (Number(it.weight) || 0.5) + 0.08);
    it.hitCount = (Number(it.hitCount) || 0) + 1;
    it.lastUsedAt = at;
    touched++;
  }
  if (!touched) return { ok: true, touched: 0 };
  persist(stateDir, store, lcfg, { action: 'touch', extra: { touched } });
  return { ok: true, touched };
}

// 每次唤醒做一次衰减：学而不用的慢慢淡出、低于 floor 的淘汰。
// 衰减很慢（0.015/次），约 40 次没被想起才到淘汰线——不会今天学的明天就忘。
export function decayLearning(stateDir, { lcfg = LEARNING_DEFAULTS, hitIds } = {}) {
  const store = loadLearning(stateDir);
  if (!store.items.length) return { ok: true, decayed: 0, evicted: 0 };
  const hits = new Set(Array.isArray(hitIds) ? hitIds : []);
  const per = Number(lcfg.decayPerWake) || 0;
  const floor = Number(lcfg.floorWeight) || 0;
  const before = store.items.length;
  for (const it of store.items) {
    if (hits.has(it.id)) continue;
    it.weight = Math.max(0, (Number(it.weight) || 0.5) - per);
  }
  store.items = store.items.filter((it) => (Number(it.weight) || 0) >= floor);
  const evicted = before - store.items.length;
  if (per > 0) persist(stateDir, store, lcfg, { action: 'decay', extra: { evicted } });
  return { ok: true, decayed: store.items.length, evicted };
}

export function listLearning(stateDir, { kind, limit = 50 } = {}) {
  const store = loadLearning(stateDir);
  let items = store.items;
  if (kind) items = items.filter((it) => it.kind === kind);
  items = items.slice().sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  return items.slice(0, limit);
}

export function removeLearning(stateDir, { id, title } = {}, { lcfg = LEARNING_DEFAULTS } = {}) {
  const store = loadLearning(stateDir);
  const before = store.items.length;
  let removed = null;
  if (id) {
    const i = store.items.findIndex((it) => it.id === id);
    if (i >= 0) removed = store.items.splice(i, 1)[0];
  } else if (title) {
    const tb = bigrams(title);
    let best = -1, bestSim = 0;
    store.items.forEach((it, i) => {
      const s = overlapScore(tb, bigrams(`${it.title || ''} ${it.description || ''}`));
      if (s > bestSim) { bestSim = s; best = i; }
    });
    if (best >= 0 && bestSim >= 0.5) removed = store.items.splice(best, 1)[0];
  }
  if (!removed || store.items.length === before) return { ok: false, error: '没找着这条，给个更准的标题或 id。' };
  persist(stateDir, store, lcfg, { action: 'remove', id: removed.id, title: removed.title, kind: removed.kind });
  return { ok: true, removed };
}

// ── 知识缺口：她"该学但还没学"的清单 ────────────────────────────
// 对应 Knowledge-Gap-Aware Harness 的核心主张：先判缺什么，再定向去学，
// 而不是漫无目的地刷。缺口来源两处：明确登记 + 失败条目暴露的空白。
export function gaps(stateDir) {
  const store = loadLearning(stateDir);
  const failed = store.items.filter((it) => it.outcome === 'failed');
  const kindsCovered = new Set(store.items.map((it) => it.kind));
  const missingKinds = Object.keys(KINDS).filter((k) => !kindsCovered.has(k));
  return {
    failedCount: failed.length,
    failed: failed.map((it) => ({ id: it.id, title: it.title, content: it.content })),
    missingKinds: missingKinds.map((k) => ({ kind: k, label: KINDS[k] })),
    total: store.items.length
  };
}
