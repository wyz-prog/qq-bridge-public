// 经验库 · 晋升与回收（2026-12-11 拆出）
//
// 同族晋升、跨条合并、容量回收。会写库，但只经 experience-store 的入口。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EXPERIENCE_DEFAULTS, bigrams, overlapScore } from './experience-core.js';
import { normalizeLayer, loadExperiences, effectiveMaxItems, readInjectStats, pickLongerEvidence, mergeTags, persist, gcNotesPath, archiveItems, readGcState } from './experience-store.js';
import { scoreImportance } from './experience-audit.js';
import { readUsage } from './experience-feedback.js';

export function familyGroups(items, { threshold = 0.35 } = {}) {
  const groups = [];
  for (const it of items) {
    const b = bigrams(it.scene || '');
    let placed = false;
    for (const g of groups) {
      if (normalizeLayer(g.rep) !== normalizeLayer(it)) continue;
      const s = overlapScore(b, bigrams(g.rep.scene || ''));
      if (s >= threshold) { g.items.push(it); placed = true; break; }
    }
    if (!placed) groups.push({ rep: it, items: [it] });
  }
  return groups;
}

// 2026-12-15（ADR-0068）：同族判据第二档——按「处境类型 / 应对方式」双键聚类。
// 起因：整句 bigram 口径下 observe 210 条聚成 208 族、≥3 条的族恒为 0（scene 已经抽象成
// “对方…时”句式，但整句仍然各不相同）；而「嘴硬 → 调侃」这类同一处境+同一应对实际重复 11 次。
// 社区同源做法是 Generative Agents 的 reflection：不靠句子相似度，靠语义同类攒够量再合成一条更高层结论。
// 这一档只换「怎么算同族」，合并产物结构、注入面、TTL 都不变；默认仍是 bigram，显式配 promoteFamilyKey=label 才启用。
export const FAMILY_SITUATIONS = ['嘴硬', '调侃', '玩笑', '自嘲', '试探', '撒娇', '抬杠', '抱怨', '威胁', '误解', '异常', '夸', '求助', '道歉', '拒绝', '敷衍', '沉默', '催', '解释', '反差'];
export const FAMILY_RESPONSES = ['调侃', '自嘲', '玩笑', '反问', '解释', '安慰', '确认', '提醒', '承认', '拒绝', '转移', '答应', '追问', '道歉'];

export function familyKeyOf(it) {
  // 显式族键优先：由离线聚类（memory-merge-shadow）写入，命中即用它分组。
  // 只加字段、不改条目内容，删掉 familyKey 即完全回退到词表法。
  if (!it) return null;
  if (typeof it.familyKey === 'string' && it.familyKey) return it.familyKey;
  const scene = String(it.scene || '');
  const action = String(it.action || '');
  const sit = FAMILY_SITUATIONS.find((t) => scene.includes(t));
  const res = FAMILY_RESPONSES.find((t) => action.includes(t));
  if (!sit || !res) return null;   // 认不出就不成族：宁可漏聚，不许把无关的硬凑一起
  return `${sit}/${res}`;
}

export function labelGroups(items) {
  const map = new Map();
  for (const it of items) {
    const k = familyKeyOf(it);
    if (!k) continue;
    if (!map.has(k)) map.set(k, { key: k, rep: it, items: [] });
    map.get(k).items.push(it);
  }
  return [...map.values()];
}

/**
 * D3–D5：observe → candidate → strategy 的升级，以及 observe 的 TTL。
 * 纯本地、幂等；只在真有变化时写盘。
 */
export function promoteExperiences(stateDir, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now(), usageStats = null } = {}) {
  if (ecfg.enabled === false) return { ok: false, error: '策略经验层现在是关着的。' };
  const L = ecfg.layers || EXPERIENCE_DEFAULTS.layers;
  if (L.enabled === false) return { ok: true, skipped: 'layers-off', promoted: 0, toStrategy: 0, expired: 0, total: loadExperiences(stateDir, ecfg).items.length };
  const store = loadExperiences(stateDir, ecfg);
  if (!store.items.length) return { ok: true, promoted: 0, toStrategy: 0, expired: 0, demoted: 0, total: 0 };
  let usage = usageStats;
  if (!usage) { try { usage = readUsage(stateDir, { limit: 2000 }); } catch { usage = { byId: {} }; } }
  const byId = usage?.byId || {};

  const report = { ok: true, promoted: 0, toStrategy: 0, demoted: 0, demotedStale: 0, expired: 0, mergedObserve: 0 };
  const dropIds = new Set();
  const toArchive = [];
  // 归档原因必须能分开（2026-12-12，ADR-0029）：原来"晋升/合并掉的"和"过期丢掉的"
  // 共用一个 reason，事后审计只能看到一堆 observe 条被删，分不清是内容已经活在上位条目里，
  // 还是真的丢了。现在两条各记一份，淘汰质量才算得出来。
  const toArchiveExpired = [];
  const toArchiveMerged = [];

  // ① observe TTL：草稿不是档案，14 天没升级就归档（不是硬删）。
  const ttl = Math.max(1, Number(L.observeTTLDays) || 14) * 86400000;
  for (const it of store.items) {
    if (normalizeLayer(it) !== 'observe') continue;
    // 2026-12-23：退回草稿的条目用 observeClock 重新计时，不再改写 createdAt。
    // 原来把 createdAt 挪到"退回时刻"，等于抹掉"这条什么时候记下的"——审计侧
    // （envelope-audit 按 createdAt 划契约窗口）于是把一条 12-13 写的老条目当成今天的
    // 新写入，记成 origin 漏传；TTL 也变成按退回时刻算。两个时钟分开：createdAt 只写一次。
    const born = Math.max(Number(it.createdAt) || 0, Number(it.observeClock) || 0);
    if (born && at - born > ttl) {
      dropIds.add(it.id);
      toArchive.push(it);
      toArchiveExpired.push(it);
      report.expired++;
    }
  }

  // ② 同场景族累计 ≥N 次 → 合成 1 条 candidate（Hippo：不逐条追加，重叠就合并）。
  const observe = store.items.filter((i) => normalizeLayer(i) === 'observe' && !dropIds.has(i.id));
  const groups = String(L.promoteFamilyKey || 'bigram') === 'label'
    ? labelGroups(observe)
    : familyGroups(observe, { threshold: Number(L.familySimilarity) || 0.35 });
  for (const g of groups) {
    if (g.items.length < Math.max(2, Number(L.promoteFamilyCount) || 3)) continue;
    const newest = [...g.items].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))[0];
    const counts = {};
    for (const m of g.items) counts[m.outcome] = (counts[m.outcome] || 0) + 1;
    const outcome = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || newest.outcome || 'neutral';
    const best = [...g.items].sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))[0];
    const whenText = g.items.map((m) => String(m.when || '')).sort((x, y) => y.length - x.length)[0] || '';
    const evidence = g.items.map((m) => String(m.evidence || '')).sort((x, y) => y.length - x.length)[0] || '';
    const conf = Math.min(1, g.items.reduce((s, m) => s + (Number(m.conf) || 0.5), 0) / g.items.length + 0.05);
    const candidate = store.items.find((i) => normalizeLayer(i) === 'candidate'
      && overlapScore(bigrams(i.scene || ''), bigrams(best.scene || '')) >= (Number(L.familySimilarity) || 0.35));
    if (candidate) {
      candidate.observeCount = (Number(candidate.observeCount) || 0) + g.items.length;
      candidate.outcome = outcome;
      candidate.evidence = pickLongerEvidence(candidate.evidence, evidence);
      candidate.when = pickLongerEvidence(candidate.when, whenText);
      candidate.conf = Math.max(Number(candidate.conf) || 0.5, conf);
      candidate.lastUsedAt = at;
    } else {
      // 2026-12-15：晋升时把来源一起带走。以前只 copy 内容，source/origin 丢在原地，
      // 3 条 observe 合成 candidate 后变成「无来源」——origin-dist 当天就记成漏传 2 条，
      // 交叉验证也失去投票人。origin 取同族里出现最多的那个（并列取先出现的）。
      const originTally = new Map();
      for (const m of g.items) {
        const o = String(m.origin || '');
        if (o) originTally.set(o, (originTally.get(o) || 0) + 1);
      }
      const originTop = [...originTally.entries()].sort((a, b) => b[1] - a[1])[0];
      store.items.push({
        id: crypto.randomBytes(6).toString('hex'),
        scene: best.scene,
        action: best.action,
        outcome,
        evidence,
        tags: g.items.reduce((acc, m) => mergeTags(acc, m.tags), []),
        layer: 'candidate',
        when: whenText,
        conf,
        weight: 0.5,
        hitCount: 0,
        observeCount: g.items.length,
        createdAt: at,
        lastUsedAt: at,
        // 来源继承（2026-12-15）：同族里至少一条有 origin 就带过来，不能凭空丢。
        source: best.source || g.items.find((m) => m.source)?.source,
        origin: (originTop && originTop[0]) || best.origin || g.items.find((m) => m.origin)?.origin,
        importance: scoreImportance({ evidence, outcome, lastUsedAt: at }, { at })
      });
      report.promoted++;
    }
    // 原始 observe 条被合并 → 归档，避免同一件事既在草稿又在候选里各算一份。
    for (const m of g.items) { dropIds.add(m.id); toArchive.push(m); toArchiveMerged.push(m); report.mergedObserve++; }
  }

  // ③ candidate 被用且结果正 ≥N 次 → strategy；反复被否定 → 退回 observe（用进废退）。
  const repeatsNeed = Math.max(1, Number(L.strategyRepeats) || 2);
  for (const it of store.items) {
    if (normalizeLayer(it) !== 'candidate' || dropIds.has(it.id)) continue;
    const u = byId[it.id] || {};
    const repeat = Number(u.repeat) || 0;
    const bad = Number(u.bad) || 0;
    if (repeat >= repeatsNeed && repeat > bad) {
      it.layer = 'strategy';
      it.conf = Math.min(1, (Number(it.conf) || 0.5) + 0.1);
      it.weight = Math.min(1, Math.max(Number(it.weight) || 0.5, 0.65));
      it.promotedAt = at;
      report.toStrategy++;
    } else if (bad >= 2 && repeat <= bad) {
      it.layer = 'observe';
      it.conf = Math.max(0.2, (Number(it.conf) || 0.5) - 0.2);
      it.observeClock = at; // 退回草稿重新计时（不动 createdAt，见 ① 注释）
      report.demoted++;
    } else if (!repeat && !bad) {
      // ③b 观察期到期就降回草稿（2026-12-16 夜）。
      // 为什么要有这一档：候选层原来只有两个出口——repeat 够了升 strategy、bad 够了退回 observe。
      // 「活得够久、注入了十几轮、一次没用上、也没人说不好」这第三种情况没有出口，
      // 于是死候选永久占着 candidate 层和注入面（12-16 实测 4 条，注入 7~16 轮、repeat 全 0，
      // 与她回复的最高余弦只有 0.30~0.48，连 0.50 都够不到——不是样本不足，是真没人用）。
      // 社区口径一致：OBLIVION（EMNLP 2026）不用删除做遗忘，靠"未被引用则衰减、让出通路"；
      // AWS AgentCore 生命周期策略也是先过期、再打分。这里取最轻的一档：降回草稿重新计时，
      // 原文不删——后面真被用上还能再攒族升回来（archive 里只留墓碑，不留死条文占路）。
      // 判据三个都满足才降：① 观察期 ≥candidateStaleDays（默认 14 天，与 observe TTL 同数，可预期）；
      // ② 同族证据 ≥promoteFamilyCount（证据不足的候选不算"过期"，是"还没轮上"）；
      // ③ repeat 与 bad 都是 0（有任一信号就交给上面两支判，别抢）。
      const staleDays = Math.max(3, Number(L.candidateStaleDays) || 14);
      const born = Number(it.promotedAt || it.createdAt || it.lastUsedAt) || 0;
      const evidenceN = Number(it.observeCount) || 0;
      if (born && at - born >= staleDays * 86400000 && evidenceN >= Math.max(2, Number(L.promoteFamilyCount) || 3)) {
        it.layer = 'observe';
        it.conf = Math.max(0.2, (Number(it.conf) || 0.5) - 0.1);
        it.observeClock = at; // 同上：只动观察钟，createdAt 保持"最初记下的时刻"
        it.demotedAt = at;
        it.demoteReason = 'stale-no-repeat';
        report.demotedStale++;
        report.demoted++;
      }
    }
  }

  const kept = store.items.filter((i) => !dropIds.has(i.id));
  // 归档快照补 expiredAt（2026-12-12，补 ADR-0019 的已知边界）：淘汰不等于"从来没存在过"。
  // 补上之后 `npm run asof --at <淘汰前>` 还能看到它在那一刻是算数的，
  // 否则倒查历史会突然少几条，分不清是"当时没写"还是"后来被删"。
  for (const m of toArchive) {
    if (!m.expiredAt) m.expiredAt = at;
  }
  // 按来源分开归档（不再整体写一遍，否则同一批条目会进账本两次）。
  if (toArchiveMerged.length) archiveItems(stateDir, toArchiveMerged, { at, reason: 'observe-merged', ecfg });
  if (toArchiveExpired.length) archiveItems(stateDir, toArchiveExpired, { at, reason: 'observe-expired', ecfg });
  const changed = report.promoted || report.toStrategy || report.demoted || report.expired || report.mergedObserve;
  if (changed) {
    store.items = kept;
    const saved = persist(stateDir, store, ecfg, {
      action: 'promote',
      promoted: report.promoted, toStrategy: report.toStrategy,
      demoted: report.demoted, demotedStale: report.demotedStale, expired: report.expired, mergedObserve: report.mergedObserve
    });
    if (!saved.ok) return saved;
  }
  report.total = kept.length;
  report.layers = countLayers(kept);
  return report;
}

export function countLayers(items) {
  const out = { observe: 0, candidate: 0, strategy: 0 };
  for (const it of items) out[normalizeLayer(it)] = (out[normalizeLayer(it)] || 0) + 1;
  return out;
}

/**
 * D6：冲突合并。同层同族里：
 *   · 结论相同 → 合成一条（when 取更具体，evidence 取更新，hitCount 求和）；
 *   · 结论相反 → 只留证据最新的那条，旧的进归档（MEMOIR：矛盾才替换，否则追加）。
 */
export function mergeExperiences(stateDir, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now() } = {}) {
  if (ecfg.enabled === false) return { ok: false, error: '策略经验层现在是关着的。' };
  const L = ecfg.layers || EXPERIENCE_DEFAULTS.layers;
  const store = loadExperiences(stateDir, ecfg);
  const candidates = store.items.filter((i) => normalizeLayer(i) !== 'observe');
  if (candidates.length < 2) return { ok: true, merged: 0, conflicts: 0, total: store.items.length };
  const groups = familyGroups(candidates, { threshold: Number(L.familySimilarity) || 0.35 });
  const drop = new Set();
  const archive = [];
  let merged = 0, conflicts = 0;
  for (const g of groups) {
    if (g.items.length < 2) continue;
    const outcomes = new Set(g.items.map((m) => m.outcome || 'neutral'));
    const newest = [...g.items].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))[0];
    const longestWhen = g.items.map((m) => String(m.when || '')).sort((a, b) => b.length - a.length)[0] || '';
    if (outcomes.size === 1) {
      const rep = [...g.items].sort((a, b) => {
        const ha = (Number(a.hitCount) || 0) + (Number(a.reinforcedCount) || 0) * 1.5;
        const hb = (Number(b.hitCount) || 0) + (Number(b.reinforcedCount) || 0) * 1.5;
        return hb - ha || (Number(b.weight) || 0) - (Number(a.weight) || 0);
      })[0];
      rep.hitCount = g.items.reduce((s, m) => s + (Number(m.hitCount) || 0), 0);
      rep.reinforcedCount = g.items.reduce((s, m) => s + (Number(m.reinforcedCount) || 0), 0);
      rep.weight = Math.max(...g.items.map((m) => Number(m.weight) || 0));
      rep.conf = Math.max(...g.items.map((m) => Number(m.conf) || 0.5));
      rep.evidence = String(newest.evidence || rep.evidence || '');
      rep.when = longestWhen;
      rep.tags = g.items.reduce((acc, m) => mergeTags(acc, m.tags), []);
      rep.lastUsedAt = Math.max(...g.items.map((m) => Number(m.lastUsedAt) || 0));
      rep.createdAt = Math.min(...g.items.map((m) => Number(m.createdAt) || Infinity)) || rep.createdAt;
      rep.mergedFrom = g.items.filter((m) => m.id !== rep.id).map((m) => m.id);
      for (const m of g.items) if (m.id !== rep.id) { drop.add(m.id); archive.push(m); }
      merged++;
    } else {
      // 冲突：留证据最新的，when 取更具体的（把适用条件写清楚，别让下次又混）。
      newest.when = longestWhen;
      for (const m of g.items) if (m.id !== newest.id) { drop.add(m.id); archive.push(m); }
      conflicts++;
    }
  }
  if (!drop.size) return { ok: true, merged: 0, conflicts: 0, total: store.items.length };
  store.items = store.items.filter((i) => !drop.has(i.id));
  archiveItems(stateDir, archive, { at, reason: 'merged-or-superseded-conflict', ecfg });
  const saved = persist(stateDir, store, ecfg, { action: 'merge', merged, conflicts, removed: drop.size });
  return saved.ok
    ? { ok: true, merged, conflicts, removed: drop.size, total: store.items.length, layers: countLayers(store.items) }
    : saved;
}

export function gcExperiences(stateDir, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now(), usageStats = null, force = false, squeezed = undefined } = {}) {
  if (ecfg.enabled === false) return { ok: false, error: '策略经验层现在是关着的。' };
  const L = ecfg.layers || EXPERIENCE_DEFAULTS.layers;
  if (L.enabled === false) return { ok: true, ran: false, skipped: 'layers-off' };
  const store = loadExperiences(stateDir, ecfg);
  const max = effectiveMaxItems(stateDir, ecfg);
  const counted = store.items.filter((i) => normalizeLayer(i) !== 'observe').length;
  let sq = squeezed;
  if (sq === undefined) {
    try { sq = readInjectStats(stateDir, { limit: 500 }).squeezed; } catch { sq = 0; }
  }
  const pressure = counted >= Math.ceil(max * (Number(L.gcPressureRatio) || 0.8)) || Number(sq) >= Number(L.gcSqueezeCount);
  const gcState = readGcState(stateDir);
  if (!pressure && !force) {
    return { ok: true, ran: false, pressure: false, counted, max, squeezed: Number(sq) || 0, layers: countLayers(store.items) };
  }
  if (!force && gcState.lastGcAt && at - gcState.lastGcAt < (Number(L.gcMinGapMs) || 6 * 3600_000)) {
    return { ok: true, ran: false, pressure: true, reason: 'gap', counted, max, squeezed: Number(sq) || 0 };
  }

  // D9 先诊断：把"现在是什么状况"写成一行，别让 GC 变成看不见的黑箱。
  const expiredObserve = store.items.filter((i) => normalizeLayer(i) === 'observe'
    && (Number(i.createdAt) || 0) && at - Number(i.createdAt) > (Number(L.observeTTLDays) || 14) * 86400000).length;
  const dupeFamilies = familyGroups(store.items.filter((i) => normalizeLayer(i) !== 'observe'), { threshold: Number(L.familySimilarity) || 0.35 })
    .filter((g) => g.items.length >= 2).length;
  const noInject = store.items.filter((i) => i.noInject === true).length;
  const diag = {
    at,
    reason: force ? 'manual' : 'pressure',
    counted, max,
    ratio: max ? Number((counted / max).toFixed(3)) : 0,
    squeezed: Number(sq) || 0,
    layers: countLayers(store.items),
    expiredObserve,
    dupeFamilies,
    noInject,
    note: counted >= Math.ceil(max * (Number(L.gcPressureRatio) || 0.8))
      ? '容量压力：先合并同族、清过期草稿，再按价值分淘汰'
      : '挤压压力：注入连续被预算裁，先合并同族减少重复条'
  };
  try {
    fs.mkdirSync(path.dirname(gcNotesPath(stateDir)), { recursive: true });
    fs.appendFileSync(gcNotesPath(stateDir), JSON.stringify(diag) + '\n', 'utf8');
    const all = fs.readFileSync(gcNotesPath(stateDir), 'utf8').split('\n').filter(Boolean);
    if (all.length > 500) fs.writeFileSync(gcNotesPath(stateDir), all.slice(-500).join('\n') + '\n', 'utf8');
  } catch { /* 诊断失败不阻断清理 */ }

  // 处方 1：合并同族（D6）
  let merge = { merged: 0, conflicts: 0, removed: 0 };
  try {
    const m = mergeExperiences(stateDir, { ecfg, at });
    if (m.ok) merge = { merged: m.merged || 0, conflicts: m.conflicts || 0, removed: m.removed || 0 };
  } catch { /* 合并失败继续下一步 */ }

  // 处方 2：过期草稿 + 仍过密则按价值分淘汰（都进归档）
  const fresh = loadExperiences(stateDir, ecfg);
  const ttl = (Number(L.observeTTLDays) || 14) * 86400000;
  const archive = [];
  let items = fresh.items.filter((i) => {
    if (normalizeLayer(i) === 'observe' && (Number(i.createdAt) || 0) && at - Number(i.createdAt) > ttl) {
      archive.push(i);
      return false;
    }
    return true;
  });
  const live = items.filter((i) => normalizeLayer(i) !== 'observe');
  const target = Math.max(1, Math.floor(max * Math.min(1, Number(L.gcPressureRatio) || 0.8)));
  let evicted = 0;
  if (live.length > target) {
    // 2026-12-14 压测修正：纯 importance 升序会把"高频但久未用"的 strategy 先删掉
    // （沙盒压到 60% 容量时 hit=188 的条目被淘汰）。改为复合键：衰减价值 * 频次保护系数。
    // 频次系数按 hitCount 分档：1 次以内×1、10 次×1.5、100 次以上×2（封顶），
    // 让"用过很多次"的条目在排序上压过"新但没被用过"的条目；不设硬 protected，
    // 避免小库（live 只有几十条）里 protection 占满容量导致规则退化。
    const imp = (i) => Number.isFinite(Number(i.importance)) ? Number(i.importance) : scoreImportance(i, { at });
    const hitBoost = (i) => 1 + Math.min(2, Math.log10(1 + (Number(i.hitCount) || 0)) / 2);
    const val = (i) => imp(i) * hitBoost(i);
    // 硬保护只给"高频且高质量"：hit≥10 且 imp≥0.7，且保护名额有上限（target 的 30%），
    // 只保价值最高的那几个——防止小库（live 几十条）里保护占满容量、把淘汰规则卡死。
    const PROTECT_HIT = 10;
    const PROTECT_IMP = 0.7;
    const isProt = (i) => (Number(i.hitCount) || 0) >= PROTECT_HIT && imp(i) >= PROTECT_IMP;
    const protCand = live.filter(isProt).sort((a, b) => val(b) - val(a));
    const protK = Math.max(1, Math.floor(target * 0.3));
    const protSet = new Set(protCand.slice(0, Math.min(protCand.length, protK)).map((i) => i.id));
    const pool = live.filter((i) => !protSet.has(i.id));
    const sorted = [...pool].sort((a, b) => val(a) - val(b));
    const drop = new Set(sorted.slice(0, live.length - target).map((i) => i.id));
    archive.push(...items.filter((i) => drop.has(i.id)));
    items = items.filter((i) => !drop.has(i.id));
    evicted = drop.size;
  }
  if (archive.length) archiveItems(stateDir, archive, { at, reason: 'gc', ecfg });
  fresh.items = items;
  const saved = persist(stateDir, fresh, ecfg, {
    action: 'gc', reason: diag.reason, evicted,
    merged: merge.merged, conflicts: merge.conflicts, expiredObserve: archive.length - evicted
  });
  if (!saved.ok) return saved;
  try {
    fs.writeFileSync(path.join(stateDir, 'experience', 'gc-state.json'), JSON.stringify({ lastGcAt: at, at, counted, max }) + '\n', 'utf8');
  } catch { /* 时间戳写失败最多多跑一次，不阻断 */ }
  return {
    ok: true, ran: true, reason: diag.reason,
    before: counted, after: items.filter((i) => normalizeLayer(i) !== 'observe').length,
    expiredObserve: archive.length - evicted, evicted,
    merged: merge.merged, conflicts: merge.conflicts,
    layers: countLayers(items), diagnosis: diag
  };
}

/**
 * 巡检入口：桥接每轮注入后调一次，按 metabolizeGapMs 节流（默认 30 分钟）。
 * 为什么不在 setInterval 里做：桥接进程重启频繁，定时器一重启就丢；
 * 挂在"每轮真的注入了"这个动作上，不注入了也就不巡检，天然不空转。
 */

// ── C-4 代谢/修订域惰性装配（首次调用时本模块顶层函数已就绪，避开 TDZ）──
