// 离线时间 rollup + 感知种子（2026-12-05，第 3 步）——让小吉「接得上自己」。
//
// 为什么：
//   前两步把常驻瘦身、睡眠期反刍、记忆修正都做了，但上下文一压缩、会话一轮换，
//   她还是会「断片」——不是忘了某件事，是忘了「我是谁、最近什么底色」。
//   社区 Project Sue 的思路：身份连续性不要求完整记忆共享，几个稳定的「感知种子」
//   就够锚定主体性；配合 raw7→daily30→monthly 分级 rollup，把日记/人生线压成
//   有界时间账，离线时（睡眠定时器触发）慢慢整理，关键路径只读结论。
//
// 边界（宁可少，不可乱）：
//   · 全部确定性、零 token——不调模型，只是压缩 + 去重 + 有界；
//   · 工作笔记（助手的日志）滤掉，绝不当成她的人生；
//   · 种子只从「睡眠洞察 / 人生线总览 / 月度底色」三类已校验来源提炼；
//   · 近似去重（bigram jaccard），低置信丢，每条有界，账有上限；
//   · 慢变种子（insight/overview）保留，快变底色（monthly）只留最新一条；
//   · 任何失败静默降级，只在 state/offline-rollup/rollup-runs.jsonl 留观测。
//
// 2026-12-08（B 方案 · 感知种子补时间/身体）：
//   · 三级账真正"压缩"：daily 每天只留采样句（首/中/末），monthly 跨天取样，
//     不再把 30 天原文和当月第一天开头整段塞进去；
//   · 「此刻」类种子在注入时现算（时间/住了多久/上次动手/机器状态），不落 seeds.json——
//     落盘就会变成隔夜旧闻，反而骗她；只读取状态文件、失败就少一条，绝不编；
//   · 全部是陈述句，不写成命令：她是"知道现在几点、身体什么状态"，不是"被要求去做什么"。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isWorkNote } from './memory/memory-consolidate-lib.js';
import { resolveValidityConfig, ttlUntil, isExpired, parseDay } from './memory/memory-validity-lib.js';

export const ROLLUP_DEFAULTS = Object.freeze({
  enabled: true,
  rawDays: 7,                 // 原始层：最近 7 天逐日（全文）
  dailyDays: 30,              // 日级层：最近 30 天（每天压缩到 dailyMaxChars）
  dailyMaxChars: 240,         // 单日压缩上限：首/中/末采样，留一天的大意
  monthlyMaxChars: 400,       // 每月摘要字数上限（跨天取样，不是第一天开头）
  maxSeeds: 8,                // 感知种子账上限
  seedMaxChars: 120,          // 单条种子字数上限
  minConfidence: 0.65,        // 洞察进种子的置信下限
  dedupJaccard: 0.6,          // 近似去重阈值
  injectMaxChars: 520,        // 注入预算
  factsEnabled: true,         // 「此刻」感知：时间/住了多久/上次动手/机器状态
  factMaxItems: 4,            // 此刻最多几条
  factMaxAgeMs: 60 * 60 * 1000, // 资源快照超过这么久视为过期，不拿旧数骗她
  // 2026-12-08 P0：感知种子不是每轮都值得重发。默认每 6 轮兜底刷新一次；
  // 跨天、事实变化、上下文压缩会提前触发。身份底色同理。
  refreshRounds: 6,
  statsKeep: 200
});

/** 读 config.json 的 experience.offlineRollup，带 clamp。 */
export function resolveRollupConfig(cfg) {
  const raw = cfg?.experience?.offlineRollup;
  if (raw === false) return { ...ROLLUP_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: r.enabled !== false,
    rawDays: num(r.rawDays, ROLLUP_DEFAULTS.rawDays, 1, 30),
    dailyDays: num(r.dailyDays, ROLLUP_DEFAULTS.dailyDays, 1, 365),
    dailyMaxChars: num(r.dailyMaxChars, ROLLUP_DEFAULTS.dailyMaxChars, 40, 2000),
    monthlyMaxChars: num(r.monthlyMaxChars, ROLLUP_DEFAULTS.monthlyMaxChars, 100, 4000),
    maxSeeds: num(r.maxSeeds, ROLLUP_DEFAULTS.maxSeeds, 1, 100),
    seedMaxChars: num(r.seedMaxChars, ROLLUP_DEFAULTS.seedMaxChars, 20, 600),
    minConfidence: num(r.minConfidence, ROLLUP_DEFAULTS.minConfidence, 0, 1),
    dedupJaccard: num(r.dedupJaccard, ROLLUP_DEFAULTS.dedupJaccard, 0.1, 1),
    injectMaxChars: num(r.injectMaxChars, ROLLUP_DEFAULTS.injectMaxChars, 100, 4000),
    // 2026-12-06 A 期：只停"注入"不停"生成"。种子仍照常攒，后续由「我」这一层吸收。
    injectEnabled: r.injectEnabled !== false,
    // 2026-12-08 B：此刻感知（时间/身体）默认开；关掉只影响注入，不影响 seeds.json。
    factsEnabled: r.factsEnabled !== false,
    factMaxItems: num(r.factMaxItems, ROLLUP_DEFAULTS.factMaxItems, 0, 6),
    factMaxAgeMs: num(r.factMaxAgeMs, ROLLUP_DEFAULTS.factMaxAgeMs, 60_000, 24 * 3600_000),
    refreshRounds: num(r.refreshRounds, ROLLUP_DEFAULTS.refreshRounds, 1, 50),
    statsKeep: num(r.statsKeep, ROLLUP_DEFAULTS.statsKeep, 50, 2000)
  };
}

export function rollupFilePath(stateDir) {
  return path.join(stateDir, 'offline-rollup', 'rollup.json');
}
export function seedFilePath(stateDir) {
  return path.join(stateDir, 'offline-rollup', 'seeds.json');
}
function statsPath(stateDir) {
  return path.join(stateDir, 'offline-rollup', 'rollup-runs.jsonl');
}

const DATE_RE = /(\d{4}-\d{2}-\d{2})/;
function normDate(v, fallbackAt) {
  const m = DATE_RE.exec(String(v ?? ''));
  if (m) return m[1];
  if (v) {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return new Date(t).toISOString().slice(0, 10);
  }
  return new Date(fallbackAt).toISOString().slice(0, 10);
}
function cleanLine(s) {
  // 日记原文带 markdown 标题（# / ##）与列表符号（- / *），只留文字，别让标题符号
  // 混进月度底色（dry-run 实测 12-05 的「# 2026-12-05 ## 早上：收口…」污染了底色）。
  return String(s ?? '').replace(/^\s*(?:#{1,6}\s+|[-*•]\s+)/, '').replace(/\s+/g, ' ').trim();
}
function normKey(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
}
// 比"包含关系"时先剥标点/空白：截断版末尾可能是「。」，完整版接的是「——」，
// 带标点做 includes 会漏判，两条几乎一样的话就都留下了。
function normSeedText(s) {
  return String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 把日记（[{date,text}]）与人生线 episodes 归一成按天的时间源。
 * 工作笔记滤掉；空内容不进；date 统一 YYYY-MM-DD。
 */
export function buildTimeSources({ diaries = [], episodes = [], at = Date.now() } = {}) {
  const byDate = new Map();
  const add = (date, text) => {
    const line = cleanLine(text);
    if (!line || isWorkNote(line)) return;
    const key = normDate(date, at);
    if (!byDate.has(key)) byDate.set(key, []);
    const arr = byDate.get(key);
    if (!arr.includes(line)) arr.push(line);
  };

  for (const d of (Array.isArray(diaries) ? diaries : [])) {
    const date = d?.date ?? d?.when ?? d?.at ?? at;
    const raw = d?.text ?? d?.body ?? d?.plain ?? '';
    // 正文可能多行，逐行滤工作笔记
    for (const ln of String(raw).split('\n')) add(date, ln);
  }
  for (const e of (Array.isArray(episodes) ? episodes : [])) {
    add(e?.when ?? e?.date ?? at, e?.what ?? e?.summary ?? e?.text ?? '');
  }

  const days = [...byDate.entries()]
    .map(([date, lines]) => ({ date, text: lines.join('\n') }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { days };
}

/**
 * 一天压成一句大意：首/中/末三处采样。
 * 只取开头会把「早上」当成一整天（12-07 实测 monthly 成了当天午后那段的截断），
 * 所以按位置撒三个点，再按预算拼接。纯确定性，同输入必得同输出。
 */
export function compressDay(text, maxChars) {
  const lines = String(text ?? '').split('\n').map(cleanLine).filter(Boolean);
  if (!lines.length) return '';
  const budget = Math.max(20, Number(maxChars) || 0);
  const n = lines.length;
  const idx = n === 1 ? [0] : n === 2 ? [0, 1] : [0, Math.floor(n / 2), n - 1];
  const picks = [];
  for (const i of idx) if (!picks.includes(lines[i])) picks.push(lines[i]);
  let out = '';
  for (const ln of picks) {
    const next = out ? `${out} ${ln}` : ln;
    if (next.length > budget) break;
    out = next;
  }
  if (!out) out = lines[0];
  if (out.length > budget) out = out.slice(0, budget) + '…';
  return out;
}

/** 三级确定性压缩：raw（近 N 天全文）→ daily（近 M 天每日压缩）→ monthly（跨天取样按月聚合）。 */
export function compressToRollup(src, cfg = ROLLUP_DEFAULTS, at = Date.now()) {
  const days = (Array.isArray(src?.days) ? src.days : [])
    .filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || '')))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const raw = days.slice(0, cfg.rawDays).map((d) => ({ date: d.date, text: d.text }));
  const daily = days.slice(0, cfg.dailyDays).map((d) => ({
    date: d.date, text: compressDay(d.text, cfg.dailyMaxChars)
  }));

  // monthly 按月聚合 daily（不是全量 days）——层级上「月」由「日」堆出来。
  // 同月内按日期倒序逐天取样，预算到了就停：这样月摘要是「这个月像什么样」，
  // 而不是只截到最近一天的半句话。
  const monthMap = new Map();
  for (const d of daily) {
    const month = d.date.slice(0, 7);
    if (!monthMap.has(month)) monthMap.set(month, []);
    monthMap.get(month).push(d.text);
  }
  const monthly = [...monthMap.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([month, texts]) => {
      let text = '';
      for (const t of texts) {
        if (!t) continue;
        const next = text ? `${text} ${t}` : t;
        if (next.length > cfg.monthlyMaxChars) break;
        text = next;
      }
      if (!text) text = String(texts.find(Boolean) || '').slice(0, cfg.monthlyMaxChars);
      return { month, text, days: texts.filter(Boolean).length };
    });

  return { at: new Date(at).toISOString(), raw, daily, monthly };
}

// ── bigram 近似去重（中文友好：用 Unicode 标点类剥离，不用 \W 把中文删光）──
function bigrams(text) {
  const s = String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}
function jaccard(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}

const SEED_SOURCE_RANK = { insight: 0, overview: 1, monthly: 2 };

function pushSeed(out, text, source, at, cfg, validUntil = '') {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, cfg.seedMaxChars);
  if (t.length < 4) return;
  // 先看包含关系："短句"常是"长句"的截断版，两条都留只是白占预算；
  // 这种情况要留信息更全的长句，别让截断版把完整版挤掉（所以必须在 jaccard 之前判）。
  const nt = normSeedText(t);
  const overlap = out.findIndex((s) => {
    const ns = normSeedText(s.text);
    return ns.includes(nt) || nt.includes(ns);
  });
  if (overlap >= 0) {
    if (t.length > out[overlap].text.length) {
      out[overlap] = { text: t, source, at, ...(validUntil ? { validUntil } : {}) };
    }
    return;
  }
  if (out.some((s) => jaccard(s.text, t) >= cfg.dedupJaccard)) return;
  out.push({ text: t, source, at, ...(validUntil ? { validUntil } : {}) });
}

/**
 * 从「睡眠洞察 / 人生线总览 / 月度底色」三类已校验来源提炼感知种子。
 * 洞察要过置信闸；overview 按 → 切章；monthly 取每月摘要。
 * 2026-12-08：每条带 validUntil（insight/overview 慢变 90 天，monthly 快变 30 天），
 * 过期不再注入——旧结论不能一直当"最近"。
 */
export function extractPerceptionSeeds({ rollup = {}, insights = [], overview = '', cfg = ROLLUP_DEFAULTS, validity = null, at = Date.now() } = {}) {
  const vc = validity || resolveValidityConfig({});
  const ttlFor = (source) => (vc.enabled
    ? ttlUntil(at, source === 'monthly' ? vc.monthlySeedTtlDays : vc.seedTtlDays)
    : '');
  const out = [];
  // 1) 睡眠洞察（最稳定的身份锚点）
  for (const it of (Array.isArray(insights) ? insights : [])) {
    const conf = Number(it?.confidence);
    if (!Number.isFinite(conf) || conf < cfg.minConfidence) continue;
    pushSeed(out, it?.text, 'insight', it?.at || new Date(at).toISOString(), cfg, ttlFor('insight'));
  }
  // 2) 人生线总览（章节箭头串 → 一段一段的「我这辈子」）
  for (const seg of String(overview || '').split(/[→>》]/)) {
    pushSeed(out, seg, 'overview', new Date(at).toISOString(), cfg, ttlFor('overview'));
  }
  // 3) 月度底色（最近几个月的滚动状态）
  for (const m of (Array.isArray(rollup?.monthly) ? rollup.monthly : [])) {
    pushSeed(out, m?.text, 'monthly', new Date(at).toISOString(), cfg, ttlFor('monthly'));
  }

  const seeds = out
    .sort((a, b) => {
      const r = (SEED_SOURCE_RANK[a.source] ?? 9) - (SEED_SOURCE_RANK[b.source] ?? 9);
      if (r) return r;
      return numAt(b.at) - numAt(a.at);
    })
    .slice(0, cfg.maxSeeds);
  return { seeds, dropped: Math.max(0, out.length - seeds.length) };
}

function numAt(v) {
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

/**
 * 一条种子的有效期：显式 validUntil 优先；老数据没有就按 at + 来源 TTL 补算
 * （不重写文件也能生效——升级当天旧账就按新口径判）；连 at 都没有就不判过期。
 */
export function ensureSeedValidity(seed, vc) {
  if (!vc?.enabled) return '';
  const own = parseDay(seed?.validUntil);
  if (own) return own;
  const atDay = parseDay(seed?.at);
  if (!atDay) return '';
  const ttl = seed?.source === 'monthly' ? vc.monthlySeedTtlDays : vc.seedTtlDays;
  return ttlUntil(Date.parse(`${atDay}T12:00:00`), ttl);
}

/** 注入/展示前过滤：只留没过期的种子。总开关关掉时原样返回。 */
export function freshSeedsOnly(seeds, { at = Date.now(), cfg = {} } = {}) {
  const vc = resolveValidityConfig(cfg);
  const arr = Array.isArray(seeds) ? seeds : [];
  if (!vc.enabled) return arr;
  return arr.filter((s) => !isExpired(ensureSeedValidity(s, vc), at));
}

/**
 * 展示/体检用：给每条种子标注有效期与是否过期（⚠️）。
 * 过期条目**保留**（不删原文），只是不注入。
 */
export function seedValidityStatus(seeds, { at = Date.now(), cfg = {} } = {}) {
  const vc = resolveValidityConfig(cfg);
  return (Array.isArray(seeds) ? seeds : []).map((s) => {
    const validUntil = vc.enabled ? ensureSeedValidity(s, vc) : '';
    const expired = vc.enabled ? isExpired(validUntil, at) : false;
    return {
      text: String(s?.text || ''),
      source: s?.source || '',
      at: s?.at || '',
      validUntil,
      expired,
      mark: expired ? '⚠️已过期' : ''
    };
  });
}

/**
 * 合并种子账：同 text 刷新、近似去重；慢变（insight/overview）全留，
 * 快变（monthly）只保留最新一条（底色反映「最近」，不该叠好几条旧的）。
 */
export function mergeSeeds(prev = [], incoming = [], cfg = ROLLUP_DEFAULTS, validity = null) {
  const max = cfg.maxSeeds;
  const vc = validity || resolveValidityConfig({});
  const byText = new Map();
  for (const s of (Array.isArray(prev) ? prev : [])) {
    if (!s?.text) continue;
    const validUntil = ensureSeedValidity(s, vc);
    byText.set(normKey(s.text), { ...s, ...(validUntil ? { validUntil } : {}) });
  }
  for (const s of (Array.isArray(incoming) ? incoming : [])) {
    if (!s?.text) continue;
    const k = normKey(s.text);
    const old = byText.get(k);
    const validUntil = ensureSeedValidity(s, vc) || ensureSeedValidity(old, vc);
    byText.set(k, {
      text: String(s.text).replace(/\s+/g, ' ').trim().slice(0, cfg.seedMaxChars),
      source: s.source || old?.source || 'insight',
      at: s.at ?? old?.at ?? Date.now(),
      ...(validUntil ? { validUntil } : {})
    });
  }

  let arr = [...byText.values()];
  // 快变月度底色：只留 at 最新的一条
  const monthly = arr.filter((s) => s.source === 'monthly').sort((a, b) => numAt(b.at) - numAt(a.at));
  if (monthly.length > 1) {
    const drop = new Set(monthly.slice(1).map((s) => normKey(s.text)));
    arr = arr.filter((s) => !drop.has(normKey(s.text)));
  }

  // 包含关系去重：短句是长句的截断版时只留长的（否则注入里两条几乎一模一样）。
  arr = arr.filter((s) => {
    const ns = normSeedText(s.text);
    return !arr.some((o) => {
      if (o === s || o.text.length <= s.text.length) return false;
      return normSeedText(o.text).includes(ns);
    });
  });

  // 超上限：先淘汰快变（monthly），再淘汰最旧
  arr.sort((a, b) => {
    const r = (SEED_SOURCE_RANK[a.source] ?? 9) - (SEED_SOURCE_RANK[b.source] ?? 9);
    if (r) return r;
    return numAt(b.at) - numAt(a.at);
  });
  if (arr.length > max) arr = arr.slice(0, max);
  return arr;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// ── 「此刻」感知种子（2026-12-08 B）─────────────────────────────────────────
// 注入时现算，不落 seeds.json：写进去就成隔夜旧闻。只读本地状态，失败少一条，绝不编。
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
function pad2(n) { return String(n).padStart(2, '0'); }
function localDay(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
export function phaseOfHour(h) {
  if (h >= 23 || h < 5) return '深夜';
  if (h < 8) return '清晨';
  if (h < 11) return '上午';
  if (h < 13) return '中午';
  if (h < 18) return '下午';
  if (h < 23) return '晚上';
  return '深夜';
}
function fmtGap(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${Math.max(1, m)} 分钟`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} 小时`;
  return `${Math.round(h / 24)} 天`;
}
// 这两个会被"每轮 owner 私聊"调用：只读首/尾一小段，不整份读审计账（它只会越来越长）。
function readChunk(file, start, len) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, start);
    return buf.toString('utf8', 0, n);
  } catch { return ''; }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* 关不上也不影响结果 */ } } }
}
function tsOf(line) {
  try {
    const j = JSON.parse(line);
    const t = Date.parse(j?.ts || j?.at || '');
    return Number.isFinite(t) ? t : 0;
  } catch { return 0; }
}
function firstLineTs(file) {
  try {
    const line = readChunk(file, 0, 8192).split('\n').find(Boolean);
    return line ? tsOf(line) : 0;
  } catch { return 0; }
}
function lastLineTs(file) {
  try {
    const size = fs.statSync(file).size;
    const raw = readChunk(file, Math.max(0, size - 64 * 1024), 64 * 1024);
    const lines = raw.split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = tsOf(lines[i]);
      if (t) return t;
    }
    return 0;
  } catch { return 0; }
}

/**
 * 时间 / 心跳 / 数字身体：她"知道自己现在处在什么时刻、什么状态"。
 * 全部是陈述句——不是命令，也不产生 intent。缺文件就少一条。
 */
export function buildPerceptionFacts({ stateDir, at = Date.now(), cfg = ROLLUP_DEFAULTS, includeClock = true } = {}) {
  const rc = cfg?.dailyMaxChars !== undefined ? cfg : resolveRollupConfig(cfg);
  if (!rc.factsEnabled || !stateDir) return [];
  const out = [];
  const push = (key, text, extra = {}) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return;
    out.push({ key, text: t.slice(0, 120), source: 'fact', at: new Date(at).toISOString(), ...extra });
  };

  const d = new Date(at);
  // 唤醒 prompt 里已有【时间感】行（现在 HH:MM + 每条消息年龄）；有它就别再报一遍，
  // 只有静默唤醒（没有消息→时间感为空）才由这颗种子补时间。
  if (includeClock) {
    push('clock', `此刻是 ${d.getMonth() + 1} 月 ${d.getDate()} 日 周${WEEKDAYS[d.getDay()]} ${pad2(d.getHours())}:${pad2(d.getMinutes())}，${phaseOfHour(d.getHours())}。`);
  }

  // 住了多久：审计链第一行是"她开始活"的证据（不另存启动时间，避免两份真源）。
  const born = firstLineTs(path.join(stateDir, 'audit.jsonl'));
  if (born && at > born) {
    const days = Math.floor((at - born) / 86400000);
    if (days >= 1) push('home', `我在这台电脑里住到第 ${days + 1} 天了。`);
  }

  // 上次自己动手 + 今天动了多少次 + 剩余力气（令牌桶是她的"体力"，不是任务清单）。
  const lastAct = lastLineTs(path.join(stateDir, 'autonomous', 'episodic.jsonl'))
    || lastLineTs(path.join(stateDir, 'audit.jsonl'));
  const hops = readJson(path.join(stateDir, 'scheduler-hops.json'), {});
  const todayHops = hops?.day === localDay(at) ? Number(hops?.hops) || 0 : 0;
  const credit = Number(hops?.credit);
  if (lastAct || hops?.day === localDay(at)) {
    const bits = [];
    if (lastAct) bits.push(`上次自己动手是 ${fmtGap(at - lastAct)}前`);
    // 跨天时 hops 已归零；别说成"今天 0 次"像什么都没发生——分开说清。
    if (todayHops > 0) bits.push(`今天动了 ${todayHops} 次`);
    else bits.push('新的一天还没动过手');
    if (Number.isFinite(credit)) bits.push(`还剩 ${credit.toFixed(2)} 点力气`);
    push('lastAction', `${bits.join('，')}。`);
  }

  // 机器状态：只用新鲜快照；过期就闭嘴，不拿旧数当现在。
  const res = readJson(path.join(stateDir, 'resource.json'), null)
    || readJson(path.join(stateDir, 'autonomous', 'resource.json'), null);
  const resAt = Number(res?.at) || 0;
  if (resAt && at - resAt <= rc.factMaxAgeMs && Number.isFinite(Number(res?.cpuPct))) {
    const cpu = Math.round(Number(res.cpuPct));
    const busy = String(res?.state || '').toUpperCase().includes('HIGH') || cpu >= 35;
    const power = res?.battery?.onBattery
      ? `用着电池 ${Number(res.battery.level) || '?'}%`
      : '接着电源';
    push('body', `现在机器${busy ? '有点忙' : '还闲'}（CPU ${cpu}%），${power}。`);
  }

  return out.slice(0, Math.max(0, Number(rc.factMaxItems) || 0));
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function recordStat(stateDir, row, keep) {
  try {
    const file = statsPath(stateDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const max = Math.max(50, Number(keep) || ROLLUP_DEFAULTS.statsKeep);
    if (lines.length > max) fs.writeFileSync(file, lines.slice(-max).join('\n') + '\n', 'utf8');
  } catch { /* 观测失败不影响主流程 */ }
}

/** 读日记目录（YYYY-MM-DD.md），[{date,text}]。 */
function readDiaries(diaryDir) {
  if (!diaryDir) return [];
  let files = [];
  try {
    files = fs.readdirSync(diaryDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .reverse();
  } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const text = fs.readFileSync(path.join(diaryDir, f), 'utf8');
      out.push({ date: f.slice(0, 10), text });
    } catch { /* 单份读失败跳过 */ }
  }
  return out;
}

/**
 * 跑一次离线 rollup。绝不抛错。
 * @param {{stateDir:string, diaryDir?:string, cfg?:object, at?:number, log?:Function}} opts
 */
export function runOfflineRollup({ stateDir, diaryDir, cfg, at = Date.now(), log = () => {} } = {}) {
  const rc = resolveRollupConfig(cfg);
  if (!rc.enabled) return { ok: false, reason: 'off' };
  if (!stateDir) return { ok: false, reason: 'no-state' };

  const row = { at, ok: false, reason: '', raw: 0, daily: 0, monthly: 0, seeds: 0, expired: 0 };
  try {
    const diaries = readDiaries(diaryDir);
    const life = readJson(path.join(stateDir, 'life-line', 'store.json'), {});
    const sleep = readJson(path.join(stateDir, 'sleep', 'learned-context.json'), {});
    const episodes = Array.isArray(life?.episodes) ? life.episodes : [];
    const insights = Array.isArray(sleep?.insights) ? sleep.insights : [];
    const vc = resolveValidityConfig(cfg);

    const src = buildTimeSources({ diaries, episodes, at });
    const rollup = compressToRollup(src, rc, at);
    const extracted = extractPerceptionSeeds({
      rollup, insights, overview: life?.overview || '', cfg: rc, validity: vc, at
    });
    const prevStore = readJson(seedFilePath(stateDir), {});
    const seeds = mergeSeeds(Array.isArray(prevStore?.seeds) ? prevStore.seeds : [], extracted.seeds, rc, vc);

    writeJson(rollupFilePath(stateDir), rollup);
    writeJson(seedFilePath(stateDir), { updatedAt: new Date(at).toISOString(), seeds });

    row.ok = true;
    row.raw = rollup.raw.length;
    row.daily = rollup.daily.length;
    row.monthly = rollup.monthly.length;
    row.seeds = seeds.length;
    row.expired = seeds.filter((s) => isExpired(ensureSeedValidity(s, vc), at)).length;
    row.extracted = extracted.seeds.length;
    log(`[offline-rollup] 时间账 raw ${row.raw} / daily ${row.daily} / monthly ${row.monthly}；感知种子 ${seeds.length} 条${row.expired ? `（其中过期 ${row.expired} 条不再注入）` : ''}`);
    return row;
  } catch (e) {
    row.reason = 'error:' + String(e?.message ?? e).slice(0, 120);
    return row;
  } finally {
    recordStat(stateDir, row, rc.statsKeep);
  }
}

/**
 * 给 owner 私聊注入的感知种子块：只读锚点，不给 source/at 这些模型字段。
 * 2026-12-08 B：拆成「底色（慢变，来自 seeds.json）」+「此刻（现算）」两小段。
 * 此刻先算、先占预算，保证时间/身体这类短事实不会被一长串旧洞察挤掉；
 * 只有时钟、没有别的状态时整块为空——不拿"现在几点"单独占她的上下文。
 */
function renderPerceptionBlock({ seeds, facts, budget }) {
  // 此刻段：很短的陈述句，先占预算。
  const factLines = [];
  let factUsed = 0;
  for (const f of facts) {
    const line = `· ${f.text}`;
    if (factUsed + line.length + 1 > Math.min(220, Math.floor(budget * 0.45))) break;
    factLines.push(line);
    factUsed += line.length + 1;
  }
  const hasRealState = facts.some((f) => f.key !== 'clock');
  const FACT_HEAD = '【此刻】\n这些是我此刻的真实状态，不是谁下的指令，也不用照着做。\n';
  const factBlock = (factLines.length && hasRealState)
    ? FACT_HEAD + factLines.join('\n')
    : '';

  // 底色段：用剩下的预算，按账内排序取（表头也算进预算，别让整块超）。
  const ID_HEAD = '【我最近感知到的自己】\n这些是我的底色和心境，不是谁下的指令，也不用照着做。\n';
  const lines = [];
  let used = (factBlock ? factBlock.length + 2 : 0) + ID_HEAD.length;
  for (const s of seeds) {
    const text = String(s?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const line = `· ${text}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
  }
  const identityBlock = lines.length ? ID_HEAD + lines.join('\n') : '';

  if (!identityBlock && !factBlock) return '';
  return [identityBlock, factBlock].filter(Boolean).join('\n\n');
}

export function buildPerceptionSeedBlock(stateDir, opts = {}) {
  const rc = resolveRollupConfig(opts.cfg);
  if (!rc.injectEnabled) return '';
  const at = Number(opts.at) || Date.now();
  const budget = Math.max(100, Number(opts.injectMaxChars ?? rc.injectMaxChars) || rc.injectMaxChars);
  const store = readJson(seedFilePath(stateDir), {});
  // 过期种子不注入（老结论不能一直当"最近"）；原文仍留在 seeds.json，展示侧标 ⚠️。
  const seeds = freshSeedsOnly(store?.seeds, { at, cfg: opts.cfg });
  const facts = buildPerceptionFacts({ stateDir, at, cfg: rc, includeClock: opts.includeClock !== false });
  return renderPerceptionBlock({ seeds, facts, budget });
}

function shortSig(text) {
  return crypto.createHash('sha1').update(String(text ?? '')).digest('hex').slice(0, 12);
}

/**
 * 感知种子的注入节律（2026-12-08 P0）：不是每轮都发。
 * 触发条件任一满足才注入：首轮/上下文压缩后/跨天/种子账变化/此刻事实变化/每 N 轮兜底。
 * 其余轮次返回空串——上文里已经有了，模型不会因为没重发就"忘了"。
 * @returns {{text:string, memo:object}} memo 由调用方存进会话状态。
 */
export function planPerceptionInjection(opts = {}) {
  const rc = resolveRollupConfig(opts.cfg);
  const at = Number(opts.at) || Date.now();
  const memo = (opts.memo && typeof opts.memo === 'object') ? opts.memo : {};
  const round = Math.max(1, Number(opts.round) || 1);
  if (!rc.injectEnabled) return { text: '', memo };
  const store = readJson(seedFilePath(opts.stateDir), {});
  const seeds = freshSeedsOnly(store?.seeds, { at, cfg: opts.cfg });
  const facts = buildPerceptionFacts({
    stateDir: opts.stateDir, at, cfg: rc, includeClock: opts.includeClock !== false
  });
  const day = localDay(at);
  const seedSig = shortSig(seeds.map((s) => String(s?.text || '')).join('|'));
  // clock 不进签名：它每分钟都变，真按它比对等于每轮都"有变化"。
  const fastSig = shortSig(facts.filter((f) => f.key !== 'clock').map((f) => `${f.key}:${f.text}`).join('|'));
  const need = Boolean(opts.forced)
    || !memo.updatedAt
    || memo.day !== day
    || memo.seedSig !== seedSig
    || memo.fastSig !== fastSig
    || round % rc.refreshRounds === 0;
  if (!need) return { text: '', memo };
  const budget = Math.max(100, Number(opts.injectMaxChars ?? rc.injectMaxChars) || rc.injectMaxChars);
  return {
    text: renderPerceptionBlock({ seeds, facts, budget }),
    memo: { day, seedSig, fastSig, round, updatedAt: new Date(at).toISOString() }
  };
}
