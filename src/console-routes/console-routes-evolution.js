// 从 src/bridge.js 第 19405-19799 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成）。
// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。
// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例（cfg / STATE_DIR / store 实例 / sendJson）从 deps 注入。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeTaste } from '../taste/taste-lib.js';
import { ensureIdentitySnapshot, compareIdentity } from '../identity/identity-snapshot-lib.js';
import { listLearning } from '../learning-lib.js';
import { resolveConstitutionConfig, loadConstitution, buildConstitutionBlock, readAudit, verifyAuditChain } from '../constitution-lib.js';
import { resolveDispositionConfig, describeDisposition, buildDispositionGrowth } from '../disposition-lib.js';
import { resolveExperienceConfig, loadExperiences, metabolismSummary, effectiveMaxItems } from '../experience/experience-lib.js';
import { resolveFeedbackConfig, readUsage } from '../experience/experience-feedback.js';
import { selfOverview } from '../self/self-lib.js';

export function createEvolutionRoutes(deps) {
  const { cfg, STATE_DIR, ROOT, tasteStore, tasteCfg, peopleEmotion, readRoleState, roleFilePath, sendJson } = deps;
  return async function handler(req, url) {
    if (!(req.method === 'GET' && url.pathname === '/api/console/evolution')) return false;
    try {
      const ecfg = resolveExperienceConfig(cfg);
      // L1 策略经验（全量）
      const exp = loadExperiences(STATE_DIR, ecfg);
      const experiences = normalizeExperienceItems(exp.items);
      // L2 动态人格（全量）
      const persona = collectPersona(STATE_DIR);
      // L0 宪法状态
      const constitution = collectConstitution(ROOT, cfg);
      // 审计链概览
      const audit = collectAudit(ROOT);
      // 学习活跃度（读 history.jsonl 统计）
      const activity = collectActivity(STATE_DIR);
      // ── 她到底改了什么（2026-11-21 老大要求「简单明了」，不必翻 JSON）──
      // L1 经验：history.jsonl 记的是 add/decay 动作 + 全量 id 快照。按 id 追踪，
      // 就能还原每条经验的完整一生：哪轮写的、哪轮被挤掉。被挤掉的内容本身不在
      // history 里，所以退回去读历史快照状态文件（有就补原文）。
      const changes = buildExperienceChanges(STATE_DIR, experiences);
      appendPersonaChanges(STATE_DIR, changes);
      changes.sort((x, y) => (y.at || 0) - (x.at || 0));

      // 「被挤掉」的条目内容已经不在库里了，历史快照也可能没有。
      // 与其在控制台留一行空白，不如直接把没内容的丢弃 —— 老大要的是
      // 看懂她改了什么，一行空的"被挤掉"只会让人以为页面坏了。
      const visibleChanges = filterVisibleChanges(changes);

      // ── 她长成什么样了（2026-11-27）：性情轨迹 / 好恶兴趣 / 情绪底色 / 合并时间线 ──
      // 这一块回答的是"后天影响"本身：不是她记住了什么，而是她被经历改成了什么样。
      // 全部只读聚合，出错各自降级，不拖垮上面的经验/人格面板。
      const growth = { disposition: null, taste: null, emotion: null, timeline: [] };
      Object.assign(growth, collectDispositionView(STATE_DIR, cfg));
      Object.assign(growth, collectTasteView(tasteStore, tasteCfg));
      // ── 经验到底用得上吗（2026-12-06 B 期）──────────────────────────
      // 回答「注入的东西有没有被验证」：命中率 / 被用上 / 判错 / 沉默。
      // 数据源全是本地账本（inject-stats + usage），纯读，不新增模型调用。
      Object.assign(growth, collectFeedbackView(STATE_DIR, cfg, exp));
      Object.assign(growth, collectEmotionView(peopleEmotion));
      Object.assign(growth, buildGrowthTimeline(growth));
      // 身份体检：宪法 / 角色卡跟"基准快照"比，看有没有被改动、性情偏离多少
      Object.assign(growth, collectIdentityView({ STATE_DIR, ROOT, cfg, readRoleState, roleFilePath }));
      // 学到的东西：qq_study 存的"知识/本事/坑"与 qq_learn 存的"相处经验"，同属生长板块
      Object.assign(growth, collectLearningView(STATE_DIR, cfg));

      // ── C 期（2026-12-06）：她自己写的那份自述 ──────────────────
      // 六段 + 变更日志 + 心情基调 + 习惯候选，一次给全。
      // 取数口同时服务判据 6（7 天内真实变更 ≥3 次）与判据 7（真习惯 ≥1 条）。
      try {
        growth.self = selfOverview(STATE_DIR, { cfg, usageStats: readUsage(STATE_DIR), experiences });
      } catch (_) {}

      // ── D 期（2026-12-06）：三层代谢 / 归档 / GC / 三计数 ─────────
      try {
        growth.metabolism = metabolismSummary(STATE_DIR, { ecfg });
      } catch (_) {}
      // E4：自述变更进生长时间线——"这个月她变成了什么样"能直接看，不用翻 changelog。
      Object.assign(growth, appendSelfTimeline(growth));

      sendJson({
        ok: true,
        updatedAt: Date.now(),
        experiences,
        persona,
        changes: visibleChanges.slice(0, 30),
        changesTotal: visibleChanges.length,
        constitution,
        audit,
        activity,
        growth,
        capacity: {
          items: experiences.length,
          maxItems: effectiveMaxItems(STATE_DIR, ecfg),
          hardCap: ecfg.maxItemsHardCap
        }
      });
    } catch (e) {
      sendJson({ ok: false, error: String((e && e.message) || e) }, 500);
    }
    return true;
  };
}

// ── 以下为第十六刀从 handler 内拆出的收集器：每个都是一段「出错就降级」的只读聚合。
// 拆的理由是函数体量棘轮：395 行 handler 会让 ≥100 行函数从 66 涨到 68。拆完每个都在 60 行内。

function normalizeExperienceItems(items) {
  return (items || []).map((i) => ({
    id: i.id, scene: i.scene, action: i.action, outcome: i.outcome,
    evidence: i.evidence || '', weight: Number(Number(i.weight || 0).toFixed(2)),
    hitCount: Number(i.hitCount) || 0,
    // D/E 期：层 / 适用条件 / 置信度 / 拒注入标记，控制台要能一眼分层看。
    layer: i.layer || 'strategy',
    when: i.when || '',
    conf: Number(Number(i.conf ?? 0.5).toFixed(2)),
    noInject: i.noInject === true,
    createdAt: i.createdAt || null, lastUsedAt: i.lastUsedAt || null
  }));
}

// L2 动态人格（全量）
function collectPersona(STATE_DIR) {
  let persona = [];
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'persona.json'), 'utf8'));
    persona = Array.isArray(pj.items) ? pj.items : [];
  } catch (_) { persona = []; }
  return persona;
}

// L0 宪法状态
function collectConstitution(ROOT, cfg) {
  let constitution = { exists: false, fullChars: 0, compactChars: 0, hasCompact: false };
  try {
    const cc = resolveConstitutionConfig(cfg);
    const full = loadConstitution(ROOT, cc);
    const compact = buildConstitutionBlock(ROOT, cc, { compact: true });
    constitution = {
      exists: full.length > 0, fullChars: full.length,
      compactChars: compact.length,
      hasCompact: /COMPACT:BEGIN[\s\S]*COMPACT:END/.test(full)
    };
  } catch (_) {}
  return constitution;
}

// 审计链概览
function collectAudit(ROOT) {
  let audit = { total: 0, ok: false, brokenAt: null };
  try {
    const recs = readAudit(ROOT);
    const v = verifyAuditChain(ROOT);
    audit = {
      total: Array.isArray(recs) ? recs.length : 0,
      ok: v.ok,
      brokenAt: (v.brokenAt != null ? v.brokenAt : null)
    };
  } catch (_) {}
  return audit;
}

// 学习活跃度（读 history.jsonl 统计）
function collectActivity(STATE_DIR) {
  const activity = { add: 0, decay: 0, forget: 0, lastAddAt: null };
  try {
    const hp = path.join(STATE_DIR, 'experience', 'history.jsonl');
    if (fs.existsSync(hp)) {
      const lines = fs.readFileSync(hp, 'utf8').split('\n').filter(Boolean);
      let lastAdd = null;
      for (const ln of lines) {
        try {
          const r = JSON.parse(ln);
          if (r.action === 'add') { activity.add++; if (r.at && (!lastAdd || r.at > lastAdd)) lastAdd = r.at; }
          else if (r.action === 'decay') activity.decay++;
          else if (r.action === 'forget') activity.forget++;
        } catch (_) {}
      }
      activity.lastAddAt = lastAdd;
    }
  } catch (_) {}
  return activity;
}

// ── 她到底改了什么（2026-11-21 老大要求「简单明了」，不必翻 JSON）──
// L1 经验：history.jsonl 记的是 add/decay 动作 + 全量 id 快照。按 id 追踪，
// 就能还原每条经验的完整一生：哪轮写的、哪轮被挤掉。被挤掉的内容本身不在
// history 里，所以退回去读历史快照状态文件（有就补原文）。
function buildExperienceChanges(STATE_DIR, experiences) {
  const changes = [];
  const snapDir = path.join(STATE_DIR, 'experience', 'snapshots');
  const snapTextOfId = (id) => {
    // 历史快照可遇不可求，尽力而为：找不到就只报「被挤掉」不报原文。
    try {
      if (!fs.existsSync(snapDir)) return null;
      for (const f of fs.readdirSync(snapDir)) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(snapDir, f), 'utf8'));
          const it = (j.items || []).find((x) => x.id === id);
          if (it) return it;
        } catch (_) {}
      }
    } catch (_) {}
    return null;
  };
  try {
    const hp = path.join(STATE_DIR, 'experience', 'history.jsonl');
    const rows = fs.existsSync(hp)
      ? fs.readFileSync(hp, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
      : [];
    const firstSeen = new Map();   // id → {at, total}
    const stillHere = new Set(experiences.map((e) => e.id));
    let prevIds = null;
    for (const r of rows) {
      const ids = Array.isArray(r.ids) ? r.ids : null;
      if (ids) {
        if (r.action === 'add' && r.id) {
          if (!firstSeen.has(r.id)) firstSeen.set(r.id, { at: r.at, total: r.total });
        }
        if (prevIds) {
          const cur = new Set(ids);
          for (const gone of prevIds) {
            if (cur.has(gone)) continue;
            // 找到它消失的这一刻
            changes.push({
              kind: 'experience', at: r.at || 0, verb: 'forgot', id: gone,
              bornAt: firstSeen.get(gone)?.at || null,
              totalAfter: r.total ?? ids.length,
              scene: snapTextOfId(gone)?.scene || null,
              action: snapTextOfId(gone)?.action || null
            });
          }
        }
        prevIds = ids;
      }
    }
    for (const [id, meta] of firstSeen) {
      const e = experiences.find((x) => x.id === id);
      changes.push({
        kind: 'experience', at: meta.at, verb: 'learned', id,
        stillHere: stillHere.has(id),
        totalAfter: meta.total ?? null,
        hitCount: e ? e.hitCount : null,
        weight: e ? e.weight : null,
        scene: e ? e.scene : (snapTextOfId(id)?.scene || null),
        action: e ? e.action : (snapTextOfId(id)?.action || null),
        outcome: e ? e.outcome : null
      });
    }
  } catch (_) {}
  return changes;
}

// L2 人格：persona.json 每轮自写，persona-history.jsonl 存了 before/after 全量文本。
// 补一句「新增 / 改写 / 被删」就够，别把 20 条全文再摆一遍。
function appendPersonaChanges(STATE_DIR, changes) {
  try {
    const hp = path.join(STATE_DIR, 'persona-history.jsonl');
    const rows = fs.existsSync(hp)
      ? fs.readFileSync(hp, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
      : [];
    const cut = (s, n = 46) => {
      const t = String(s || '').replace(/\s+/g, ' ').trim();
      return t.length > n ? t.slice(0, n) + '…' : t;
    };
    for (const r of rows.slice(-60)) {
      const b = new Set((r.before || []).map((s) => String(s).trim()));
      const a = new Set((r.after || []).map((s) => String(s).trim()));
      const added = [...a].filter((s) => !b.has(s));
      const removed = [...b].filter((s) => !a.has(s));
      const verb = added.length && removed.length ? 'rewrote'
        : added.length ? 'learned' : removed.length ? 'forgot' : 'touched';
      changes.push({
        kind: 'persona', verb,
        at: r.at || 0,
        totalAfter: a.size,
        added: added.slice(0, 3).map((s) => cut(s, 60)),
        removed: removed.slice(0, 3).map((s) => cut(s, 60)),
        note: r.note ? cut(r.note, 40) : ''
      });
    }
  } catch (_) {}
  return changes;
}

function filterVisibleChanges(changes) {
  return changes.filter((c) => {
    if (c.kind === 'persona') {
      // 人格侧：一次「重写」若 before/after 文本完全一致，就是 touched（只排版/没动字），
      // 或者 diff 抓不到实质变化 —— 这种事件点进去什么都看不见，直接丢。
      const n = (c.added || []).length + (c.removed || []).length;
      return n > 0;
    }
    if (c.kind !== 'experience') return true;
    if (c.scene || c.action) return true;
    // 内容已随条目一起消失（历史快照没留），但"某天学过一条、后来被挤掉"
    // 这件事本身还是有信息量的 —— 保留，把 scene 换成一句明确的说明，
    // 别让控制台出现空白行。
    if (c.verb === 'learned') { c.scene = '（这条原文已不在库，只剩时间记录）'; return true; }
    return false;   // 「被挤掉」又没有原文 → 没有可看的东西，丢掉
  });
}

// ── 她长成什么样了（2026-11-27）：性情轨迹 / 好恶兴趣 / 情绪底色 / 合并时间线 ──
// 这一块回答的是"后天影响"本身：不是她记住了什么，而是她被经历改成了什么样。
// 全部只读聚合，出错各自降级，不拖垮上面的经验/人格面板。
function collectDispositionView(STATE_DIR, cfg) {
  try {
    const dcfg = resolveDispositionConfig(cfg);
    return {
      disposition: {
        ...describeDisposition(STATE_DIR, dcfg),
        trail: buildDispositionGrowth(STATE_DIR, dcfg, { maxPoints: 60 })
      }
    };
  } catch (_) { return {}; }
}

function collectTasteView(tasteStore, tasteCfg) {
  try {
    return { taste: describeTaste(tasteStore, tasteCfg()) };
  } catch (_) { return {}; }
}

// ── 经验到底用得上吗（2026-12-06 B 期）──────────────────────────
// 回答「注入的东西有没有被验证」：命中率 / 被用上 / 判错 / 沉默。
// 数据源全是本地账本（inject-stats + usage），纯读，不新增模型调用。
function collectFeedbackView(STATE_DIR, cfg, exp) {
  try {
    const fcfg = resolveFeedbackConfig(cfg);
    const usage = readUsage(STATE_DIR, { limit: 2000 });
    const { rounds, hitRounds, zeroHits } = countInjectRounds(STATE_DIR);
    return { feedback: summarizeFeedback({ fcfg, usage, rounds, hitRounds, zeroHits, exp }) };
  } catch (_) { return {}; }
}

// 注入轮次统计：最近 500 条 inject-stats，命中过就算 hitRound。
function countInjectRounds(STATE_DIR) {
  let rounds = 0; let hitRounds = 0; let zeroHits = 0;
  try {
    const ip = path.join(STATE_DIR, 'experience', 'inject-stats.jsonl');
    if (fs.existsSync(ip)) {
      const rows = fs.readFileSync(ip, 'utf8').split('\n').filter(Boolean).slice(-500);
      for (const ln of rows) {
        try {
          const r0 = JSON.parse(ln);
          rounds++;
          if ((Number(r0.expHits) || 0) > 0) hitRounds++; else zeroHits++;
        } catch (_) {}
      }
    }
  } catch (_) {}
  return { rounds, hitRounds, zeroHits };
}

// 纯计算：命中率 / 用上率 / 净分前 4。抽出来是为了能脱离 state 目录直接测。
function summarizeFeedback({ fcfg, usage, rounds, hitRounds, zeroHits, exp }) {
  // 每条经验的净分（repeat - bad），配上场景给控制台看
  const sceneOf = new Map((exp.items || []).map((i) => [i.id, i.scene || '']));
  const top = Object.entries(usage.byId || {})
    .map(([id, s]) => ({
      id, scene: sceneOf.get(id) || '',
      score: s.repeat - s.bad, repeat: s.repeat, bad: s.bad
    }))
    .sort((a, b) => b.score - a.score || b.repeat - a.repeat)
    .slice(0, 4);
  return {
    enabled: fcfg.enabled !== false,
    rounds, hitRounds, zeroHits,
    hitRate: rounds ? Number((hitRounds / rounds).toFixed(3)) : 0,
    used: usage.repeat, wrong: usage.bad, silent: usage.silent,
    usedRate: (usage.repeat + usage.bad)
      ? Number((usage.repeat / (usage.repeat + usage.bad)).toFixed(3))
      : null,
    top
  };
}

function collectEmotionView(peopleEmotion) {
  try {
    const m = peopleEmotion.selfQuery({ action: 'mood' });
    const mood = (m && m.mood && m.mood.emotions) || null;
    const ev = (peopleEmotion.selfQuery({ action: 'events', limit: 200 }).events || [])
      .filter((x) => x && x.at && x.type && x.type !== 'peer_emotion');
    const byDay = new Map();
    for (const e of ev) {
      const k = new Date(Number(e.at)).toISOString().slice(0, 10);
      if (!byDay.has(k)) byDay.set(k, { date: k, count: 0, types: {} });
      const d = byDay.get(k);
      d.count += 1;
      d.types[e.type] = (d.types[e.type] || 0) + 1;
    }
    const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-7);
    return {
      emotion: {
        mood,
        updatedAt: Number(m && m.mood && m.mood.updatedAt) || 0,
        days: days.map((d) => ({
          date: d.date, count: d.count,
          top: Object.entries(d.types).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t, n]) => ({ type: t, n }))
        }))
      }
    };
  } catch (_) { return {}; }
}

function buildGrowthTimeline(growth) {
  try {
    const tl = [];
    // 好恶：每条都是"她开始/改口喜欢某物"的时刻
    for (const x of (growth.taste?.recent || [])) {
      tl.push({
        at: Number(x.firstAt || x.lastAt) || 0,
        layer: x.category === 'interest' ? '兴趣' : '好恶',
        text: `${x.kind === 'hate' ? '开始嫌弃' : x.kind === 'like' ? '开始喜欢' : '口味转向'}「${x.thing}」`,
        tone: x.sentiment > 0 ? 'pos' : x.sentiment < 0 ? 'neg' : ''
      });
    }
    // 性情：相邻两点里变化最大的那一维（抽稀后单步很小，阈值取 0.005）
    const pts = growth.disposition?.trail?.points || [];
    const axisMoves = [];
    for (let i = 1; i < pts.length; i++) {
      let best = null;
      for (const k of Object.keys(pts[i].values || {})) {
        const d = Math.abs((pts[i].values[k] || 0.5) - (pts[i - 1].values[k] || 0.5));
        if (!best || d > best.d) best = { k, d, v: pts[i].values[k] };
      }
      if (best && best.d >= 0.005) axisMoves.push({ ...best, at: pts[i].at });
    }
    // 只留变化最大的几条，避免把 59 个微步全铺到时间线上
    axisMoves.sort((a, b) => b.d - a.d);
    for (const mv of axisMoves.slice(0, 10)) {
      const desc = growth.disposition?.trail?.axes?.[mv.k] || {};
      tl.push({
        at: mv.at,
        layer: '性情',
        text: `${desc.name || mv.k} ${mv.v >= 0.5 ? '往高走' : '往低走'}：${(mv.v >= 0.5 ? desc.high : desc.low) || (mv.v >= 0.5 ? '偏高' : '偏低')}`,
        tone: ''
      });
    }
    return { timeline: tl.filter((x) => x.at).sort((a, b) => b.at - a.at).slice(0, 20) };
  } catch (_) { return {}; }
}

// 身份体检：宪法 / 角色卡跟"基准快照"比，看有没有被改动、性情偏离多少
function collectIdentityView({ STATE_DIR, ROOT, cfg, readRoleState, roleFilePath }) {
  try {
    const ccfg = resolveConstitutionConfig(cfg);
    const conNow = loadConstitution(ROOT, ccfg);
    const roleName = String((readRoleState() || {}).role || '');
    let roleText = '';
    try { if (roleName) roleText = fs.readFileSync(roleFilePath(roleName), 'utf8'); } catch (_) {}
    const { created, snapshot } = ensureIdentitySnapshot(STATE_DIR, { constitution: conNow, roleName, roleText });
    const dcfg2 = resolveDispositionConfig(cfg);
    const dNow = describeDisposition(STATE_DIR, dcfg2);
    return {
      identity: {
        ...compareIdentity(snapshot, {
          constitution: conNow, roleName, roleText,
          dispositionAxes: dNow.axes
        }),
        snapshotCreatedNow: created
      }
    };
  } catch (_) { return {}; }
}

// 学到的东西：qq_study 存的"知识/本事/坑"与 qq_learn 存的"相处经验"，同属生长板块
function collectLearningView(STATE_DIR, cfg) {
  try {
    const kn = listLearning(STATE_DIR, { limit: 10 }).map((it) => ({
      id: it.id, kind: it.kind, title: it.title, description: it.description,
      weight: Number(it.weight) || 0,
      learnedAt: Number(it.createdAt || it.learnedAt || it.lastUsedAt) || 0,
      lastUsedAt: Number(it.lastUsedAt) || 0
    }));
    const ecfg = resolveExperienceConfig(cfg);
    const ta = (loadExperiences(STATE_DIR, ecfg).items || [])
      .slice().sort((a, b) => (Number(b.hitCount) || 0) - (Number(a.hitCount) || 0))
      .slice(0, 6)
      .map((it) => ({
        id: it.id, scene: it.scene, action: it.action,
        hitCount: Number(it.hitCount) || 0, createdAt: Number(it.createdAt) || 0
      }));
    // 她在房间里自己整理的技巧/规范笔记（刷视频作业规范、画图技巧、键鼠技巧…）——
    // 这些不是 qq_study 条目，但确实是后天攒下的本事，一起放进生长板块。
    let notes = [];
    try {
      const roomDir = process.env.QQ_ROOM_DIR || path.join(os.homedir(), '.dsh', 'worlds', 'default', 'room');
      notes = fs.readdirSync(roomDir)
        .filter((f) => /\.md$/i.test(f) && /技巧|规范|手册/.test(f))
        .map((f) => {
          const st = fs.statSync(path.join(roomDir, f));
          return { name: f.replace(/\.md$/i, ''), chars: st.size, updatedAt: st.mtimeMs };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 8);
    } catch (_) {}
    return { learning: { knowledge: kn, tactics: ta, notes } };
  } catch (_) { return {}; }
}

// E4：自述变更进生长时间线——"这个月她变成了什么样"能直接看，不用翻 changelog。
function appendSelfTimeline(growth) {
  try {
    const cl = Array.isArray(growth.self?.changelog) ? growth.self.changelog : [];
    const tl = Array.isArray(growth.timeline) ? growth.timeline : [];
    for (const r of cl) {
      const kind = String(r.kind || '');
      const text = String(r.text || '').replace(/\s+/g, ' ').trim();
      let desc = '';
      if (kind === 'edit') desc = `写下「${text.slice(0, 40)}」`;
      else if (kind === 'drop') desc = `放下「${text.slice(0, 30)}」`;
      else if (kind === 'rollback') desc = `回滚自述到 ${String(r.to || '')}`;
      else desc = text.slice(0, 50) || kind;
      tl.push({ at: Number(r.at) || 0, layer: '自我', text: desc, tone: '' });
    }
    return { timeline: tl.filter((x) => x.at).sort((a, b) => b.at - a.at).slice(0, 24) };
  } catch (_) { return {}; }
}

// 供测试直接调用（不经 HTTP、不读真实 state 目录）：这些是纯计算或只读临时目录的收集器。
export {
  normalizeExperienceItems, collectActivity, buildExperienceChanges, appendPersonaChanges,
  filterVisibleChanges, countInjectRounds, summarizeFeedback, collectEmotionView, collectLearningView,
  buildGrowthTimeline, appendSelfTimeline
};
