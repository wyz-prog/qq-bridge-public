// 轻量记忆检索（2026-12-08）
//
// 为什么不用向量库：她每天攒的记忆是几十到几百条的量级（经历账 + 她的一天 + 自述 + 时间线）。
// 引 embedding 模型意味着多一个常驻进程、多一份内存、多一次网络/推理延迟，
// 换来的召回质量在这个量级上看不出差别 —— 关键词命中 + 新近度 + 重要性三项打分就够。
// 代价也清楚：同义改写召不回（「锅汤」vs「守火」），所以这是「够用」而不是「最好」。
//
// 铁律：
//   1. 只读真实数据（episodic.jsonl / life-line / her-day / persona.json），没有就不编记忆。
//   2. 坏文件、坏行一律跳过，绝不抛错 —— 检索是提示词增强，不能让它把对话带崩。
//   3. 顶层不读盘：只有被调用时才碰文件系统（单元测试用临时目录夹真实数据）。
import fs from 'node:fs';
import path from 'node:path';
import { clampNumStrict as clampNum } from '../shared-utils.js';

export const RECALL_DEFAULTS = Object.freeze({
  enabled: true,
  topK: 3,               // 最多召回几条：多了挤占提示词，且会显得她在背流水账
  halfLifeDays: 14,      // 新近度半衰期：两周前的记忆权重减半
  kwWeight: 0.55,        // 关键词命中是主信号（问什么答什么）
  recencyWeight: 0.25,   // 新近度次之（最近的事更像「此刻的她」）
  importanceWeight: 0.2, // 重要性兜底（自述 > 经历 > 日记）
  jaccardMax: 0.8,       // 相似度到这条线就当重复：同一句话反复召回会把提示词带偏
  maxItemChars: 80       // 单条注入长度，长了她会背课文
});

const EPISODIC_FILE = 'state/autonomous/episodic.jsonl';
const LIFE_LINE_FILE = 'state/life-line/store.json';
const PERSONA_FILE = 'state/persona.json';
const PLAYGROUND_DIR = 'playground';
const MIN_TEXT_CHARS = 4;



/** 配置解析：数值全部夹到安全区间；坏配置回默认，不影响主流程。 */
export function resolveRecallConfig(cfg = {}) {
  const raw = cfg?.autonomous?.recall;
  if (raw === false) return { ...RECALL_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = RECALL_DEFAULTS;
  const int = (v, def, min, max) => Math.floor(clampNum(v, min, max) ?? def);
  return {
    enabled: r.enabled !== false,
    topK: int(r.topK, d.topK, 1, 10),
    halfLifeDays: clampNum(r.halfLifeDays, 0.5, 365) ?? d.halfLifeDays,
    kwWeight: clampNum(r.kwWeight, 0, 1) ?? d.kwWeight,
    recencyWeight: clampNum(r.recencyWeight, 0, 1) ?? d.recencyWeight,
    importanceWeight: clampNum(r.importanceWeight, 0, 1) ?? d.importanceWeight,
    jaccardMax: clampNum(r.jaccardMax, 0, 1) ?? d.jaccardMax,
    maxItemChars: int(r.maxItemChars, d.maxItemChars, 10, 500)
  };
}

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff';
const TOKEN_RE = new RegExp(`[${CJK}]+|[a-z0-9_]+`, 'g');
const CJK_RE = new RegExp(`^[${CJK}]`);

/**
 * 分词：中文按 bigram（「平潭的」→ 平潭/潭的），英文数字按词。
 * 为什么 bigram 而不是单字：单字「的/了/我」几乎每条都命中，
 * 命中率会被稀释成噪声；bigram 自带一点词序信息，够本地匹配用。
 * 单字成不了组，直接丢（去单字噪声）。
 */
export function tokenize(text) {
  const s = String(text ?? '').toLowerCase();
  const out = new Set();
  const segs = s.match(TOKEN_RE) || [];
  for (const seg of segs) {
    if (CJK_RE.test(seg)) {
      for (let i = 0; i + 1 < seg.length; i++) out.add(seg.slice(i, i + 2));
    } else if (seg.length >= 2) {
      out.add(seg);
    }
  }
  return [...out];
}

// 时间统一成毫秒。秒级时间戳（1.7e9）与毫秒（1.7e12）都见过，按量级区分。
function toTime(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string' && v.trim()) {
    const raw = v.trim();
    const n = Number(raw);
    if (Number.isFinite(n) && n > 1e9) return n < 1e11 ? n * 1000 : n;
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function normalizeText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 读全部真实记忆。
 * @returns {Array<{text:string, at:number, importance:number, source:string}>}
 */
export function loadMemories({ root = '', cfg = {}, limit = 400, fsImpl = fs } = {}) {
  const lim = Math.floor(clampNum(limit, 1, 5000) ?? 400);
  const abs = (rel) => path.join(root || '', rel);
  const rows = [];
  const push = (text, at, importance, source) => {
    const body = normalizeText(text);
    if (!body || body.length < MIN_TEXT_CHARS) return;
    const t = Number(at);
    rows.push({ text: body, at: Number.isFinite(t) && t > 0 ? t : 0, importance, source });
  };

  // ① 经历账：她真做过什么。text 优先 theme（当时在琢磨的），没有才用决策理由。
  try {
    const raw = String(fsImpl.readFileSync(abs(EPISODIC_FILE), 'utf8'));
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let ep;
      try { ep = JSON.parse(line); } catch { continue; }
      if (!ep || typeof ep !== 'object') continue;
      const theme = typeof ep.theme === 'string'
        ? ep.theme
        : (typeof ep?.theme?.text === 'string' ? ep.theme.text : '');
      push(theme || ep.decision_reason, toTime(ep.ts) ?? toTime(ep.at), 0.5, 'episodic');
    }
  } catch { /* 没经历账就当没有 */ }

  // ② 时间线：已经沉淀成「她的经历」的事，比单次决策更重。
  try {
    const j = JSON.parse(String(fsImpl.readFileSync(abs(LIFE_LINE_FILE), 'utf8')));
    for (const ep of Array.isArray(j?.episodes) ? j.episodes : []) {
      push(ep?.what, toTime(ep?.when) ?? toTime(ep?.createdAt), 0.6, 'life-line');
    }
  } catch { /* 坏文件/无文件跳过 */ }

  // ③ 她的一天：`- HH:MM 做了什么：正文`。时间只到分钟，at 用文件日期 + 行内时刻近似。
  try {
    const dir = abs(PLAYGROUND_DIR);
    const names = fsImpl.readdirSync(dir)
      .map((n) => String(n))
      .filter((n) => /^her-day-.*\.md$/.test(n))
      .sort();
    for (const name of names) {
      const file = path.join(dir, name);
      let raw = '';
      try { raw = String(fsImpl.readFileSync(file, 'utf8')); } catch { continue; }
      let base = 0;
      const dm = /her-day-(\d{4})-(\d{2})-(\d{2})/.exec(name);
      if (dm) base = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])).getTime();
      if (!Number.isFinite(base) || !base) {
        // 文件名不带日期（手工改名）→ 拿 mtime 兜底，总比 at=0 让它永远过期好。
        try { base = Number(fsImpl.statSync(file).mtimeMs) || 0; } catch { base = 0; }
      }
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (!t || t.startsWith('#')) continue;
        const m = /^[-*•]\s*(?:(\d{1,2}):(\d{2})\s*)?(.*)$/.exec(t);
        if (!m) continue;
        // 先去掉时间戳，再去掉「写了一张小纸条：」这类动作标签 —— 只有正文是记忆内容。
        const body = String(m[3] ?? '')
          .replace(/^[^：:]{1,12}[：:]\s*/, '')
          .trim();
        const hh = Number(m[1]);
        const mi = Number(m[2]);
        const at = Number.isInteger(hh) && Number.isInteger(mi)
          ? base + (hh * 3600 + mi * 60) * 1000
          : base + i * 60_000; // 没写时刻就按行序往后推一分钟，保持先后关系
        push(body, at, 0.4, 'journal');
      }
    }
  } catch { /* playground 不在/读不了就跳过 */ }

  // ④ 自述：她自己认定的设定，最重要，也最不该被当流水账冲掉。
  try {
    const j = JSON.parse(String(fsImpl.readFileSync(abs(PERSONA_FILE), 'utf8')));
    for (const it of Array.isArray(j?.items) ? j.items : []) {
      push(it?.text, toTime(it?.touchedAt) ?? toTime(it?.createdAt), 0.8, 'persona');
    }
  } catch { /* 无自述就不带 */ }

  // 同文去重（保留更重要、更新的那条），再按时间倒序截断 —— 记忆再多也只留最近的 limit 条。
  const byText = new Map();
  for (const row of rows) {
    const cur = byText.get(row.text);
    if (!cur || row.importance > cur.importance || (row.importance === cur.importance && row.at > cur.at)) {
      byText.set(row.text, row);
    }
  }
  return [...byText.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, lim);
}

/** 大写的相似度度量：token 集合的 Jaccard。用于「同一句话别召回两遍」。 */
function jaccard(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const t of setA) if (setB.has(t)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 单条打分。
 * kw 用「命中 query token 的比例」而不是命中次数：否则长记忆天然占便宜。
 * kw=0 直接记 0 分 —— 无命中就不该靠新近度混进提示词（否则问什么都答最近那件事）。
 */
export function scoreMemory(mem, queryTokens, { at = Date.now(), cfg = {} } = {}) {
  const c = resolveRecallConfig(cfg);
  const q = Array.isArray(queryTokens) ? queryTokens : tokenize(queryTokens);
  const qSet = new Set(q);
  if (!qSet.size) return { score: 0, kw: 0 };
  const memTokens = new Set(tokenize(mem?.text ?? ''));
  let hits = 0;
  for (const t of qSet) if (memTokens.has(t)) hits++;
  const kw = hits / qSet.size;
  if (kw <= 0) return { score: 0, kw: 0 };

  const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  const ts = Number(mem?.at);
  let recency = 0;
  if (Number.isFinite(ts) && ts > 0) {
    const ageDays = Math.max(0, (now - ts) / 86_400_000);
    recency = Math.pow(0.5, ageDays / c.halfLifeDays);
  }
  const importance = clampNum(mem?.importance, 0, 1) ?? 0.5;
  const score = kw * c.kwWeight + recency * c.recencyWeight + importance * c.importanceWeight;
  return { score: Math.round(score * 10000) / 10000, kw };
}

/**
 * 检索入口：打分 → 丢弃无命中 → 相似去重 → 取 topK。
 * @returns {Array<{text:string, at:number, score:number, source:string}>}
 */
export function retrieveMemories({ root = '', cfg = {}, query = '', at = Date.now(), topK } = {}) {
  const c = resolveRecallConfig(cfg);
  if (!c.enabled) return [];
  const qTokens = tokenize(query);
  if (!qTokens.length) return [];
  const kRaw = Number(topK);
  const k = Math.floor(clampNum(Number.isFinite(kRaw) ? kRaw : c.topK, 1, 50) ?? c.topK);

  const scored = [];
  for (const mem of loadMemories({ root, cfg })) {
    const s = scoreMemory(mem, qTokens, { at, cfg });
    if (!(s.kw > 0) || !(s.score > 0)) continue;
    scored.push({ ...mem, score: s.score, tokens: new Set(tokenize(mem.text)) });
  }
  scored.sort((a, b) => (b.score - a.score) || (b.at - a.at));

  // 相似去重：保留分高的那条。同一件事在经历账和日记里各出现一次时，
  // 不去重就等于把这句话的权重翻倍，提示词里会反复念叨同一件事。
  const picked = [];
  for (const s of scored) {
    if (picked.some((p) => jaccard(p.tokens, s.tokens) >= c.jaccardMax)) continue;
    picked.push(s);
    if (picked.length >= k) break;
  }
  return picked.map(({ text, at: t, score, source }) => ({ text, at: t, score, source }));
}

/** 渲染成提示词片段。无内容返回空串 —— 调用方据此完全不注入这段。 */
export function formatRecallForPrompt(items, { maxItems = 3, maxItemChars = 80 } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '';
  const n = Math.floor(clampNum(maxItems, 1, 20) ?? 3);
  const cap = Math.floor(clampNum(maxItemChars, 10, 500) ?? 80);
  const lines = [];
  for (const it of list.slice(0, n)) {
    const body = normalizeText(it?.text);
    if (!body) continue;
    lines.push(`- ${body.length > cap ? `${body.slice(0, cap)}…` : body}`);
  }
  if (!lines.length) return '';
  return `你还记得：\n${lines.join('\n')}`;
}
