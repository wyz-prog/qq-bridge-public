#!/usr/bin/env node
/**
 * journal-facts-view.mjs —— 事实视图（对齐 mem0「存事实不存原文」的本地增量落地，2026-12-10）
 *
 * 定位：从共享日记的事情流水里提炼「事实候选」，补齐对比表里有差距的四项——
 *   ① 存原文 → 存事实：跨窗口把同一件事的反复陈述聚成一条事实候选；
 *   ② 无时序有效性：每条带 validFrom / lastSeen / staleDays；
 *   ③ 无按需查询：--query 关键词检索（热库+可选冷档），不全量注入；
 *   ④ 无冲突标记：同一事实的不同「表述变体」标 divergent，新的在前，只标记不裁决。
 *      边界：字符串相似度抓不到语义互斥（A vs B 字面不像），这类留给已有四态层+证据门。
 *
 * 红线（来自本项目经验，别放宽）：
 *   - 只读：绝不写 shared-journal.jsonl，绝不回灌人格，绝不改注入链；
 *   - 不碰 memory-consolidate-lib.js 的四态账本（那是另一层，已存在）；
 *   - 不改 dedupKey / renderJournalSection / 采集逻辑；
 *   - 冲突只标记、不自动覆盖——证据门和裁决仍归已有四态层，避免两套打架；
 *   - 记忆类改动必须有反向用例（脏行/缺字段/非数组/空库/缺索引/幂等/既有机制不变）。
 *
 * 用法：
 *   node scripts/journal-facts-view.mjs                     # 列出全部事实候选
 *   node scripts/journal-facts-view.mjs --query 百炼        # 按需检索
 *   node scripts/journal-facts-view.mjs --query 名字 --cold # 连冷档一起查
 *   node scripts/journal-facts-view.mjs --json              # 机器可读输出
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { contentHash, memScopeOf } from './shared-journal.mjs';
import { rankHits } from './journal-recall-policy.mjs';

const HOME = process.env.SJ_HOME || process.env.USERPROFILE || process.env.HOME || '/home/user';
const BASE = path.join(HOME, '.dsh', 'worlds', 'default');
const HOT = process.env.SJ_ROOT
  ? path.join(process.env.SJ_ROOT, '.dsh', 'worlds', 'default', 'shared-journal.jsonl')
  : path.join(BASE, 'shared-journal.jsonl');
const COLD_DIR = path.join(BASE, 'journal-archive');
const INDEX = path.join(COLD_DIR, 'index.json');
const DAY = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_DAYS = 14;
const DEFAULT_SIM = 0.6;
const TOP_N = 10;

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}

/** 中文二分词：相邻两字成词，短串退化成整串。用于「同一件事的两种说法」聚类，不做语义理解。 */
export function bigrams(s) {
  const t = String(s ?? '').replace(/\s+/g, '');
  if (!t) return [];
  if (t.length === 1) return [t];
  const out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Dice 系数：交集×2 / 长度和。0..1，完全相同=1，完全无关=0。 */
export function similarity(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.length || !B.length) return 0;
  const counts = new Map();
  for (const g of A) counts.set(g, (counts.get(g) || 0) + 1);
  let inter = 0;
  for (const g of B) {
    const n = counts.get(g) || 0;
    if (n > 0) { inter++; counts.set(g, n - 1); }
  }
  return (2 * inter) / (A.length + B.length);
}

/** 读热库 + 可选冷档；脏行一律跳过，绝不抛错。 */
export function readEntries({ includeCold = false, hotPath = HOT, coldDir = COLD_DIR, indexPath = INDEX } = {}) {
  const rows = [];
  const take = (file) => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      rows.push(e);
    }
  };
  take(hotPath);
  if (includeCold) {
    let idx;
    try { idx = JSON.parse(fs.readFileSync(indexPath, 'utf8')); } catch { idx = null; }
    if (idx && Array.isArray(idx.shards)) {
      for (const s of idx.shards) {
        const f = path.join(coldDir, String(s.file || ''));
        if (!fs.existsSync(f)) continue;
        try {
          const text = zlib.gunzipSync(fs.readFileSync(f)).toString('utf8');
          for (const line of text.split('\n')) {
            if (!line.trim()) continue;
            let e; try { e = JSON.parse(line); } catch { continue; }
            if (e && typeof e === 'object') rows.push(e);
          }
        } catch { /* 坏分片跳过，不影响其余 */ }
      }
    }
  }
  return rows;
}

/**
 * 事实文本清理：剥掉表情/动作标签（[QQ表情:害羞]、[表情:xx] 等）与空白。
 * 真实数据教训：不剥表情会让所有带同一表情的闲聊聚成一簇，还误标「说法有变」——
 * 那不是事实，是聊天碎片，且 QQ 暧昧对话不该被提取成事实（隐私红线）。
 */
export function factText(s) {
  return String(s ?? '')
    .replace(/\[[^\]]*表情[^\]]*\]/g, '')
    .replace(/\[[^\]]*动作[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const MIN_FACT_LEN = 6; // 清理后少于 6 字的（继续/像这样/嗯）不是事实，跳过
/** 有效字符：中/英/数字。纯 emoji / 符号串（🐛🐛🐛、！！！）不是事实，即便长度够。 */
const meaningfulChars = (s) => (String(s || '').match(/[\u4e00-\u9fffA-Za-z0-9]/g) || []).length;
const clean = factText;
const validTs = (e) => { const t = Number(e?.ts); return Number.isFinite(t) && t > 0 ? t : 0; };

/**
 * 从事情流水提炼事实候选。
 * 聚类：按 actor 分组（run 只是来源，不参与跨会话身份），相似≥阈值的并成一簇；
 * 代表句取最新表述，validFrom=最早、lastSeen=最近、mentions=簇内成员数；
 * divergent：簇内出现不同 hash 的说法 → 标疑似冲突，variants 新的在前，只标记不裁决。
 */
export function extractFacts(entries, { now = Date.now(), staleDays = DEFAULT_STALE_DAYS, sim = DEFAULT_SIM } = {}) {
  const all = Array.isArray(entries) ? entries : [];
  const groups = new Map();
  for (const e of all) {
    const text = clean(e?.text);
    if (!text || text.length < MIN_FACT_LEN) continue; // 短碎片/纯表情不是事实
    if (meaningfulChars(text) < MIN_FACT_LEN) continue; // 纯 emoji/符号串不是事实（🐛🐛🐛 这类）
    const ts = validTs(e) || now;
    const { actor } = memScopeOf(e);
    if (!groups.has(actor)) groups.set(actor, []);
    groups.get(actor).push({ text, ts, hash: contentHash(text), source: String(e?.source || '') });
  }

  const facts = [];
  for (const [actor, items] of groups) {
    items.sort((a, b) => b.ts - a.ts); // 新→旧，保证代表句取最新
    const clusters = [];
    for (const it of items) {
      let hit = null;
      for (const c of clusters) {
        if (similarity(it.text, c.rep.text) >= sim) { hit = c; break; }
      }
      if (hit) hit.members.push(it);
      else clusters.push({ rep: it, members: [it] });
    }
    for (const c of clusters) {
      const times = c.members.map((m) => m.ts);
      const seen = new Map();
      for (const m of c.members) if (!seen.has(m.hash)) seen.set(m.hash, m);
      const variants = [...seen.values()].map((m) => ({ text: m.text, ts: m.ts })); // 已按新→旧
      const validFrom = Math.min(...times);
      const lastSeen = Math.max(...times);
      facts.push({
        text: c.rep.text,                 // 最新表述
        actor,
        scope: `${actor}:${c.rep.source || 'unknown'}`,
        validFrom,
        lastSeen,
        // 时序双轴（对齐 mem0 valid_from / invalid_at）：
        // validFrom = 生效起点；invalidAt = 被显式推翻的时间，null 表示至今未被推翻。
        // 本项目聚类是「表述变体」不是互斥事实，且冲突裁决归已有四态层——所以这里恒 null，
        // 不虚构推翻事件；软失效（陈旧）另由 stale / effectiveUntil 表达，两者不混。
        valid_from: validFrom,
        invalidAt: null,
        effectiveUntil: lastSeen + staleDays * DAY, // 软失效边界：超过此刻视为陈旧
        staleDays: Math.max(0, Math.floor((now - lastSeen) / DAY)),
        stale: now - lastSeen > staleDays * DAY,
        mentions: c.members.length,
        divergent: variants.length > 1,
        variants,
        hash: contentHash(c.rep.text),
        // 动态召回输入（学习 dsh-memory，2026-12-11）：纯增量字段，不改既有机制。
        // importance 由提及数归一到 0.2~1.0（显式的、反复说的更重要）；
        // confidence 默认 0.7，说法有变（divergent）降 0.2 → 0.5，对齐「纠正降置信度」；
        // accessEvents 留空给消费端注入复述事件（A 曝光不强化、B/C/D/E 加权），本脚本只读不写。
        importance: Math.min(1, 0.2 + 0.2 * c.members.length),
        confidence: variants.length > 1 ? 0.5 : 0.7,
        accessEvents: [],
        needsReview: variants.length > 1, // 待复核标记：说法有变即挂起等人确认，不自动裁决
      });
    }
  }
  // 排序：跟人走的在前、提及多/更新鲜的在前——供 query 取 topN，不靠全量注入
  facts.sort((a, b) => {
    if (a.actor !== b.actor) return a.actor === 'user' ? -1 : b.actor === 'user' ? 1 : 0;
    if (b.mentions !== a.mentions) return b.mentions - a.mentions;
    return b.lastSeen - a.lastSeen;
  });
  return facts;
}

/**
 * 某时点该事实是否有效（mem0 时序双轴的消费端）。
 * 规则：at >= validFrom 且 at < effectiveUntil（软失效边界）且未被显式推翻（invalidAt=null 或 at < invalidAt）。
 * 注意：这是「软有效性」判定，基于观测新鲜度，不是语义真相；语义冲突裁决仍归四态层。
 */
export function isActiveAt(fact, at = Date.now()) {
  if (!fact || typeof fact !== 'object') return false;
  const t = Number(at);
  if (!Number.isFinite(t)) return false;
  const from = Number(fact.validFrom ?? fact.valid_from ?? 0);
  if (!(from > 0)) return false; // 缺生效起点 = 不是有效事实（脏数据不误判）
  const until = Number(fact.effectiveUntil ?? Infinity);
  const invalid = fact.invalidAt == null ? Infinity : Number(fact.invalidAt);
  return t >= from && t < until && t < invalid;
}

/** 按需查询：子串命中代表句或任一变体，按 extractFacts 的优先级取前 topN。asOf 可选：只返回该时点有效的事实。 */
export function queryFacts(facts, q, { topN = TOP_N, asOf = null } = {}) {
  const all = Array.isArray(facts) ? facts : [];
  const needle = String(q ?? '').toLowerCase().trim();
  let pool = all;
  if (asOf != null) {
    const t = Number(asOf);
    if (Number.isFinite(t)) pool = all.filter((f) => isActiveAt(f, t));
  }
  if (!needle) return pool.slice(0, Math.max(1, topN));
  const hit = pool.filter((f) =>
    String(f.text || '').toLowerCase().includes(needle) ||
    (Array.isArray(f.variants) && f.variants.some((v) => String(v.text || '').toLowerCase().includes(needle)))
  );
  return hit.slice(0, Math.max(1, topN));
}

export function renderFacts(facts, { now = Date.now() } = {}) {
  const list = Array.isArray(facts) ? facts : [];
  const lines = [`=== 事实视图 · ${list.length} 条候选（从事情流水提炼，只读不回灌）===`];
  for (const f of list) {
    const d = new Date(f.validFrom).toISOString().slice(0, 10).replace(/-/g, '.');
    const v = new Date(f.lastSeen).toISOString().slice(0, 10).replace(/-/g, '.');
    const flag = `${f.stale ? '·旧' : ''}${f.divergent ? '·说法有变' : ''}${f.needsReview ? '·待复核' : ''}`;
    lines.push(`- [${f.actor}/${f.scope.split(':')[1] || '?'}] ${f.text}  {${d}~${v} ×${f.mentions}${flag}}`);
    if (f.divergent && f.variants.length > 1) {
      for (const x of f.variants.slice(1)) {
        lines.push(`    ↳ 旧说法(${new Date(x.ts).toISOString().slice(0, 10)}): ${x.text}`);
      }
    }
  }
  return lines.join('\n');
}

function isDirectRun() {
  const a = process.argv[1];
  return Boolean(a && path.resolve(a) === fileURLToPath(import.meta.url));
}

if (isDirectRun()) {
  const asJson = process.argv.includes('--json');
  const includeCold = process.argv.includes('--cold');
  const qi = process.argv.indexOf('--query');
  const query = qi >= 0 ? process.argv[qi + 1] : null;
  const staleDays = Math.max(1, Number(arg('--stale-days', String(DEFAULT_STALE_DAYS))) || DEFAULT_STALE_DAYS);
  const entries = readEntries({ includeCold });
  let facts = extractFacts(entries, { staleDays });
  let label = '全部';
  if (query) {
    facts = queryFacts(facts, query);
    label = `检索「${query}」`;
  }
  if (asJson) {
    console.log(JSON.stringify({ label, includeCold, count: facts.length, facts }, null, 2));
  } else {
    console.log(renderFacts(facts));
    console.log(`-- ${label}：${facts.length} 条${includeCold ? '（含冷档）' : '（仅热库，加 --cold 连冷档）'}`);
  }
}

/**
 * 动态召回出口（学习 dsh-memory 的动态门槛，2026-12-11）：
 * 把事实候选转成 recall-policy 的 hit（sim 由调用方给定或用 queryFacts 子串命中=1），
 * 走分层遗忘门槛 + 复述补偿排序。纯函数、只读，不接注入链、不改 queryFacts 既有行为。
 * @param facts 事实候选数组
 * @param q 查询串；给了就先按子串命中过滤并算 sim（命中=1），不给则全部按 sim=1 排序
 * @param opts { now, simOf(fact,q)=>0..1, accessOf(fact)=>events, ...recall-policy 参数 }
 */
export function rankFactsByQuery(facts, q = null, opts = {}) {
  const all = Array.isArray(facts) ? facts : [];
  const { now = Date.now(), simOf = null, accessOf = null, ...policy } = opts;
  const hits = all.map((f) => {
    let sim;
    if (simOf) sim = Number(simOf(f, q));
    else if (q) {
      const needle = String(q).toLowerCase().trim();
      sim = (String(f.text || '').toLowerCase().includes(needle) ||
        (Array.isArray(f.variants) && f.variants.some((v) => String(v.text || '').toLowerCase().includes(needle)))) ? 1 : 0;
    } else sim = 1;
    return {
      ...f,
      score: Number.isFinite(sim) ? sim : 0,
      level: f.level ?? 0,
      importance: f.importance ?? 0.5,
      confidence: f.confidence ?? 0.5,
      anchorTs: f.lastSeen ?? f.validFrom,
      accessEvents: accessOf ? accessOf(f) : (f.accessEvents || []),
    };
  });
  return rankHits(hits, policy, now);
}

export { HOT, COLD_DIR, INDEX };
