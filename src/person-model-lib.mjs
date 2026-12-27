#!/usr/bin/env node
// person-model-lib.mjs — 对人画像层（2026-12-01 老大拍板）
//
// 老大原话：「我确实希望他在和人相处的过程中越来越熟悉一个人的各种情况（作息，爱好，性情之类）」，
// 并明确「目前确实是只需要完善我的档案就好了，要是它能在群聊慢慢熟悉了解群友就更好了」。
//
// 【这一层和已有三层的关系，别混】
//   experience（qq_learn）   = 她「怎么跟人相处」（场景→做法→效果）
//   disposition（性情层）    = 她「被磨成了什么样」（四维，看整体不分人）
//   learning（qq_study）     = 她「长什么本事」
//   person-model（本层，新） = 「对面这个人是什么样」——对象是别人，不是她自己
// 前三层都是「关于我」，本层是「关于你」。所以不能塞进 disposition，它是全局一份、明确不分人。
//
// 【社区方案各取一段（2026-11-05 landscape 调研 + 12-01 复核）】
//   Memobase  → Profile（稳定画像）+ Event Timeline（事件）双视图分离：画像准，事件全，各存各的
//   Zep/Graphiti → 双时间轴 valid_at/invalid_at：过期不删只标失效，旧结论永远可追
//   Mem0      → ADD/UPDATE/DELETE/NOOP 四操作 + 必带 source/confidence
//   MaiBot    → 纠错回滚：改画像是事务不是覆盖（本文件 saveProfile 走备份 + ops 审计）
//   Hindsight → 证据计数：evidence≥3 才显形，不够格零 token（沿用 disposition 现成范式）
//   Pi        → 只记 lastingly true 的事，临时计划不画像
//   Generative Agents → recency/importance/relevance 三因子（零依赖，不用向量库）
//   千雪      → 四维节律：把「作息」当可量化的节律，不当一句嘴上的事实
//
// 【本层最重要的一条判断】
//   「作息」不是一条事实，是一个统计量。说一次「他凌晨还醒着」没有意义，
//   「近 28 天有 16 天在 0-3 点活动」才是画像。统计量不能靠 LLM 抽取，只能算——
//   所以节律层**零 LLM、可复现、可解释**，这是全库最不会被幻觉污染的一块。
//
// 【已知偏差，必须诚实标注】
//   event_log 记的是「触发了情绪记账的事件」，不是每条消息 → 会偏向情绪波动大的时段。
//   所以 rhythm.sources 里带每个源的样本数和权重，渲染时注明样本量，不假装是精确值。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.env.PERSON_MODEL_DIR || 'D:/qq-bridge/state/person-model';
const OPS = path.join(ROOT, 'ops.jsonl');

// 老大 QQ。号不写死（2026-13 出口闸）：默认从 config.json 读（config 不进 git/镜像），环境变量可覆盖。
function readOwnerQQFromConfig() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8')).ownerQQ || '';
  } catch {
    return '';
  }
}
export const OWNER_QQ = process.env.OWNER_QQ || readOwnerQQFromConfig();

/** 统一转北京时间的小时。坑：conversations/*.jsonl 的 occurredAt 是 UTC ISO，
 *  直接 getHours() 会整体偏 8 小时，作息画像会全错——12-01 实测（16:04Z = 00:04 北京）。 */
export function localHour(input) {
  const t = typeof input === 'number' ? input : Date.parse(String(input));
  if (!Number.isFinite(t)) return null;
  // 服务器在 +08，用固定偏移而不是本机时区，保证换机器可复现
  const d = new Date(t + 8 * 3600 * 1000);
  return d.getUTCHours();
}

/** 本地日期键（北京时间），用于「活跃天数」去重 */
export function localDay(input) {
  const t = typeof input === 'number' ? input : Date.parse(String(input));
  if (!Number.isFinite(t)) return null;
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 节律统计：纯函数，零 LLM，输入一组「这个人的活动时间戳」（毫秒），输出可解释的画像。
 *  参数 samples: number[]；opts.now 用于固定「最近 7 天」的口径（测试可注入）。 */
export function buildRhythm(samples, opts = {}) {
  const now = opts.now || Date.now();
  const ts = (samples || []).map((x) => (typeof x === 'number' ? x : Date.parse(String(x)))).filter(Number.isFinite).sort((a, b) => a - b);
  if (!ts.length) return { samples: 0, empty: true };

  const hourHist = Array(24).fill(0);
  for (const t of ts) hourHist[localHour(t)] += 1;

  const days = new Set(ts.map(localDay));
  const sampleDays = days.size;

  // 夜间 0-3 点：有几个「天」在那段时间有活动（按天去重，避免一晚上聊 50 句刷成 100%）
  const nightDays = new Set(ts.filter((t) => { const h = localHour(t); return h >= 0 && h < 3; }).map(localDay));
  const nightRate = sampleDays ? nightDays.size / sampleDays : 0;

  // 午间 11-14 点
  const noonDays = new Set(ts.filter((t) => { const h = localHour(t); return h >= 11 && h < 14; }).map(localDay));
  const noonRate = sampleDays ? noonDays.size / sampleDays : 0;

  // 早间 6-9 点（判断是不是早起型）
  const morningDays = new Set(ts.filter((t) => { const h = localHour(t); return h >= 6 && h < 9; }).map(localDay));
  const morningRate = sampleDays ? morningDays.size / sampleDays : 0;

  // 活跃时段：取直方图前几名，相邻小时合并成窗口
  const peakHours = hourHist
    .map((n, h) => ({ h, n }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .sort((a, b) => a.h - b.h);
  const peakWindows = mergeHours(peakHours.map((x) => x.h));

  // 中位活跃小时（把每个样本按小时展开取中位，比众数稳）
  const expanded = [];
  hourHist.forEach((n, h) => { for (let i = 0; i < n; i++) expanded.push(h); });
  const medianHour = expanded.length ? expanded[Math.floor(expanded.length / 2)] : null;

  // 趋势：近 7 天 vs 之前，比「中位活跃小时」有没有往后漂（必须传小时，别传毫秒——
  // 12-01 首跑这里传了时间戳，算出「往后漂 8.6 亿小时」）
  const recentCut = now - 7 * 86400000;
  const rec = ts.filter((t) => t >= recentCut);
  const old = ts.filter((t) => t < recentCut);
  const trend = compareTrend(medianOf(rec.map(localHour)), medianOf(old.map(localHour)), rec.length, old.length);

  // 平均间隔（同一小时内连续消息算一段，取段间间隔中位，排除整夜不在线的长间隔）
  const gaps = [];
  for (let i = 1; i < ts.length; i++) {
    const g = ts[i] - ts[i - 1];
    if (g > 60 * 1000 && g < 6 * 3600 * 1000) gaps.push(g);
  }

  return {
    samples: ts.length,
    sampleDays,
    hourHist,
    peakWindows,
    peakHours: peakHours.map((x) => x.h),
    nightRate: round(nightRate, 2),
    noonRate: round(noonRate, 2),
    morningRate: round(morningRate, 2),
    medianHour,
    nightOwl: nightRate >= 0.5,
    earlyBird: morningRate >= 0.5,
    trend,
    medianGapMin: gaps.length ? Math.round(medianOf(gaps) / 60000) : null,
    firstAt: new Date(ts[0]).toISOString(),
    lastAt: new Date(ts[ts.length - 1]).toISOString(),
    computedAt: new Date(now).toISOString(),
  };
}

function medianOf(a) {
  if (!a || !a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

function mergeHours(hours) {
  if (!hours.length) return [];
  const out = [];
  let start = hours[0], prev = hours[0];
  for (const h of hours.slice(1)) {
    if (h === prev + 1) { prev = h; continue; }
    out.push(fmtWin(start, prev));
    start = h; prev = h;
  }
  out.push(fmtWin(start, prev));
  return out;
}
const fmtWin = (a, b) => (a === b ? `${pad(a)}时` : `${pad(a)}-${pad(b)}时`);
const pad = (n) => String(n).padStart(2, '0');
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

function compareTrend(recentHour, oldHour, nRec, nOld) {
  if (recentHour == null || oldHour == null || nRec < 5 || nOld < 5) return '样本不足';
  // 小时是环形的：23 → 2 是往后，2 → 23 是往前，用最短弧算差
  let d = recentHour - oldHour;
  if (d > 12) d -= 24;
  if (d < -12) d += 24;
  if (Math.abs(d) < 1) return '稳定';
  return d > 0 ? `往后漂 ${d} 小时` : `往前挪 ${-d} 小时`;
}

// ───────────────────────── 画像存取 ─────────────────────────

export function profilePath(qq = OWNER_QQ) {
  return path.join(ROOT, `${qq}.json`);
}

export function emptyProfile(qq = OWNER_QQ, name = '') {
  return { version: 1, qq: String(qq), name, circle: 'family', rhythm: null, stable: [], recent: [], ops: [] };
}

export function loadProfile(qq = OWNER_QQ) {
  const p = profilePath(qq);
  if (!fs.existsSync(p)) return emptyProfile(qq);
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    return { ...emptyProfile(qq), ...j, stable: j.stable || [], recent: j.recent || [], ops: j.ops || [] };
  } catch (e) {
    // 画像坏了不能让她带着坏数据说话：返回空画像并留痕，别 throw（唤醒注入 try/catch 兜不住全链路）
    try { fs.appendFileSync(OPS, JSON.stringify({ at: new Date().toISOString(), action: 'load-failed', qq: String(qq), error: e.message }) + '\n'); } catch {}
    return emptyProfile(qq);
  }
}

/** 写画像 = 事务：先备份、再写、再记 ops。禁止静默覆盖（MaiBot 的教训）。 */
export function saveProfile(profile, { reason = '', action = 'update' } = {}) {
  fs.mkdirSync(ROOT, { recursive: true });
  const p = profilePath(profile.qq);
  let before = null;
  if (fs.existsSync(p)) {
    before = fs.readFileSync(p, 'utf8');
    const bak = `${p}.bak-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
    fs.writeFileSync(bak, before, 'utf8');
  }
  const next = { ...profile, updatedAt: new Date().toISOString() };
  next.ops = [...(next.ops || []), { at: next.updatedAt, action, reason: String(reason).slice(0, 200) }].slice(-50);
  fs.writeFileSync(p, JSON.stringify(next, null, 1), 'utf8');
  fs.appendFileSync(OPS, JSON.stringify({
    at: next.updatedAt, action, qq: String(profile.qq), reason: String(reason).slice(0, 200),
    stableN: (next.stable || []).length, recentN: (next.recent || []).length,
  }) + '\n');
  return next;
}

/** 记一条候选事实。证据计数（Hindsight 范式）：同一 key+近似文本累加 evidence，
 *  够 3 次才升进 stable，否则只躺在 stable 里带 lowConfidence 标记、不进注入。 */
export function noteFact(profile, { key, text, source, now = Date.now() }) {
  if (!key || !text) throw new Error('key 和 text 必填');
  if (!source) throw new Error('source 必填——没来源的画像无法复核，一条学歪的会被反复召回带偏（learning 五道闸同款理由）');
  const st = profile.stable || (profile.stable = []);
  const hit = st.find((x) => x.key === key && similar(x.text, text));
  if (hit) {
    hit.evidence = (hit.evidence || 1) + 1;
    hit.confidence = confOf(hit.evidence);
    hit.lastConfirmedAt = new Date(now).toISOString();
    hit.sources = [...new Set([...(hit.sources || []), String(source).slice(0, 160)])].slice(-6);
    if (String(text).length > String(hit.text).length) hit.text = String(text).slice(0, 120);
    return { action: 'reinforce', item: hit };
  }
  // 同 key 但内容不同：不当新条目也不覆盖，记为「冲突候选」等人工判（Mem0 的 NOOP 思路）
  const sameKey = st.find((x) => x.key === key);
  if (sameKey) {
    sameKey.conflict = [...(sameKey.conflict || []), { text: String(text).slice(0, 120), source: String(source).slice(0, 160), at: new Date(now).toISOString() }].slice(-3);
    return { action: 'conflict', item: sameKey };
  }
  const item = {
    key, text: String(text).slice(0, 120), evidence: 1, confidence: confOf(1),
    sources: [String(source).slice(0, 160)],
    firstSeenAt: new Date(now).toISOString(), lastConfirmedAt: new Date(now).toISOString(),
    validUntil: null,
  };
  st.push(item);
  return { action: 'add', item };
}

const confOf = (n) => round(Math.min(0.95, 0.25 + 0.16 * (n - 1)), 2);

function similar(a, b) {
  const n = (s) => String(s || '').replace(/[\s，。、！？!?,.；;：:]/g, '');
  const x = n(a), y = n(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length < y.length ? x : y;
  const long = x.length < y.length ? y : x;
  // 中文短语 3 字就够判别（爱吃辣 / 爱吃辣的）；门槛设 4 会让「爱吃辣」和「爱吃辣的」分成两条，
  // 12-01 回归测出来当场修。再短的（2 字）不合并，避免「吃辣」把「爱吃辣」吃掉。
  return short.length >= 3 && long.includes(short);
}

/** 只在「最近确认为止」的窗口内算数：60 天没被确认过的结论降权（借 disposition 半衰期 + Zep valid_until）。 */
export function decayStable(profile, now = Date.now()) {
  for (const it of profile.stable || []) {
    if (it.validUntil && Date.parse(it.validUntil) < now) { it.confidence = 0; continue; }
    const last = Date.parse(it.lastConfirmedAt || it.firstSeenAt || 0);
    if (!Number.isFinite(last)) continue;
    const days = (now - last) / 86400000;
    if (days > 30) {
      const penalty = Math.min(0.5, (days - 30) / 120); // 30 天后每 120 天再降 0.5，地板 0.5 倍
      it.decayFactor = round(1 - penalty, 2);
    } else {
      it.decayFactor = 1;
    }
  }
  return profile;
}

/** recent 过期清理：临时计划不进画像（Pi 原则），过期直接丢掉不留在库里。 */
export function pruneRecent(profile, now = Date.now()) {
  profile.recent = (profile.recent || []).filter((r) => !r.expiresAt || Date.parse(r.expiresAt) > now);
  return profile;
}

/** 生成注入文本。零 token 原则：证据不足、过期、降权的不出现。 */
export function renderForPrompt(profile, { maxStable = 5, maxRecent = 2 } = {}) {
  const lines = [];
  const r = profile.rhythm;
  if (r && !r.empty && r.sampleDays >= 3) {
    const win = (r.peakWindows || []).slice(0, 2).join('、');
    const bits = [];
    if (win) bits.push(`最常在 ${win} 出现`);
    if (r.nightRate >= 0.4) bits.push(`${Math.round(r.nightRate * 100)}% 的天 0-3 点还在`);
    else if (r.earlyBird) bits.push(`${Math.round(r.morningRate * 100)}% 的天早上在线`);
    if (r.trend && r.trend !== '稳定' && r.trend !== '样本不足') bits.push(r.trend);
    if (bits.length) lines.push(`作息：${bits.join('；')}`);
  }
  const good = (profile.stable || [])
    .filter((x) => (x.evidence || 0) >= 3 && (x.confidence || 0) * (x.decayFactor ?? 1) >= 0.5 && !(x.validUntil && Date.parse(x.validUntil) < Date.now()))
    .sort((a, b) => (b.confidence * (b.decayFactor ?? 1)) - (a.confidence * (a.decayFactor ?? 1)))
    .slice(0, maxStable);
  if (good.length) lines.push(`记得：${good.map((x) => x.text).join('；')}`);
  const rec = (profile.recent || []).filter((x) => !x.expiresAt || Date.parse(x.expiresAt) > Date.now()).slice(-maxRecent);
  if (rec.length) lines.push(`近况：${rec.map((x) => x.text).join('；')}`);
  return lines.length ? lines.join('\n') : '';
}

export function ensureDir() { fs.mkdirSync(ROOT, { recursive: true }); return ROOT; }
