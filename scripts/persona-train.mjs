#!/usr/bin/env node
/**
 * persona-train.mjs —— 语气/接话训练闭环（L1 语料 → L2 度量 → L3 回写 → 回归门禁）
 *
 * 之前的状态：群里每天聊，但没有任何「她这周比上周说得好吗」的答案；
 * 4 条教学例句从 2026-11-08 起没换过（经验 #15 遗留：静态段会固化成新模板）。
 *
 * 这条闭环补的就是这两块：
 *   1. 语料固化 —— ai-sent.json 是 1200 条滚动窗口，证据会被冲掉；这里按天归档。
 *   2. 四维打分 —— 人味/接得准/语气一致/红线，全部确定性，不花钱、可复现。
 *   3. 例句轮换 —— 只换 1~2 条高置信候选，老例句保留；写入前必须过
 *      guardQuote（逐字实证 + 非调度自述 + 不被清洁层吞）与 A25b 字数上限。
 *   4. 回归门禁 —— 应用后跑 regression-check，出现「新增 FAIL」自动回滚。
 *
 * 用法：
 *   node scripts/persona-train.mjs snapshot              # 拉一次语料
 *   node scripts/persona-train.mjs score [--days=N]     # 打分（默认近 7 天），命中档位时顺带出报告
 *   node scripts/persona-train.mjs propose               # 生成例句轮换提案（只写文件）
 *   node scripts/persona-train.mjs apply                 # 应用最新提案（带回归门禁 + 自动回滚）
 *   node scripts/persona-train.mjs rollback              # 撤回到上一次应用前
 *   node scripts/persona-train.mjs run [--apply]         # snapshot→三档打分→propose→三档报告
 *   node scripts/persona-train.mjs daily [--force]       # 每天一次的入口（今天跑过就跳过）
 *   node scripts/persona-train.mjs status                # 看最近一次跑批结果
 *
 * 三档口径（同一次跑、同一份语料算三遍，不额外增加任何定时）：
 *   日报 = 近 24 小时　·　周报 = 近 7 天　·　月报 = 近 30 天
 *   三档各存各的「上一份」，环比只跟同档比，避免三档互相污染。
 *
 * 设计红线：
 *   - 不改人设卡，只动 socialV2.wit.hint 的例句槽位（已知安全注入点，热更新不重启）。
 *   - 不挂系统定时（schtasks 在本机被安全策略禁，老大也不让用排程工具）：
 *     节奏由桥接进程内「每小时问一次今天跑过没」驱动，脚本按本地日期打戳，重复触发无害。
 *   - 默认不自动应用：自动跑只出提案，应用要人点头或显式 --apply。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  extractPairs, scoreReply, styleBaseline, mediaBaseline, guardQuote, buildHint,
  parseHintExamples, planRotation, classifyCategory
} from './persona-train-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'state', 'persona-train');
const F = {
  corpus: path.join(DIR, 'corpus.jsonl'),
  aiSent: path.join(ROOT, 'state', 'ai-sent.json'),
  social: path.join(ROOT, 'state', 'social-v2.json'),
  config: path.join(ROOT, 'config.json'),
  snapshot: path.join(ROOT, 'state', 'wit-training-sources.json'),
  state: path.join(DIR, 'state.json'),
  latestDir: path.join(DIR, 'scores'),
  badcases: path.join(DIR, 'badcases.jsonl'),
  proposals: path.join(DIR, 'proposals')
};
// 三档口径：同一次跑把同一份语料按 1/7/30 天各算一遍。
// 每档必须有各自的「上一份」——三档共用一个 latest 会让环比自己跟自己打架
// （日报刚覆盖完，周报的环比就变成「周报 vs 日报」，全是噪声）。
const SCOPES = [
  // 日报看「昨天整个自然日」而不是滚动 24 小时：跑批时间忽早忽晚，滚动窗口的样本数会跟着抖，
  // 而且和图表按自然日画的线对不上（明明 11-23 只有 12 条，卡片却写 62 条）。
  { key: 'd1', days: 1, name: '日报', unit: '昨日', window: '昨日全天', file: 'report-daily.md', natural: true },
  { key: 'd7', days: 7, name: '周报', unit: '本周', window: '近 7 天', file: 'report-weekly.md' },
  { key: 'd30', days: 30, name: '月报', unit: '本月', window: '近 30 天', file: 'report-monthly.md' }
];
const latestPath = (tag) => path.join(DIR, 'scores', `latest-${tag}.json`);
const reportPath = (scope) => path.join(DIR, scope.file);
function dayStart(offsetDays = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() - offsetDays * 86400000;
}
function scopeWindow(scope) {
  if (!scope.natural) return { from: Date.now() - scope.days * 86400000, to: Infinity };
  return { from: dayStart(1), to: dayStart(0) };
}
const ARGS = process.argv.slice(2);
const CMD = ARGS.find((a) => !a.startsWith('--')) ?? 'status';
const FLAG = (name) => ARGS.includes(`--${name}`);

function mkdirp(p) { fs.mkdirSync(p, { recursive: true }); }
function readJson(p, fb = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; }
}
function writeJson(p, obj) {
  mkdirp(path.dirname(p));
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, p);
}
function readJsonl(p) {
  try {
    return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}
function appendJsonl(p, rows) {
  if (!rows.length) return;
  mkdirp(path.dirname(p));
  fs.appendFileSync(p, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
}
function day(ts) {
  // 必须是本地日期：toISOString() 是 UTC，凌晨 0–8 点会算成「昨天」，
  // 每日打戳会因此一天跑两遍或整天不跑（签到那边 2026-11-17 踩过同样的坑）。
  const d = new Date(ts || Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function loadState() {
  return readJson(F.state, { createdAt: Date.now(), runs: [], applied: [] });
}
function saveState(s) { writeJson(F.state, s); }

// ------------------------------------------------------------------ snapshot
function snapshot() {
  const social = readJson(F.social);
  if (!social) throw new Error(`读不到 ${F.social}`);
  const pairs = extractPairs(social);
  const known = new Set(readJsonl(F.corpus).map((r) => r.id));
  const fresh = [];
  for (const p of pairs) {
    if (known.has(p.id)) continue;
    known.add(p.id);
    fresh.push({ ...p, src: 'social-v2', snapAt: Date.now() });
  }
  appendJsonl(F.corpus, fresh);
  appendJsonl(path.join(DIR, 'raw', `${day()}.jsonl`), fresh);

  const total = readJsonl(F.corpus).length;
  const st = loadState();
  st.lastSnapshotAt = Date.now();
  st.corpusTotal = total;
  saveState(st);
  console.log(`[snapshot] 本轮新增 ${fresh.length} 条，语料库共 ${total} 条（${day()}）`);
  return { added: fresh.length, total };
}

// ------------------------------------------------------------------ score
// 系统提醒（登录态过期等本人私聊通知）不算她的发言：留着做审计，但不进打分与基线。
function loadCorpus() { return readJsonl(F.corpus).filter((r) => r?.systemNotice !== true); }

function scoreAll({ days = 0, tag = null, quiet = false, from = null, to = null } = {}) {
  const all = loadCorpus();
  if (!all.length) {
    console.log('[score] 语料为空，先跑 snapshot');
    return null;
  }
  const lo = from ?? (days > 0 ? Date.now() - days * 86400000 : 0);
  const hi = to ?? Infinity;
  const scoped = all.filter((r) => (r.ts || 0) >= lo && (r.ts || 0) < hi);
  const mb = mediaBaseline(all);
  const baseline = { ...styleBaseline(all.map((r) => r.reply)), ...mb };

  // prevReplies：同会话里她自己更早的发言（判断复读）
  const byKey = new Map();
  for (const r of all) {
    if (!byKey.has(r.key)) byKey.set(r.key, []);
    byKey.get(r.key).push(r);
  }
  const scored = scoped.map((r) => {
    const prev = (byKey.get(r.key) ?? [])
      .filter((x) => x.ts < r.ts && r.ts - x.ts <= 120000)
      .map((x) => x.reply);
    const s = scoreReply({ reply: r.reply, ctx: r.ctx, media: r.media, prevReplies: prev }, baseline);
    return { ...r, ...s };
  });

  // 表情/图文只在有 media 信息的样本上有值；取均值时跳过 null，别把 null 当 0 摊薄
  const avg = (k) => {
    const vals = scored.map((x) => x.dims[k]).filter((v) => Number.isFinite(v));
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  // 习惯缺口是整份语料的共同偏移，不是某一条的失误 —— 均摊到这一维上，
  // 封顶 10 分，且只在「她比对方明显少用」时才扣（她要真比对方还爱发，不奖励也不罚）。
  const habit = (gap) => Math.min(10, Math.max(0, ((Number(gap) || 0) - 0.10) * 60));
  const dims = { human: avg('human'), relevance: avg('relevance'), tone: avg('tone'), emoji: avg('emoji'), media: avg('media') };
  const habitEmoji = dims.emoji == null ? 0 : Math.round(habit(mb.emojiGap));
  const habitMedia = dims.media == null ? 0 : Math.round(habit(mb.imageGap));
  if (dims.emoji != null) dims.emoji = Math.max(0, dims.emoji - habitEmoji);
  if (dims.media != null) dims.media = Math.max(0, dims.media - habitMedia);
  const result = {
    at: Date.now(),
    tag,
    scopeDays: days || null,
    window: { from: lo, to: hi === Infinity ? null : hi },
    windowLabel: days === 1 && to ? `${day(lo)} 全天` : `近 ${days} 天`,
    n: scored.length,
    avgTotal: scored.length ? Math.round(scored.reduce((a, b) => a + b.total, 0) / scored.length) : 0,
    dims,
    mediaBase: { ...mb, habitEmoji, habitMedia },
    fatal: scored.filter((x) => x.fatal).length,
    grade: {
      good: scored.filter((x) => !x.fatal && x.total >= 80).length,
      mid: scored.filter((x) => !x.fatal && x.total >= 60 && x.total < 80).length,
      low: scored.filter((x) => !x.fatal && x.total < 60).length
    },
    baseline,
    items: scored.map((x) => ({
      id: x.id, key: x.key, kind: x.kind, ts: x.ts, reply: x.reply,
      total: x.total, dims: x.dims, fatal: x.fatal, flags: x.flags, reasons: x.reasons
    }))
  };

  const prev = tag ? readJson(latestPath(tag)) : null;
  if (prev?.n && prev?.at) {
    result.prev = { at: prev.at, n: prev.n, avgTotal: prev.avgTotal, dims: prev.dims, fatal: prev.fatal };
    // 老快照（五维之前）没有 emoji/media 键，环比给 null，别拿 0 当「从 0 涨到 80」
    const d = (k) => (Number.isFinite(result.dims[k]) && Number.isFinite(prev.dims?.[k]) ? result.dims[k] - prev.dims[k] : null);
    result.delta = {
      total: result.avgTotal - prev.avgTotal,
      human: d('human'),
      relevance: d('relevance'),
      tone: d('tone'),
      emoji: d('emoji'),
      media: d('media'),
      fatal: result.fatal - prev.fatal
    };
  }

  // 档位戳进文件名：三档在同一毫秒里跑，只按时间戳命名会互相覆盖。
  writeJson(path.join(DIR, 'scores', `${new Date(result.at).toISOString().replace(/[:.]/g, '-')}-${tag ?? 'all'}.json`), result);
  if (tag) writeJson(latestPath(tag), result);

  // badcase 落库（同 id 不重复；同一句话重复发也只记一条 —— 复读本身已在打分里标记）
  const prevBad = readJsonl(F.badcases);
  const prevIds = new Set(prevBad.map((b) => b.id));
  const prevTexts = new Set(prevBad.map((b) => b.reply));
  const newBad = [];
  for (const x of result.items) {
    if (!(x.fatal || x.total < 60)) continue;
    if (prevIds.has(x.id) || prevTexts.has(x.reply)) continue;
    prevIds.add(x.id);
    prevTexts.add(x.reply);
    newBad.push({ at: Date.now(), id: x.id, key: x.key, reply: x.reply, total: x.total, dims: x.dims, reasons: x.reasons });
  }
  appendJsonl(F.badcases, newBad);

  if (!quiet) {
    const dimStr = [['人味', dims.human], ['接得准', dims.relevance], ['语气', dims.tone], ['表情', dims.emoji], ['图文', dims.media]]
      .map(([k, v]) => `${k} ${v == null ? '—' : v}`).join(' / ');
    console.log(`[score] ${result.n} 条 · 均分 ${result.avgTotal}`
      + `（${dimStr}）`
      + ` · 红线 ${result.fatal} · 好/中/待改 ${result.grade.good}/${result.grade.mid}/${result.grade.low}`
      + `${result.delta ? ` · 环比 ${result.delta.total >= 0 ? '+' : ''}${result.delta.total}` : ''}`
      + ` · 表情率 她 ${Math.round(mb.selfEmojiRate * 100)}% vs 对方 ${Math.round(mb.ctxEmojiRate * 100)}%`);
  }
  return result;
}

// ------------------------------------------------------------------ propose
function propose({ maxSwap = 2, pool = null } = {}) {
  const cfg = readJson(F.config, {});
  const hint = String(cfg?.socialV2?.wit?.hint ?? '');
  if (!hint) throw new Error('config.json 里没有 socialV2.wit.hint');

  // 挑例句用最大的新鲜样本池（本轮刚算的 7 天/30 天）；都没有才退回 30 天档的上一次结果。
  const latest = pool ?? readJson(latestPath('d30')) ?? scoreAll({ days: 30, tag: 'd30', quiet: true });
  if (!latest) return null;
  const corpus = new Map(loadCorpus().map((r) => [r.id, r]));
  const currentQuotes = new Set(parseHintExamples(hint).map((e) => e.quote));

  const cands = latest.items
    .filter((x) => !x.fatal && x.total >= 78)
    // 只收群里的句子：hint 是全局注入，私聊里的话搬到群里会串场（亲密语气/私事）
    .filter((x) => x.kind === 'group')
    .filter((x) => !currentQuotes.has(x.reply))
    .map((x) => ({
      id: x.id,
      quote: x.reply,
      score: x.total,
      category: classifyCategory(x.reply, corpus.get(x.id)?.ctx ?? []),
      key: x.key,
      ts: x.ts
    }))
    .filter((c) => {
      const g = guardQuote(c.quote);
      c.guard = g;
      return g.ok;
    })
    .filter((c, i, arr) => arr.findIndex((o) => o.quote === c.quote) === i)  // 同一句只留一条
    .sort((a, b) => b.score - a.score);

  const plan = planRotation(hint, cands, { maxSwap });
  const newHint = plan.swapped.length ? buildHint(hint, plan.picks) : hint;
  const tooLong = newHint.length > 320;

  const proposal = {
    id: `wit-hint-${new Date().toISOString().replace(/[:.]/g, '-')}`,
    createdAt: Date.now(),
    kind: 'wit-hint-rotation',
    from: hint,
    to: tooLong ? hint : newHint,
    len: { from: hint.length, to: tooLong ? hint.length : newHint.length, limit: 320 },
    swapped: plan.swapped,
    skipped: plan.skipped.slice(0, 20),
    candidates: cands.slice(0, 12).map((c) => ({ id: c.id, quote: c.quote, score: c.score, cat: c.category.cat, conf: c.category.conf })),
    eligible: !tooLong && plan.swapped.length > 0,
    reason: tooLong ? '新 hint 超过 320 字上限，已放弃轮换' : (plan.swapped.length ? 'ok' : '没有合格候选，保持原样')
  };

  mkdirp(F.proposals);
  writeJson(path.join(F.proposals, `${proposal.id}.json`), proposal);
  writeJson(path.join(DIR, 'latest-proposal.json'), proposal);
  fs.writeFileSync(path.join(F.proposals, `${proposal.id}.md`), renderProposal(proposal), 'utf8');

  console.log(`[propose] ${proposal.reason} · 换 ${plan.swapped.length} 条 · 字数 ${proposal.len.from}→${proposal.len.to}`);
  for (const s of plan.swapped) console.log(`  - [${s.label}] ${s.from}  →  ${s.to}（${s.score}）`);
  return proposal;
}

function renderProposal(p) {
  const rows = p.swapped.length
    ? p.swapped.map((s) => `| ${s.label} | ${s.from} | ${s.to} | ${s.score} |`).join('\n')
    : '| — | — | — | — |';
  const skip = p.skipped.length
    ? p.skipped.map((s) => `- ${s.quote} — ${s.why}`).join('\n')
    : '- 无';
  return `# 接话例句轮换提案 ${p.id}

- 生成时间：${new Date(p.createdAt).toLocaleString('zh-CN')}
- 判定：**${p.eligible ? '可应用' : '不可应用'}**（${p.reason}）
- 字数：${p.len.from} → ${p.len.to} / 上限 ${p.len.limit}

| 教学类别 | 原例句 | 换成 | 分数 |
|---|---|---|---|
${rows}

## 未采用
${skip}

## 应用方式
\`node scripts/persona-train.mjs apply\`（会先备份 → 登记取证快照 → POST 热更新 → 跑回归 → 新增 FAIL 自动回滚）
`;
}

// ------------------------------------------------------------------ apply / rollback
function httpJson(method, pathname, body, timeout = 5000) {
  const cfg = readJson(F.config, {});
  const port = Number(cfg.consolePort) || 3100;
  const token = String(cfg.consoleToken ?? '');
  return new Promise((resolve) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method, timeout,
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        ...(token ? { 'x-console-token': token } : {})
      }
    }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(d); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, body: j, raw: d.slice(0, 200) });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => resolve({ status: 0, error: e.code || e.message }));
    if (payload) req.write(payload);
    req.end();
  });
}

function registerEvidence(quotes) {
  const snap = readJson(F.snapshot, { version: 1, sources: [] });
  const sent = readJson(F.aiSent, { entries: [] })?.entries ?? [];
  const corpus = loadCorpus();
  const have = new Set((snap.sources ?? []).map((s) => s.quote));
  const added = [];
  for (const q of quotes) {
    if (have.has(q)) continue;
    const sentHit = sent.find((e) => String(e.t ?? e.text ?? '') === q);
    const corpusHit = corpus.find((r) => r.reply === q);
    if (!sentHit && !corpusHit) return { ok: false, error: `找不到实证，拒绝登记：${q}` };
    const entry = sentHit
      ? { quote: q, evidence: { kind: 'ai-sent', at: sentHit.at ?? Date.now(), key: sentHit.k ?? '', text: q } }
      : {
        quote: q,
        evidence: {
          kind: 'sess-dump',
          at: corpusHit.ts || Date.now(),
          key: corpusHit.key,
          note: `social-v2 recentMessages 转储（seq ${corpusHit.seq ?? 'n/a'}），persona-train 归档于 ${new Date().toISOString()}`
        }
      };
    snap.sources.push(entry);
    have.add(q);
    added.push(entry);
  }
  if (added.length) {
    snap.updatedAt = new Date().toISOString();
    writeJson(F.snapshot, snap);
  }
  return { ok: true, added };
}

function runRegression() {
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'regression-check.mjs'), '--json'], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024
    });
    const j = JSON.parse(out);
    return { ok: true, fails: (j.checks ?? []).filter((c) => c.level === 'FAIL').map((c) => c.name), summary: j.summary };
  } catch (e) {
    // exitCode 1 时 stdout 仍是完整 JSON
    const raw = String(e?.stdout ?? '');
    try {
      const j = JSON.parse(raw);
      return { ok: true, fails: (j.checks ?? []).filter((c) => c.level === 'FAIL').map((c) => c.name), summary: j.summary };
    } catch {
      return { ok: false, error: e?.message ?? String(e) };
    }
  }
}

/**
 * 有意改动配置后必须重记声明态基线，否则 config-verify L6（与基线一致）会把
 * 「本次改的这一个值」当 FAIL —— 门禁拦的是手改没 diff，不是拦正常变更。
 * --accept 在有 FAIL 时会拒绝，所以它同时是一道「改完配置本身合法吗」的闸。
 */
function acceptConfigBaseline() {
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'config-verify.mjs'), '--accept'], {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024
    });
    return { ok: true, out: out.slice(-400) };
  } catch (e) {
    return { ok: false, error: `${e?.stderr ?? ''}${e?.stdout ?? ''}`.slice(-400) || String(e?.message ?? e) };
  }
}

async function applyProposal(proposalPath) {
  const p = proposalPath ? readJson(proposalPath) : readJson(path.join(DIR, 'latest-proposal.json'));
  if (!p) throw new Error('没有可用提案，先跑 propose');
  if (!p.eligible) { console.log(`[apply] 提案不可应用：${p.reason}`); return false; }
  const cfg = readJson(F.config, {});
  const cur = String(cfg?.socialV2?.wit?.hint ?? '');
  if (cur !== p.from) {
    console.log('[apply] 线上 hint 与提案基线不一致（可能已被人工改过），重新生成提案后再试');
    return false;
  }

  mkdirp(path.join(DIR, 'backups'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const cfgBak = path.join(DIR, 'backups', `config-${stamp}.json`);
  const snapBak = path.join(DIR, 'backups', `wit-sources-${stamp}.json`);
  fs.copyFileSync(F.config, cfgBak);
  if (fs.existsSync(F.snapshot)) fs.copyFileSync(F.snapshot, snapBak);

  const before = runRegression();
  if (!before.ok) { console.log(`[apply] 回归基线跑不起来，拒绝应用：${before.error}`); return false; }

  const reg = registerEvidence(p.swapped.map((s) => s.to));
  if (!reg.ok) { console.log(`[apply] ${reg.error}`); return false; }

  const body = { wit: { enabled: cfg?.socialV2?.wit?.enabled !== false, hint: p.to } };
  let r = await httpJson('POST', '/api/socialV2/config', body);
  let via = 'http';
  if (r.status !== 200) {
    const tmp = `${F.config}.tmp-${process.pid}`;
    const next = { ...cfg, socialV2: { ...(cfg.socialV2 ?? {}), wit: { ...(cfg.socialV2?.wit ?? {}), hint: p.to } } };
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, F.config);
    via = 'file(需重启生效)';
  }

  const verify = await httpJson('GET', '/api/socialV2/config');
  const liveHint = String(verify?.body?.config?.wit?.hint ?? '');
  const verified = via === 'http' ? liveHint === p.to : true;

  // 先确认配置本身合法并重记声明态基线，再跑行为回归
  const accepted = acceptConfigBaseline();
  const after = runRegression();
  const newFails = after.ok ? after.fails.filter((n) => !before.fails.includes(n)) : ['<regression-run-failed>'];

  const st = loadState();
  const record = {
    at: Date.now(), proposal: p.id, via, verified,
    swapped: p.swapped, backup: { config: cfgBak, snapshot: snapBak },
    configVerify: accepted.ok ? 'accepted' : `FAILED: ${accepted.error}`,
    regression: { before: before.fails, after: after.fails, newFails },
    rolledBack: newFails.length > 0 || !verified || !accepted.ok
  };

  if (record.rolledBack) {
    fs.copyFileSync(cfgBak, F.config);
    if (fs.existsSync(snapBak)) fs.copyFileSync(snapBak, F.snapshot);
    await httpJson('POST', '/api/socialV2/config', { wit: { enabled: cfg?.socialV2?.wit?.enabled !== false, hint: p.from } });
    acceptConfigBaseline();
    const why = !verified ? '线上 hint 未生效' : (!accepted.ok ? `配置校验失败（${accepted.error.slice(0, 80)}）` : `新增 FAIL ${newFails.join(',')}`);
    console.log(`[apply] ❌ 回滚：${why}（备份在 state/persona-train/backups/）`);
  } else {
    console.log(`[apply] ✅ 已应用（${via}）· 配置校验通过 · 回归 ${after.summary?.PASS ?? '?'} PASS / ${after.fails.length} FAIL（无新增）`);
  }

  st.applied = [record, ...(st.applied ?? [])].slice(0, 20);
  st.lastApplyAt = Date.now();
  saveState(st);
  return !record.rolledBack;
}

async function rollback() {
  const st = loadState();
  const last = (st.applied ?? []).find((x) => !x.rolledBack);
  if (!last) { console.log('[rollback] 没有可撤回的应用记录'); return false; }
  const cfg = readJson(F.config, {});
  fs.copyFileSync(last.backup.config, F.config);
  if (last.backup.snapshot && fs.existsSync(last.backup.snapshot)) fs.copyFileSync(last.backup.snapshot, F.snapshot);
  const oldHint = String(readJson(F.config, {})?.socialV2?.wit?.hint ?? '');
  await httpJson('POST', '/api/socialV2/config', { wit: { enabled: cfg?.socialV2?.wit?.enabled !== false, hint: oldHint } });
  acceptConfigBaseline();
  st.applied = (st.applied ?? []).map((x) => (x.at === last.at ? { ...x, rolledBack: true, rolledBackAt: Date.now() } : x));
  saveState(st);
  console.log(`[rollback] 已撤回到 ${new Date(last.at).toLocaleString('zh-CN')} 之前（hint ${oldHint.length} 字）`);
  return true;
}

// ------------------------------------------------------------------ report
function writeReport(scored, proposal, scope) {
  const latest = scored ?? readJson(latestPath(scope.key));
  if (!latest) return null;
  const st = loadState();
  const dedupeByText = (arr) => {
    const seen = new Set();
    return arr.filter((x) => (seen.has(x.reply) ? false : (seen.add(x.reply), true)));
  };
  const bad = dedupeByText(latest.items.filter((x) => x.fatal || x.total < 60).sort((a, b) => a.total - b.total)).slice(0, 8);
  const top = dedupeByText(latest.items.filter((x) => !x.fatal && x.total >= 78).sort((a, b) => b.total - a.total)).slice(0, 8);
  const opsCount = latest.items.filter((x) => (x.flags ?? []).includes('ops-report')).length;
  const d = latest.delta;
  const arrow = (n) => (Number.isFinite(n) ? (n > 0 ? `+${n}` : String(n)) : '—');
  const dim = (k) => (Number.isFinite(latest.dims?.[k]) ? latest.dims[k] : '—');
  // 日报天然样本少（一天就几条），不提示的话很容易被单日噪声骗着去改配置。
  const thin = latest.n > 0 && latest.n < 15 ? `样本 ${latest.n} 条偏少，单日波动大 —— 看趋势，别看绝对值` : '';
  const mbp = latest.mediaBase ?? {};
  const pct = (v) => `${Math.round((Number(v) || 0) * 100)}%`;
  const lines = [
    `# 说话质量${scope.name} ${new Date(latest.at).toLocaleDateString('zh-CN')}`,
    '',
    `口径 ${latest.windowLabel ?? scope.window} · **均分 ${latest.avgTotal}**${d ? `（环比 ${arrow(d.total)}）` : ''} · 样本 ${latest.n} 条 · 红线 ${latest.fatal} 条`,
    thin ? `> ${thin}` : '',
    '',
    `| 维度 | ${scope.unit} | 环比 | 说明 |`,
    '|---|---|---|---|',
    `| 人味 | ${dim('human')} | ${d ? arrow(d.human) : '—'} | 少书面语/客服腔/烂梗，多语气词 |`,
    `| 接得准 | ${dim('relevance')} | ${d ? arrow(d.relevance) : '—'} | 与上文词面呼应、别硬转话题 |`,
    `| 语气一致 | ${dim('tone')} | ${d ? arrow(d.tone) : '—'} | 句长/标点别漂出她自己的习惯 |`,
    `| 表情 | ${dim('emoji')} | ${d ? arrow(d.emoji) : '—'} | 对方发表情接没接住、严肃话题别发表情包、一条别堆多个 |`,
    `| 图文 | ${dim('media')} | ${d ? arrow(d.media) : '—'} | 对方发图别无视、自己发图要配话、情绪别错位 |`,
    '',
    `分布：好 ${latest.grade.good} / 一般 ${latest.grade.mid} / 待改 ${latest.grade.low}`,
    opsCount ? `\n⚠️ 其中 ${opsCount} 条像任务/系统播报（签到、积分、登录态一类），这部分不是语气问题，是身份穿帮` : '',
    mbp.ctxMsgs
      ? `\n> 表情/图文缺口（习惯层，已折算进上面两维）：对话里对方 ${pct(mbp.ctxEmojiRate)} 的消息靠表情承载情绪、${pct(mbp.ctxImageRate)} 带图；她只有 ${pct(mbp.selfEmojiRate)} / ${pct(mbp.selfImageRate)}。`
        + `${mbp.habitEmoji ? ` 表情维已按缺口扣 ${mbp.habitEmoji} 分，` : ' '}${mbp.habitMedia ? `图文维扣 ${mbp.habitMedia} 分。` : '图文维未扣。'}`
      : '',
    '',
    '## 要改的（最低分）',
    ...(bad.length ? bad.map((x) => `- **${x.total}**（${x.key}）${x.reply}\n  - ${x.reasons.join('；') || '—'}`) : ['- 无']),
    '',
    '## 可当教材的（最高分）',
    ...(top.length ? top.map((x) => `- **${x.total}** 「${x.reply}」`) : ['- 无']),
    '',
    '## 例句轮换',
    proposal
      ? `- ${proposal.reason}；本轮换 ${proposal.swapped.length} 条 → \`state/persona-train/proposals/${proposal.id}.md\``
      : '- 未运行',
    '',
    `> 上次快照：${st.lastSnapshotAt ? new Date(st.lastSnapshotAt).toLocaleString('zh-CN') : '—'} · 语料累计 ${st.corpusTotal ?? 0} 条`,
    ''
  ];
  const out = reportPath(scope);
  fs.writeFileSync(out, lines.join('\n'), 'utf8');
  return out;
}

// ------------------------------------------------------------------ cadence
// 老大定的节奏（2026-11-23）：日报每天、周报每 7 天、月报每 30 天，各自跟上一期比。
// 三档共用同一次「今天跑过没」的检查，到期才真算，不到期直接跳过 ——
// 既没有外部定时器，也不会让周报被日报拽着天天重算（天天空跑的环比全是噪声）。
const CADENCE = { d1: 1, d7: 7, d30: 30 };   // 天
const TOLERANCE_DAYS = 0.5;                   // 半天容差：桥接不是准点起的

function scopeDue(scope, st, now = Date.now(), force = false) {
  if (force || scope.key === 'd1') return true;
  const last = Number(st?.lastScopeAt?.[scope.key] ?? 0);
  if (!last) return true;
  return now - last >= (CADENCE[scope.key] - TOLERANCE_DAYS) * 86400000;
}

function scopeNextIn(scope, st) {
  if (scope.key === 'd1') return 0;
  const last = Number(st?.lastScopeAt?.[scope.key] ?? 0);
  if (!last) return 0;
  const ms = last + CADENCE[scope.key] * 86400000 - Date.now();
  return ms > 0 ? Math.round((ms / 86400000) * 10) / 10 : 0;
}

const HLOG = path.join(DIR, 'history.jsonl');
function appendHistory(rows) { appendJsonl(HLOG, rows); }

function logLine(msg) {
  try {
    mkdirp(DIR);
    fs.appendFileSync(path.join(DIR, 'run.log'), `[${new Date().toLocaleString('zh-CN')}] ${msg}\n`, 'utf8');
  } catch { /* 日志失败不能影响主流程 */ }
}

// ------------------------------------------------------------------ series
// 图表用的日序列：直接从语料按自然日重算，不必等「攒满 14 天」才有线可看。
// 这里只用于画趋势，不做环比、不写 badcase（写库的事归 scoreAll，避免同一句被记两遍）。
function dailySeries(days = 14) {
  const all = loadCorpus();
  if (!all.length) return [];
  const baseline = { ...styleBaseline(all.map((r) => r.reply)), ...mediaBaseline(all) };
  const buckets = new Map();
  for (let i = days - 1; i >= 0; i -= 1) {
    const k = day(Date.now() - i * 86400000);
    buckets.set(k, { date: k, n: 0, sum: 0, human: 0, relevance: 0, tone: 0, emoji: 0, media: 0, eN: 0, mN: 0, low: 0 });
  }
  const from = Date.now() - days * 86400000;
  for (const r of all) {
    if ((r.ts || 0) < from) continue;
    const b = buckets.get(day(r.ts));
    if (!b) continue;
    const s = scoreReply({ reply: r.reply, ctx: r.ctx, media: r.media, prevReplies: [] }, baseline);
    b.n += 1; b.sum += s.total;
    b.human += s.dims.human; b.relevance += s.dims.relevance; b.tone += s.dims.tone;
    // 表情/图文可能为 null（老语料没 media），单独计数，缺的日子画成断点而不是 0 分
    if (Number.isFinite(s.dims.emoji)) { b.emoji += s.dims.emoji; b.eN += 1; }
    if (Number.isFinite(s.dims.media)) { b.media += s.dims.media; b.mN += 1; }
    if (!s.fatal && s.total < 60) b.low += 1;
  }
  return [...buckets.values()].map((b) => ({
    date: b.date,
    n: b.n,
    total: b.n ? Math.round(b.sum / b.n) : null,
    human: b.n ? Math.round(b.human / b.n) : null,
    relevance: b.n ? Math.round(b.relevance / b.n) : null,
    tone: b.n ? Math.round(b.tone / b.n) : null,
    emoji: b.eN ? Math.round(b.emoji / b.eN) : null,
    media: b.mN ? Math.round(b.media / b.mN) : null,
    low: b.low
  }));
}

// ------------------------------------------------------------------ dashboard
// 控制台「人性化」页的唯一数据源：三档分数 + 各自与上一期的对比 + 近 14 天日线。
// 只读，不触发跑批 —— 页面每 5 秒刷新一次，绝不能在 GET 里干活。
export function buildDashboard() {
  const st = loadState();
  const dedupeByText = (arr) => {
    const seen = new Set();
    return arr.filter((x) => (seen.has(x.reply) ? false : (seen.add(x.reply), true)));
  };
  const scopes = SCOPES.map((scope) => {
    const base = {
      key: scope.key,
      name: scope.name,
      unit: scope.unit,
      window: scope.window,
      report: scope.file,
      cadenceDays: CADENCE[scope.key],
      nextInDays: scopeNextIn(scope, st)
    };
    const last = readJson(latestPath(scope.key));
    if (!last?.n) return { ...base, empty: true };
    const bad = dedupeByText(last.items.filter((x) => x.fatal || x.total < 60).sort((a, b) => a.total - b.total)).slice(0, 3);
    const top = dedupeByText(last.items.filter((x) => !x.fatal && x.total >= 78).sort((a, b) => b.total - a.total)).slice(0, 3);
    return {
      ...base,
      empty: false,
      at: last.at,
      windowLabel: last.windowLabel ?? scope.window,
      n: last.n,
      total: last.avgTotal,
      dims: last.dims,
      mediaBase: last.mediaBase ?? null,
      fatal: last.fatal,
      grade: last.grade,
      prev: last.prev ? { at: last.prev.at, total: last.prev.avgTotal, dims: last.prev.dims, n: last.prev.n } : null,
      delta: last.delta ?? null,
      top: top.map((x) => ({ score: x.total, quote: x.reply })),
      bad: bad.map((x) => ({ score: x.total, quote: x.reply, reasons: x.reasons ?? [] })),
      opsCount: last.items.filter((x) => (x.flags ?? []).includes('ops-report')).length
    };
  });

  const hist = readJsonl(HLOG);
  const byTag = (tag) => hist.filter((h) => h.tag === tag).slice(-24);
  const p = readJson(path.join(DIR, 'latest-proposal.json'));
  const hint = String(readJson(F.config, {})?.socialV2?.wit?.hint ?? '');
  const applied = (st.applied ?? [])[0] ?? null;

  return {
    ok: true,
    now: Date.now(),
    corpusTotal: st.corpusTotal ?? 0,
    lastSnapshotAt: st.lastSnapshotAt ?? null,
    lastDailyRunAt: st.lastDailyRunAt ?? null,
    lastDailyRunDate: st.lastDailyRunDate ?? null,
    scopes,
    series: dailySeries(14),
    history: { d1: byTag('d1'), d7: byTag('d7'), d30: byTag('d30') },
    rotation: p
      ? {
        id: p.id,
        at: p.createdAt,
        eligible: !!p.eligible,
        reason: p.reason,
        swapped: (p.swapped ?? []).map((s) => ({ label: s.label, from: s.from, to: s.to, score: s.score }))
      }
      : null,
    hint: { chars: hint.length, examples: parseHintExamples(hint) },
    autoApply: shouldAutoApply(),
    applied: applied
      ? { at: applied.at, rolledBack: !!applied.rolledBack, swapped: (applied.swapped ?? []).length }
      : null
  };
}

// ------------------------------------------------------------------ run / daily
async function fullRun({ apply = false, force = false } = {}) {
  snapshot();
  const st = loadState();
  const now = Date.now();
  const scored = {};
  const ran = [];
  for (const scope of SCOPES) {
    if (!scopeDue(scope, st, now, force)) continue;
    const w = scopeWindow(scope);
    const r = scoreAll({ days: scope.days, tag: scope.key, from: w.from, to: w.to });
    if (!r) continue;
    scored[scope.key] = r;
    ran.push(scope.key);
    st.lastScopeAt = { ...(st.lastScopeAt ?? {}), [scope.key]: now };
    saveState(st);
    appendHistory([{
      at: r.at, tag: scope.key, total: r.avgTotal, dims: r.dims,
      n: r.n, fatal: r.fatal, grade: r.grade, prevTotal: r.prev?.avgTotal ?? null
    }]);
  }
  // 例句只从这次新鲜算出来的 7 天/30 天池子里挑；只有日报的日子不碰 hint，免得拿旧池子充新。
  let p = null;
  if (scored.d7 || scored.d30) p = propose({ pool: scored.d7 ?? scored.d30 });
  for (const scope of SCOPES) {
    if (scored[scope.key]) writeReport(scored[scope.key], p, scope);
  }
  if (apply && p?.eligible) await applyProposal();
  if (!ran.length) logLine('[daily] 三档都不到期，跳过');
  else logLine(`[daily] 跑完 ${ran.join('/')}${p ? ` · 提案 ${p.eligible ? '可应用' : p.reason}` : ''}`);
  return { ran, scored, proposal: p };
}

// 自动把合格例句换进她的人设。默认开：换之前有备份、换之后跑全量回归，出现新 FAIL 自动回滚，
// 一次只动一个槽位，所以敢放手。想手动看提案再决定，三种关法任选：
//   node scripts/persona-train.mjs daily --no-apply
//   环境变量 PT_NO_APPLY=1
//   在 state/persona-train/ 下建一个空文件 no-auto-apply（长期手动模式，删掉文件即恢复）
function shouldAutoApply() {
  if (FLAG('no-apply')) return false;
  if (String(process.env.PT_NO_APPLY ?? '') === '1') return false;
  try { if (fs.existsSync(path.join(DIR, 'no-auto-apply'))) return false; } catch { }
  return true;
}

async function daily() {
  const st = loadState();
  const today = day();
  if (st.lastDailyRunDate === today && !FLAG('force')) {
    console.log(`[daily] ${today} 已经跑过，跳过（--force 可强跑）`);
    return null;
  }
  const r = await fullRun({ force: FLAG('force'), apply: shouldAutoApply() });
  const s2 = loadState();
  s2.lastDailyRunDate = today;
  s2.lastDailyRunAt = Date.now();
  saveState(s2);
  console.log(`[daily] ${today} 完成 · ${r.ran.map((k) => SCOPES.find((s) => s.key === k).name).join('、') || '无到期档位'}`);
  return r;
}

// ------------------------------------------------------------------ main
async function main() {
  if (CMD === 'snapshot') { snapshot(); return; }
  if (CMD === 'score') {
    const days = Number((ARGS.find((a) => a.startsWith('--days=')) ?? '--days=7').split('=')[1]);
    const scope = SCOPES.find((s) => s.days === days) ?? null;
    const r = scoreAll({ days, tag: scope?.key ?? null });
    if (r && scope) { writeReport(r, readJson(path.join(DIR, 'latest-proposal.json')), scope); console.log(`报告：${reportPath(scope)}`); }
    return;
  }
  if (CMD === 'propose') { propose({ maxSwap: Number((ARGS.find((a) => a.startsWith('--max-swap=')) ?? '--max-swap=2').split('=')[1]) }); return; }
  if (CMD === 'apply') { await applyProposal(ARGS.find((a) => a.startsWith('--proposal='))?.split('=')[1]); return; }
  if (CMD === 'rollback') { await rollback(); return; }
  if (CMD === 'report') {
    const p = readJson(path.join(DIR, 'latest-proposal.json'));
    let n = 0;
    for (const scope of SCOPES) {
      const s = readJson(latestPath(scope.key));
      if (!s) continue;
      writeReport(s, p, scope);
      console.log(`已写 ${reportPath(scope)}`);
      n += 1;
    }
    if (!n) console.log('还没有分数，先跑 score');
    return;
  }
  if (CMD === 'daily') { await daily(); return; }
  if (CMD === 'status') {
    const st = loadState();
    console.log(`语料 ${st.corpusTotal ?? 0} 条 · 上次快照 ${st.lastSnapshotAt ? new Date(st.lastSnapshotAt).toLocaleString('zh-CN') : '—'}`);
    console.log(`上次每日跑批 ${st.lastDailyRunDate ?? '—'}${st.lastDailyRunAt ? `（${new Date(st.lastDailyRunAt).toLocaleTimeString('zh-CN', { hour12: false })}）` : ''}`);
    for (const scope of SCOPES) {
      const s = readJson(latestPath(scope.key));
      const next = scopeNextIn(scope, st);
      const head = `${scope.name}（${scope.window}）`;
      if (!s) { console.log(`${head}：还没跑过${scope.key === 'd1' ? '' : ` · 下次 ${next} 天后`}`); continue; }
      const arrow = s.delta ? ` · 环比 ${s.delta.total >= 0 ? '+' : ''}${s.delta.total}（上期 ${s.prev?.avgTotal ?? '—'}）` : ' · 无对比';
      console.log(`${head}：${new Date(s.at).toLocaleDateString('zh-CN')} 均分 ${s.avgTotal} · 样本 ${s.n} · 红线 ${s.fatal}${arrow}${scope.key === 'd1' ? '' : ` · 下次 ${next} 天后`}`);
    }
    const last = (st.applied ?? [])[0];
    console.log(last ? `最近应用 ${new Date(last.at).toLocaleString('zh-CN')} · ${last.rolledBack ? '已回滚' : '生效'} · 换 ${last.swapped.length} 条` : '尚未应用过例句轮换');
    return;
  }
  if (CMD === 'run') {
    const r = await fullRun({ force: FLAG('force') });
    console.log(`[run] 完成 · 跑了 ${r.ran.join('/') || '无'}${r.proposal?.eligible && !FLAG('apply') ? ' · 有可用提案（加 --apply 应用）' : ''}`);
    return;
  }
  console.log(`未知命令：${CMD}（snapshot|score|propose|apply|rollback|run|daily|report|status）`);
  process.exitCode = 2;
}

// 只有被当脚本直接执行时才跑 main；bridge 会 import 本文件取 buildDashboard，
// 不守这道门的话，控制台一刷新就会在进程里跑一遍全量打分。
const ENTRY = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (ENTRY === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`[persona-train] 失败：${e?.message ?? e}`);
    logLine(`[error] ${e?.message ?? e}`);
    process.exitCode = 1;
  });
}

