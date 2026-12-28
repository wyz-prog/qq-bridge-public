// T1 体验层只读投影：从审计链 + 人生线 + 睡眠洞察 + 感知种子 + 人格构建 view/*.json。
// T4 追加：权重变化解释卡，来自 T3 episodic.jsonl 的真实 δ，每条点回 ep-<hash8>。
// 铁律：藏的是打扰不是证据——本模块只读，绝不写/删/改 audit.jsonl。
// 体验层"隐藏一条"= 前端过滤投影，不删审计行。坏文件容错，不抛错。
import fs from 'node:fs';
import path from 'node:path';
import { listDeltas } from './autonomous-interest-lib.js';
// 2026-12-08 生活弧线：体验层只读展示，弧线本身由 arc-lib 从真实经历派生。
import { readArcs } from './autonomous-arc-lib.js';
import { softenLocalPaths } from '../sensitive.js';
import { readResourceSnapshot, buildResourceView } from './autonomous-resource-lib.js';
// 阶段 2（2026-12-06）：独处这一侧的「读者」是 view 投影（给人看的控制台时间线），
// 不是对话 prompt。用同一份 buildRuntimeStateBlock 渲染「此刻的她」，与 QQ/家/微信同源。
import { buildRuntimeStateBlock } from '../dsh/dsh-our-memory.js';
import { describeHerState } from '../her-state-contract.js';

export const VIEW_DEFAULTS = Object.freeze({
  enabled: true,
  maxTimeline: 200,
  maxMemory: 120,
  maxPathChars: 80,
  maxReasonChars: 200,
  maxWeightCards: 60,
  // 2026-12-11：REST（她选择歇）默认不刷时间线——审计照样记，只是不在体验层刷屏。
  // 用户原话「她想休息就记一大片 REST，像被赶着」。藏的是打扰不是证据：showRest=true 可看回。
  showRest: false
});

// 体验层可见的审计事件白名单（其余噪声不进时间线）。
const TIMELINE_EVENTS = new Set(['DECIDE', 'EXECUTE', 'DENY', 'FREEZE', 'UNFREEZE', 'FREEZE_BLOCK', 'REST', 'HOMECOMING', 'EXEC_FAILED', 'PAUSE_BATTERY', 'PAUSE_LOAD']);

export function resolveViewConfig(cfg = {}) {
  const raw = cfg?.autonomous?.view;
  if (raw === false) return { ...VIEW_DEFAULTS, enabled: false };
  const v = raw && typeof raw === 'object' ? raw : {};
  const clamp = (val, def, min, max) => Number.isFinite(val) ? Math.min(max, Math.max(min, Math.floor(val))) : def;
  return {
    enabled: v.enabled !== false,
    // 默认值同时是有界上限：体验层不允许配置放大到无界。
    maxTimeline: clamp(v.maxTimeline, VIEW_DEFAULTS.maxTimeline, 1, VIEW_DEFAULTS.maxTimeline),
    maxMemory: clamp(v.maxMemory, VIEW_DEFAULTS.maxMemory, 1, VIEW_DEFAULTS.maxMemory),
    maxPathChars: clamp(v.maxPathChars, VIEW_DEFAULTS.maxPathChars, 8, VIEW_DEFAULTS.maxPathChars),
    maxReasonChars: clamp(v.maxReasonChars, VIEW_DEFAULTS.maxReasonChars, 20, VIEW_DEFAULTS.maxReasonChars),
    maxWeightCards: clamp(v.maxWeightCards, VIEW_DEFAULTS.maxWeightCards, 1, VIEW_DEFAULTS.maxWeightCards),
    showRest: v.showRest === true
  };
}

export function viewFilePath(stateDir, name) {
  return path.join(stateDir, 'view', `${name}.json`);
}

function safeJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return fallback; }
}

function clip(s, max) {
  const t = String(s ?? '');
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

// 投影去重（2026-12-06）：同一段话可能同时躺在洞察/感知种子/经历里，
// 四类来源直接 push 会在「它的一天」和「他记住了什么」里各显示两遍。
// 按归一化文本去重，保留信息更全的那条（history 多、有 evidence、时间早），
// 并把被丢弃条目的 history 并进来——去重不能丢修正留痕。
function normText(s) {
  return String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}
// 子串去重门槛：太短的句子（如「我愣了一下。」）可能是任何长句的片段，
// 按子串合并会误吞独立经历。只有归一化后 ≥12 字的片段才参与包含判定。
const SUBSTRING_MIN_CHARS = 12;
// 判断 a 是否被 b 包含（语义重复：短文本整条躺在长文本里）。
function isSubsumed(a, b) {
  if (!a || !b || a === b) return false;
  if (a.length < SUBSTRING_MIN_CHARS) return false;   // 短句不吞
  return b.includes(a);
}
// 语义近似：同一件事的 insight 精炼版与 episode 原话措辞不同，子串匹配漏掉。
// 用 bigram Jaccard 判定，阈值 0.5（实测真实数据近似对 0.526~0.7，0.45 以下无断崖）。
// 只对 ≥12 字文本生效——短句的 bigram 集合太小，相似度会虚高误伤。
const SIMILARITY_THRESHOLD = 0.5;
function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}
function isSimilar(a, b) {
  if (!a || !b || a.length < SUBSTRING_MIN_CHARS || b.length < SUBSTRING_MIN_CHARS) return false;
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter) >= SIMILARITY_THRESHOLD;
}
function dedupeMemory(cards) {
  const kept = [];
  const score = (x) => (Array.isArray(x.history) ? x.history.length : 0)
    + (x.evidence ? 1 : 0)
    + (x.createdAt && Date.parse(x.createdAt) ? 0 : 0);
  const mergeHistory = (keep, drop) => {
    const seen = new Set((keep.history || []).map((h) => `${h?.reason}|${h?.at}`));
    for (const h of (drop.history || [])) {
      const k = `${h?.reason}|${h?.at}`;
      if (!seen.has(k)) { (keep.history = keep.history || []).push(h); seen.add(k); }
    }
  };
  const absorb = (keep, drop) => {
    mergeHistory(keep, drop);
    if (!keep.evidence && drop.evidence) keep.evidence = drop.evidence;
  };
  for (const card of cards) {
    const key = normText(card.text);
    // 找是否被已有条目包含 / 是否包含已有条目。
    let merged = false;
    for (let i = 0; i < kept.length; i++) {
      const prevKey = normText(kept[i].text);
      if (key === prevKey || isSubsumed(key, prevKey) || isSubsumed(prevKey, key)
        || isSimilar(key, prevKey)) {
        // 保留信息更全的（history 多 / 有 evidence / 文本更长）。
        const keep = score(card) > score(kept[i]) ? card : kept[i];
        const drop = keep === card ? kept[i] : card;
        absorb(keep, drop);
        kept[i] = keep;
        merged = true;
        break;
      }
    }
    if (!merged) kept.push(card);
  }
  return kept;
}
function dedupeTimeline(rows, keyOf) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = keyOf(r);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
// 时间线合并：同一件事（同 event+module+reason+theme）反复发生只显示一条，
// 带真实 occurrences 计数——重复的「空闲做小事」不再刷屏，但次数不丢。
// theme 参与分组：权重驱动已让行为按主题轮转，不同主题的执行必须分条，否则
// 时间线只剩清一色同一句 reason，用户看不到「他到底干了啥」。
// 保留最新一次（rows 已按倒序，第一条即最新）的 seq/at/target，前端点回源仍指最新。
function mergeTimeline(rows) {
  const byKey = new Map();
  const keyOf = (r) => [String(r.event), String(r.module ?? ''), normText(r.detail?.reason), normText(r.detail?.theme)].join('|');
  for (const r of rows) {
    const key = keyOf(r);
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, { row: r, count: 1 }); continue; }
    prev.count += 1;
  }
  return [...byKey.values()].map(({ row, count }) => ({ row, count }));
}

// 动作的「可见证据」：只汇总审计 meta 里的结构性数字（窗口数 / 截屏体积与分辨率），
// 不读外部文件、不猜内容；没有可说的就返回空串（宁可少说，不编造）。
function summarizeEvidence(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const parts = [];
  if (Number.isFinite(m.windows)) parts.push(`${m.windows} 个窗口`);
  if (Number.isFinite(m.bytes) && m.screen) {
    parts.push(`截屏 ${Math.max(1, Math.round(m.bytes / 1024))} KB · ${safeViewText(String(m.screen), 24)}`);
  }
  const opened = Array.isArray(m.openedPids) ? m.openedPids.length : 0;
  const closed = Array.isArray(m.closedPids) ? m.closedPids.length : 0;
  if (opened || closed) parts.push(`开 ${opened} / 关 ${closed} 个窗口`);
  return parts.join(' · ');
}

// 只有模型自述的事件（决策 / 执行 / 休息）的原因才算「它的说法」；
// DENY / EXEC_FAILED / FREEZE_BLOCK 的 reason 是系统闸门写的，是事实，不能标成 claim。
const CLAIM_EVENTS = new Set(['DECIDE', 'EXECUTE', 'REST']);

// 审计行 → 时间线事件（倒序、带 reason、白名单路径截断）。
export function buildTimeline(auditRows = [], cfg = VIEW_DEFAULTS) {
  const c = cfg || VIEW_DEFAULTS;
  const rows = Array.isArray(auditRows) ? auditRows : [];
  // 先合并同类项（按 event+module+reason），再脱敏投影；occurrences 是真实次数，不编造。
  // 2026-12-11：REST 默认不进时间线（审计链不动，只是一处投影过滤）；showRest 显式开才显示。
  const visible = rows.filter((r) => r && !r._bad && TIMELINE_EVENTS.has(String(r.event))
    && (c.showRest === true || String(r.event) !== 'REST'));
  return mergeTimeline(visible)
    .sort((a, b) => (b.row.ts ? Date.parse(b.row.ts) : 0) - (a.row.ts ? Date.parse(a.row.ts) : 0))
    .slice(0, c.maxTimeline)
    .map(({ row: r, count }) => {
      const d = r.detail && typeof r.detail === 'object' ? r.detail : {};
      return {
        seq: Number.isInteger(r.seq) ? r.seq : null,
        at: r.ts ? Date.parse(r.ts) : null,
        ts: r.ts ?? null,
        event: String(r.event),
        module: String(r.module ?? ''),
        // T6：原因走既有脱敏口径（T5 已统一），不裸 clip——本地路径不许从投影泄漏。
        reason: d.reason ? safeViewText(d.reason, c.maxReasonChars) : '',
        // 主题单独成列并参与分组：时间线不再是一水儿同一句 reason（行为已按权重轮转）。
        // 走既有脱敏口径，本地路径不泄漏到投影。
        theme: d.theme ? safeViewText(d.theme, c.maxReasonChars) : '',
        // 「到底干了啥」：动作名 + 审计 meta 里的结构性证据（窗口数/截屏体积）。
        // 只透传审计已有的值，不猜内容；前端据此渲染「做了：X（11 个窗口）」。
        action: d.action ? clip(String(d.action), 40) : '',
        evidence: d.meta ? summarizeEvidence(d.meta) : '',
        // 2026-12-14：便签正文首段（执行时随 meta 落审计）。时间线直接给她写了什么，
        // 不必点开原文；仍走脱敏口径，本地路径不出投影。
        preview: d.meta && d.meta.preview ? safeViewText(String(d.meta.preview), c.maxReasonChars) : '',
        error: d.error ? safeViewText(String(d.error), c.maxReasonChars) : '',
        // T6：原因带来源事件与审计 seq，前端可点回源；无原因则是 null，不编造。
        reasonSource: d.reason ? String(r.event) : null,
        reasonSeq: d.reason && Number.isInteger(r.seq) ? r.seq : null,
        target: d.target ? clip(d.target, c.maxPathChars) : '',
        state: d.state ?? '',
        tier: d.tier ?? '',
        // 措辞来源标记：reason 是"它当时的说法"，非事实（系统闸门的原因除外）。
        reasonIsClaim: Boolean(d.reason) && CLAIM_EVENTS.has(String(r.event)),
        // 同类事件真实出现次数（合并后不丢"它做了几次"）。
        occurrences: count
      };
    });
}

// 四类记忆源 → 卡片墙（来源标签 + 证据 + 修正留痕 + 有界）。
export function buildMemoryWall(stateDir, cfg = VIEW_DEFAULTS) {
  const c = cfg || VIEW_DEFAULTS;
  const cards = [];
  const state = stateDir;

  // 睡眠洞察：evidence / history 现成字段。
  const learned = safeJson(path.join(state, 'sleep', 'learned-context.json'), {});
  for (const ins of (Array.isArray(learned.insights) ? learned.insights : [])) {
    if (!ins || typeof ins.text !== 'string') continue;
    cards.push({
      source: 'insight',
      id: ins.id ?? null,
      text: clip(ins.text, c.maxReasonChars),
      evidence: ins.evidence ? clip(ins.evidence, c.maxReasonChars) : '',
      kind: ins.kind ?? '',
      confidence: Number.isFinite(ins.confidence) ? ins.confidence : null,
      at: ins.at ?? null,
      createdAt: ins.at ?? null,
      touchedAt: ins.at ?? null,
      history: Array.isArray(ins.history) ? ins.history.map((h) => ({ reason: h?.reason ?? '', at: h?.at ?? '' })) : []
    });
  }

  // 离线感知种子。
  const seeds = safeJson(path.join(state, 'offline-rollup', 'seeds.json'), {});
  for (const s of (Array.isArray(seeds.seeds) ? seeds.seeds : [])) {
    if (!s || typeof s.text !== 'string') continue;
    cards.push({
      source: 'seed', id: null, text: clip(s.text, c.maxReasonChars),
      evidence: '', kind: String(s.source ?? ''), confidence: null,
      at: s.at ?? null, createdAt: s.at ?? null, touchedAt: s.at ?? null, history: []
    });
  }

  // 人格条目。
  const persona = safeJson(path.join(state, 'persona.json'), {});
  for (const p of (Array.isArray(persona.items) ? persona.items : [])) {
    if (!p || typeof p.text !== 'string') continue;
    cards.push({
      source: 'persona', id: null, text: clip(p.text, c.maxReasonChars),
      evidence: '', kind: 'persona', confidence: null,
      at: p.createdAt ?? null, createdAt: p.createdAt ?? null, touchedAt: p.touchedAt ?? null, history: []
    });
  }

  // 人生线 episode（体验层可观察的"经历"）。
  const life = safeJson(path.join(state, 'life-line', 'store.json'), {});
  for (const ep of (Array.isArray(life.episodes) ? life.episodes : [])) {
    if (!ep || typeof ep.what !== 'string') continue;
    cards.push({
      source: 'episode', id: ep.id ?? null, text: clip(ep.what || ep.title, c.maxReasonChars),
      evidence: '', kind: String(ep.kind ?? ''), confidence: null,
      at: ep.when ?? ep.createdAt ?? null, createdAt: ep.createdAt ?? null,
      touchedAt: ep.createdAt ?? null, history: []
    });
  }

  return dedupeMemory(cards)
    .sort((a, b) => (Date.parse(b.at) || b.at || 0) - (Date.parse(a.at) || a.at || 0))
    .slice(0, c.maxMemory);
}

// 决策原因：只取审计 DECIDE 记录的 reason，不现场编造。
export function buildDecisionReasons(auditRows = []) {
  const rows = Array.isArray(auditRows) ? auditRows : [];
  return dedupeTimeline(rows.filter((r) => r && !r._bad && String(r.event) === 'DECIDE'),
    (r) => [normText(r.detail?.reason), String(r.detail?.tier ?? '')].join('|'))
    .map((r) => ({
      seq: Number.isInteger(r.seq) ? r.seq : null,
      at: r.ts ?? null,
      reason: safeViewText(r.detail?.reason ?? '', VIEW_DEFAULTS.maxReasonChars),
      tier: String(r.detail?.tier ?? ''),
      // 明确标注：这是它当时的说法，不是事实陈述。
      isClaim: true
    }))
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
}

// T5 可观察记忆卡墙：复用 T1 memory 投影，加来源标签 / 首次时间 / 修正次数 / 既有脱敏。
// 隐私铁律：文本、证据、修正留痕一律走项目既有 softenLocalPaths，不另造脱敏逻辑。
// "被触碰次数"没有真实字段，绝不编造——用 history.length 作为可审计的"修正次数"。
const MEMORY_SOURCE_LABELS = Object.freeze({
  insight: '洞察', seed: '感知种子', persona: '人格', episode: '经历'
});

function safeViewText(s, max) {
  try { return clip(softenLocalPaths(s).text, max); } catch { return clip(s, max); }
}

export function buildMemoryCards(stateDir, cfg = {}) {
  const c = resolveViewConfig(cfg);
  return buildMemoryWall(stateDir, c).map((m) => {
    const history = Array.isArray(m.history) ? m.history : [];
    const evidence = m.evidence ? safeViewText(m.evidence, c.maxReasonChars) : '';
    return {
      id: m.id ?? null,
      source: String(m.source ?? ''),
      sourceLabel: MEMORY_SOURCE_LABELS[m.source] ?? String(m.source ?? ''),
      text: safeViewText(m.text ?? '', c.maxReasonChars),
      firstAt: m.createdAt ?? m.at ?? null,
      touchedAt: m.touchedAt ?? null,
      revisions: history.length,
      evidence,
      history: history.map((h) => ({
        reason: safeViewText(h?.reason ?? '', c.maxReasonChars),
        at: h?.at ?? ''
      })),
      expandable: Boolean(evidence || history.length),
      kind: m.kind ?? ''
    };
  }).slice(0, c.maxMemory);
}

// T4 权重变化解释卡：来自 T3 经历账的真实 δ，每张卡点回 ep-<hash8>。
// 数据源只有注入的 listDeltas 结果（默认读 episodic.jsonl）；无源=空，绝不编造。
// 独立防线：坏 ep-id / 非有限数字 / 零 / |δ|>0.5 / 空主题一律不显示。
export function buildWeightCards(stateDir, cfg = {}, deltasImpl = null) {
  const c = resolveViewConfig(cfg);
  let deltas;
  if (Array.isArray(deltasImpl)) deltas = deltasImpl;
  else if (typeof deltasImpl === 'function') {
    try { deltas = deltasImpl(); } catch { deltas = []; }
  } else {
    try {
      // episodic.jsonl 按项目根解析；绝对路径配置由 interest-lib 自己处理。
      deltas = listDeltas(path.dirname(path.resolve(stateDir)), cfg);
    } catch { deltas = []; }
  }
  if (!Array.isArray(deltas)) return [];
  const cards = [];
  for (const d of deltas) {
    if (!d || typeof d !== 'object') continue;
    const episodeId = String(d.episodeId ?? '');
    if (!/^ep-[0-9a-f]{8}$/.test(episodeId)) continue;
    const theme = String(d.theme ?? '').trim();
    if (!theme || theme.length > 80) continue;
    // 严格类型：字符串数字也算脏数据（与 T3 cleanDelta 同口径）。
    if (typeof d.delta !== 'number') continue;
    const delta = d.delta;
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 0.5) continue;
    cards.push({
      episodeId,
      theme,
      delta: Number(delta.toFixed(4)),
      direction: delta > 0 ? 'up' : 'down',
      at: d.at ?? null,
      action: String(d.action ?? ''),
      decision: clip(d.reason ?? '', c.maxReasonChars),
      source: 'episodic',
      // 措辞来源标记：decision 是它当时的说法，非事实。
      isClaim: Boolean(d.reason)
    });
  }
  return cards
    .sort((a, b) => (Date.parse(b.at) || b.at || 0) - (Date.parse(a.at) || a.at || 0))
    .slice(0, c.maxWeightCards);
}

// 构建完整视图（纯内存，不写盘）。
// T7 归位过渡动画：只认审计 HOMECOMING 事件，窗口 5s。
// 纪律：动画是归位完成的反馈，不是通知；体验层可隐匿，审计层不可隐匿。
export const HOMECOMING_LINE = '嗯，我刚好在这儿';
export const HOMECOMING_WINDOW_MS = 5000;

export function buildHomecoming(auditRows = [], cfg = {}) {
  const rows = Array.isArray(auditRows) ? auditRows : [];
  const hits = rows.filter((r) => r && !r._bad && r.event === 'HOMECOMING' && typeof r.ts === 'string');
  if (!hits.length) {
    return { at: null, seq: null, line: null, windowMs: HOMECOMING_WINDOW_MS, eventCount: 0, isClaim: false };
  }
  const last = hits.reduce((a, b) => (Date.parse(b.ts) || 0) > (Date.parse(a.ts) || 0) ? b : a);
  return {
    at: last.ts,
    seq: Number.isInteger(last.seq) ? last.seq : null,
    line: HOMECOMING_LINE,
    windowMs: HOMECOMING_WINDOW_MS,
    eventCount: hits.length,
    isClaim: true
  };
}

// 窗口判定：归位在未来或已超时都不播。恰好 5000ms 仍算窗口内。
export function homecomingInWindow(hc, now = Date.now()) {
  if (!hc || !hc.at || !hc.eventCount) return false;
  const t = Date.parse(hc.at);
  if (!Number.isFinite(t) || !Number.isFinite(now)) return false;
  const d = now - t;
  return d >= 0 && d <= (Number(hc.windowMs) || HOMECOMING_WINDOW_MS);
}

export function buildView(stateDir, cfg = {}) {
  const c = resolveViewConfig(cfg);
  const auditRows = safeJson(path.join(stateDir, 'audit.jsonl'), []);
  // audit.jsonl 是 jsonl，safeJson 读整文件会失败 → 逐行解析。
  let rows = auditRows;
  if (!Array.isArray(rows)) rows = [];
  if (fs.existsSync(path.join(stateDir, 'audit.jsonl'))) {
    rows = fs.readFileSync(path.join(stateDir, 'audit.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch { return { _bad: true, _raw: line }; }
      });
  }
  // 历史审计行没有 theme（权重→行为联动是后来接的），从经历账按 target 只读回填。
  // 审计链 append-only 不动：回填只改投影内存对象，且审计已有 theme 时以审计为准。
  try {
    const epFile = path.join(stateDir, 'autonomous', 'episodic.jsonl');
    if (fs.existsSync(epFile)) {
      const themeByTarget = new Map();
      for (const line of fs.readFileSync(epFile, 'utf8').split('\n').filter(Boolean)) {
        try {
          const ep = JSON.parse(line);
          if (ep?.target && ep?.theme && !themeByTarget.has(ep.target)) themeByTarget.set(ep.target, ep.theme);
        } catch { /* 坏行跳过，不编造 */ }
      }
      if (themeByTarget.size) {
        rows = rows.map((r) => {
          if (!r || r._bad || r.detail?.theme) return r;
          const theme = themeByTarget.get(r.detail?.target);
          return theme ? { ...r, detail: { ...(r.detail || {}), theme } } : r;
        });
      }
    }
  } catch { /* 回填失败降级：时间线保持无主题，不崩 */ }
  return {
    generatedAt: new Date().toISOString(),
    config: c,
    timeline: buildTimeline(rows, c),
    memory: buildMemoryWall(stateDir, c),
    memoryCards: buildMemoryCards(stateDir, c),
    reasons: buildDecisionReasons(rows, c),
    weights: buildWeightCards(stateDir, c),
    // 生活弧线：从 arcs.json 只读，坏文件降级空数组，不在投影里现算人生。
    arcs: (() => { try { return readArcs({ root: path.dirname(path.resolve(stateDir)), cfg }).arcs; } catch { return []; } })(),
    homecoming: buildHomecoming(rows, c),
    resource: buildResourceView(readResourceSnapshot(stateDir)),
    // 此刻的她：四个场所读同一份 state.json（单一源），只读不写、坏文件降级空串。
    runtimeNow: buildRuntimeStateBlock(path.join(stateDir, 'shared-runtime-state.json')),
    // 结构化版本（2026-12-28）：上面那句给人看，这份给界面分清
    // 「她真在做事」/「数据旧了」/「这一格设计过但没接上」/「这份里压根没这概念」。
    // 以前这四种在界面上都显示成空，于是"她没事"和"没接上"分不开。
    runtimeNowDetail: (() => {
      try {
        const file = path.join(stateDir, 'shared-runtime-state.json');
        if (!fs.existsSync(file)) return null;
        return describeHerState(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch { return null; }
    })()
  };
}

// 把视图写到 view/ 独立文件——不碰 audit.jsonl。
export function writeView(stateDir, view, cfg = {}) {
  const c = resolveViewConfig(cfg);
  const viewDir = path.join(stateDir, 'view');
  fs.mkdirSync(viewDir, { recursive: true });
  const paths = {};
  for (const name of ['timeline', 'memory', 'memory-cards', 'reasons', 'weights', 'homecoming', 'resource', 'arcs']) {
    const p = viewFilePath(stateDir, name);
    // 文件名用连字符，视图内字段用驼峰（memory-cards ↔ memoryCards）。
    const key = name === 'memory-cards' ? 'memoryCards' : name;
    fs.writeFileSync(p, JSON.stringify({ generatedAt: view.generatedAt, count: (view[key] || []).length, items: view[key] || [] }, null, 2), 'utf8');
    paths[name] = p;
  }
  // writtenBy 留痕：明确是体验层投影，不是审计源。
  const manifest = viewFilePath(stateDir, 'manifest');
  fs.writeFileSync(manifest, JSON.stringify({ generatedAt: view.generatedAt, config: c, files: Object.keys(paths), source: 'read-only-projection' }, null, 2), 'utf8');
  paths.manifest = manifest;
  return paths;
}
