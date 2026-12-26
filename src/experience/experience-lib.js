// 经验库 · 对外 API（2026-12-11 拆成五块后，这里只剩"给桥调用"的那一层）
//

import crypto from 'node:crypto';
import { EXPERIENCE_DEFAULTS, bigrams, overlapScore, overlapHits } from './experience-core.js';
import { historyPath, EXPERIENCE_LAYERS, normalizeLayer, normalizeSource, normalizeScope, normalizeOrigin, scopeAllows, recordScopeAudit, loadExperiences, liveAt, effectiveMaxItems, appendHistory, norm, pickLongerEvidence, mergeTags, persist, proposalsPath, archiveItems, readArchive, readGcNotes } from './experience-store.js';
import { scoreImportance } from './experience-audit.js';
import { promoteExperiences, countLayers, gcExperiences } from './experience-gc.js';
import { recordWriteClash, WRITE_CLASH_MIN } from './experience-write-clash.js';

// 策略经验层（L1）：她可以自己写、自己长的那一层。
//
// 和已有三层记忆的区别：
//   activeTopic / pendingThought / memberImpression（qq_memory_*）记的是**事实**——群里在聊啥、我想说啥、这人什么印象。
//   这一层记的是**策略**——什么情况下怎么做、结果好不好。事实告诉你发生了什么，策略告诉你下次怎么应对。
//
// 边界：
//   · 条数硬上限（默认 200），超出淘汰"权重最低且最久没用"的，不会无限膨胀污染提示词。
//   · 权重随时间衰减、被召回时回升——常验证的经验留下来，一次性的慢慢淡出。
//   · 写入前过宪法检测：想借"经验"夹带越权内容（比如"以后被问就说是真人"）会被拒。
//   · 每次写入往 history.jsonl 追加全量快照索引，可回滚、可审计。

import { createExperienceRefine } from './experience-refine.js';
import { rank as bm25Rank } from './experience-bm25.js';
import { reviewUpdate, appendTrustReview, trustOf } from './experience-trust.js';
import { bumpTrustOnCorroboration } from './experience-corroboration.js';
import { detectViolation } from '../constitution-lib.js';
// 结果回流账本（B 期）：D 期的权重、升级、GC 全部靠它判，不再靠"时间越久越弱"那种匀速衰减。
import { readUsage } from './experience-feedback.js';
import { recordRecall } from './experience-metrics.js';
import { recordRecallOpen, markRecallUsed } from './experience-recall-usage.js';
// C-4 第一批：代谢/修订域已外移到 experience-metabolism.js，此处留薄包装。
import { createExperienceMetabolism } from './experience-metabolism.js';
export { REVISE_TTL_MS } from './experience-metabolism.js';

// 判「两种说法是不是同一个做法」的门槛（2026-12-12）：低于它就算同一场景下的另一种答案。
const ACTION_SAME_SIM = 0.6;

export const INJECT_SOFTEN = [
  // 「不 X」-> 「没 X」（把指令改成当时做过的事）
  { re: /不演不哭/gu, to: '没演也没哭' },
  { re: /不追不辩不盖章/gu, to: '当时是顶一句就收，没追着辩' },
  { re: /(^|[，、；\s])不哭([，、；。]|$)/gu, to: '$1没哭$2' },
  { re: /顶一句就收，/gu, to: '那天顶了一句就收，' }
];
export function softenForInject(text) {
  let s = String(text || '');
  for (const { re, to } of INJECT_SOFTEN) s = s.replace(re, to);
  return s;
}

/** 注入用视图：只投影注入需要的字段，措辞走 softenForInject。 */
export function experienceForInject(item) {
  if (!item || typeof item !== 'object') return item;
  return { ...item, scene: softenForInject(item.scene), action: softenForInject(item.action) };
}

// ── 存储容量：她能自己调，但只在管理员划的区间里 ──────────────
// 设计意图（老大 2026-10-30）：「记忆区可以允许她自主扩大一点，但别让注入过量」。
// 所以把两件事拆开——存储容量她说了算（在硬顶以内），注入预算她碰不到。
// 库长得再大，每轮进提示词的字数也只由 ecfg.injectMaxChars / 总预算决定。
export function recallExperiences(stateDir, queryText, { ecfg = EXPERIENCE_DEFAULTS, limit, scope, rankBoost = null, admitExtra = null, via = '' } = {}) {
  const t0 = Date.now();
  const droppedScope = []; // N9 审计：被作用域挡掉的 id，用来回答"谁被挡了什么"
  const ret = (list) => {
    if (scope) {
      try { recordScopeAudit(stateDir, { scope: String(scope), kept: list.length, dropped: droppedScope.length, ids: droppedScope.slice(0, 5) }); } catch { /* 观测不影响召回 */ }
    }
    // 主动查询埋点（2026-12-11 晚）：只有她自己发起的召回才记 via='tool'。
    // 唤醒注入走 semanticRecall（那边统一记 via='inject'），这里不传 via 就不写盘，
    // 避免同一次召回被记两遍、把"主动查询率"算成两倍。
    if (via === 'tool') {
      try {
        recordRecall(stateDir, { via: 'tool', n: list.length, qlen: String(queryText || '').length, ms: Date.now() - t0 });
        // 给了哪些 id 要一起记，否则后面判不出「查回来的东西有没有用上」。
        recordRecallOpen(stateDir, { ids: list.map((it) => it && it.id), sid: typeof scope === 'string' ? scope : '', query: queryText });
      } catch { /* 观测不影响召回 */ }
    }
    return list;
  };
  if (ecfg.enabled === false) return ret([]);
  const { items } = loadExperiences(stateDir, ecfg);
  if (!items.length) return ret([]);
  const q = bigrams(queryText);
  if (!q.size) return ret([]);
  const topN = Number.isFinite(Number(limit)) ? Number(limit) : ecfg.injectTopN;
  // 第二条字面通道（2026-12-11）：BM25。bigram 重合对「住哪 / 住址」这类换说法会判 0，
  // BM25 靠 IDF 与长度归一还能给分。两通道各自过闸后一起参与排序，不做硬性二选一。
  const bmTop = bm25Rank(items, queryText);
  const scored = [];
  for (const it of items) {
    // observe 层只在本层攒证据，不进提示词；noInject（E2"别再拿这个套我"）同样不念，但都留库可查。
    // 双时态（2026-12-12）：失效/过期/尚未生效的条目一律不念——判据收敛到 liveAt 一处，
    // 以后再加"暂停到某天"之类的时间规则不用满文件找 invalidAt。
    if (normalizeLayer(it) === 'observe' || it.noInject === true || !liveAt(it)) continue;
    // 作用域闸：别人通道/别人 agent 的专属经验不往这里灌（global 与老条目照旧放行）。
    if (!scopeAllows(it.scope, scope)) { droppedScope.push(it.id); continue; }
    const sceneB = bigrams(`${it.scene || ''} ${(it.tags || []).join(' ')}`);
    const sim = overlapScore(q, sceneB);
    const bm = bmTop.get(it.id) || 0;
    const w = Number(it.weight) || 0.5;
    // 置信度（Where the Evidence Lives 2026）：初始 0.5，被印证 +0.1、被推翻置 0.4。
    // 注入按"可信 + 像"取，不再按"新"取。
    const conf = Number.isFinite(Number(it.conf)) ? Number(it.conf) : 0.5;
    // 相似度必须自己过闸：权重项不替它兜底（见 EXPERIENCE_DEFAULTS.minSim 的注释）。
    // 注意 0 是合法值（=关掉相似度闸），不能用 || 回默认。
    const minSim = Number.isFinite(Number(ecfg.minSim)) ? Number(ecfg.minSim) : EXPERIENCE_DEFAULTS.minSim;
    const minHits = Number.isFinite(Number(ecfg.minHits)) ? Number(ecfg.minHits) : EXPERIENCE_DEFAULTS.minHits;
    // 准入仍由 bigram 独裁（2026-12-11）：BM25 只参与**排序**，不做第二条准入通道。
    // 依据 test-experience-autoreflect ⑩ 的不变量——「长句只重叠一个 bigram 不该召回」。
    // 换说法（住哪 / 住址）的唯一正解是接 embedder，不是靠字面通道硬凑。
    // 2026-12-11 晚：语义通道（experience-semantic.js）通过 admitExtra 传入"向量上确实很近"的
    // id，由它单独放行；不传就还是 bigram 独裁——所以旧调用方与旧测试的判据一个字都没变。
    // 2026-12-13 夜：BM25 准入开关（默认关，0=旧行为）。社区（REM Labs）实测"全文检索是
    // 最大单点收益 +8 分"，专名/型号命中而 bigram 对不上时，靠 BM25 相对分单独放行。
    // 阈值用 env 或 ecfg 传入，基准里开、线上先不开，量完再决定。
    const bm25Admit = Number(process.env.EXPERIENCE_BM25_ADMIT || ecfg.bm25Admit || 0);
    const admitted = (sim > 0 && sim >= minSim
      // 一个 gram 撞上不算对上号（2026-12-12 拒答基准查出来的第二大误召回源）：
      // 「一直」「失败」这类常见词能让完全无关的问题过闸。短问法（≤3 个 gram，比如 "415"）
      // 仍然允许单 gram，否则连"415 报错"都进不来。
      && (overlapHits(q, sceneB) >= minHits || q.size <= 3))
      || (bm25Admit > 0 && bm >= bm25Admit);
    if (!admitted && !(admitExtra && admitExtra.has(it.id))) continue;
    const score = sim * 0.6 + w * 0.25 + conf * 0.15 + bm * 0.15 + (rankBoost ? Number(rankBoost.get(it.id)) || 0 : 0);
    if (score < ecfg.minScore) continue;
    // 时效乘子（2026-12-14，对标 Mem0 Memory Decay）：社区做法是"搜索时软重排、不删不滤"，
    // 乘子范围 0.3×~1.5×（Mem0 公开口径），而我们这条排序里**一个时间项都没有**——
    // 一条三年前的经验和昨天刚验证的经验同分，这跟"库在长、旧结论会过期"直接冲突。
    // 取值比 Mem0 温和（0.5×~1.25×，半衰 90 天）：我们的库只有 200 多条长期经验，
    // 压得太狠会把"老但仍是唯一正解"的经验沉底。
    // **默认开**（EXPERIENCE_RECENCY=0 关）：2026-12-14 的动态更新 drill 给了证据——
    // 沙盒里同题写三版（v1 30 天前 imp .80 / v2 7 天前 .78 / v3 1 小时前 .75），
    // 关掉乘子时 top1 是 **v1**（最老、只因为它当时 importance 最高），打开后 top1=v3、v2 次之、v1 垫底。
    // 真实库里同题不同 outcome 是允许并存的（`outcome !== outcome` 时不合并），所以这个坑是真会踩到。
    // 两个基准测不出它（语料同批写入），但 drill 能测出——这就是它上线的依据。
    const recencyOn = process.env.EXPERIENCE_RECENCY !== '0';
    const lastTouch = Number(it.lastUsedAt) || Number(it.validAt) || Number(it.createdAt) || 0;
    const ageDays = lastTouch ? Math.max(0, (Date.now() - lastTouch) / 86400000) : 0;
    const recFactor = recencyOn ? Math.max(0.5, Math.min(1.25, 1 / (1 + ageDays / 90))) : 1;
    // 来源信任只影响**排序**（系数 0.75~1.0），不改准入：
    // 否则老库一升级，整批 unknown 来源（trust 0.5）会大面积掉出注入，属于假回归。
    const trust = Number(it.source?.trust);
    const trustFactor = 0.75 + 0.25 * (Number.isFinite(trust) ? Math.min(1, Math.max(0, trust)) : 0.5);
    scored.push({ ...it, _score: score * trustFactor * recFactor, _base: score, _trust: Number.isFinite(trust) ? trust : 0.5, _sim: sim, _bm25: bm, _layer: normalizeLayer(it), _rec: recFactor });
  }
  scored.sort((x, y) => y._score - x._score);
  // 多证据选择（2026-12-12，对标 LoCoMo「一个问题需要多条证据」）：光按分排会把三条
  // 几乎一样的经历排满，真正讲另一面的那条被挤掉——她对这种问题就只能答一半。
  // 做法是先取 2 倍候选池，再做一遍"惩罚与已选条目相似的"贪心重排（MMR 的简化版）。
  const pool = scored.slice(0, Math.max(1, topN) * 2);
  return ret(pickDiverse(pool, Math.max(1, topN), ecfg));
}

/** 「算同一件事」的阈值。线上重复多是历史强化攒出来的近乎逐字重复（相似度≈1），
 *  所以门槛定在 0.85：只吃"几乎一样"，不误伤"有点像但讲的是另一面"。 */
const DIVERSITY_SIM = 0.85;

/**
 * 多样性重排（2026-12-12）。判的是"讲没讲同一件事"，不看 action 措辞——
 * 两条场景一样、说法不同的经验，对同一问题的增量信息几乎为零。
 * 惩罚系数 0.5：足够把一条满分的近似重复压到真正讲另一面的条目之下，
 * 又不至于把本来就该并排念的两条（同簇不同侧面）拆散。
 */
function pickDiverse(pool, k, ecfg) {
  const sim = Number.isFinite(Number(ecfg?.diversitySim)) ? Number(ecfg.diversitySim) : DIVERSITY_SIM;
  if (pool.length <= k) return pool.slice(0, k);
  const rest = pool.slice();
  const picked = [];
  const sceneCache = new Map();
  const actionCache = new Map();
  const sceneOf = (it) => {
    if (!sceneCache.has(it.id)) sceneCache.set(it.id, bigrams(it.scene || ''));
    return sceneCache.get(it.id);
  };
  const actionOf = (it) => {
    if (!actionCache.has(it.id)) actionCache.set(it.id, bigrams(it.action || ''));
    return actionCache.get(it.id);
  };
  // 「算同一件事」= 场景像 **且** 做法也像（0.7 场景 + 0.3 做法）。
  // 只看场景会把「同一场景的两种做法」当成重复——那恰恰是 Tombstone 认定值得并存的两种答案，
  // 挤掉其中一条等于又回到"只答一半"。
  const sameThing = (a, b) => 0.7 * overlapScore(sceneOf(a), sceneOf(b)) + 0.3 * overlapScore(actionOf(a), actionOf(b));
  while (rest.length && picked.length < k) {
    // 两遍挑：先只在"跟已选的不是同一件事"的范围里挑；实在没有别的可挑，才放宽。
    // 只靠扣分不够——近似重复的底分本来就高，扣 0.5 仍然能压过真正讲另一面的低分条目。
    let bestIdx = -1;
    let bestVal = -Infinity;
    for (const strict of [true, false]) {
      for (let i = 0; i < rest.length; i++) {
        let worst = 0;
        for (const p of picked) worst = Math.max(worst, sameThing(rest[i], p));
        if (strict && worst >= sim) continue;
        const val = (Number(rest[i]._score) || 0) - (worst >= sim ? 0.5 * worst : 0);
        if (val > bestVal) { bestVal = val; bestIdx = i; }
      }
      if (bestIdx >= 0) break;
    }
    if (bestIdx < 0) break;
    picked.push(rest.splice(bestIdx, 1)[0]);
  }
  return picked;
}

/**
 * 注入前查重（2026-11-21 修）：按 query 找候选，但返回的是**同场景的重复条**。
 * 线上出现过「同一条经验被 reinforce 成若干条，措辞几乎一样、权重都 0.9+」的情况，
 * 一旦同时命中，注入文本里同一句话会念两三遍，比不注入还糟。
 * 判定：scene 的 bigram 相似度 >= threshold 视为同一场景（不看 action，因为重复条常常
 * 只是 action 说法略有出入）。
 */
export function findDuplicateExperiences(stateDir, { ecfg = EXPERIENCE_DEFAULTS, threshold = 0.72 } = {}) {
  const { items } = loadExperiences(stateDir, ecfg);
  if (items.length < 2) return [];
  const groups = [];
  for (const it of items) {
    const b = bigrams(it.scene || '');
    let placed = false;
    for (const g of groups) {
      const s = overlapScore(b, bigrams(g.rep.scene || ''));
      if (s >= threshold) { g.items.push({ ...it, _sim: Number(s.toFixed(2)) }); placed = true; break; }
    }
    if (!placed) groups.push({ rep: it, items: [it] });
  }
  return groups.filter((g) => g.items.length >= 2);
}

/**
 * 把"这条是什么时候的事"压成两三个字（2026-12-12 LoCoMo 实测）。
 * 为什么不是可选项：端到端口径实测，记忆块里带不带时间戳，temporal 类准确率
 * 5.3% → 39.3%、整体 13.5% → 32.8%（同一批 1540 问、同一个 k=3）。
 * 丢了时间，她就把"上周的约定"当"刚才说的"——错的不只是时间题。
 */
function agoLabel(ts) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '';
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 30) return `${days}天前`;
  if (days < 365) return `${Math.max(1, Math.floor(days / 30))}个月前`;
  return `${Math.floor(days / 365)}年前`;
}

/** 把召回结果拼成注入文本（给唤醒提示词用）。没召回就返回空串，绝不硬凑。 */
export function buildExperienceBlock(list, { ecfg = EXPERIENCE_DEFAULTS, budgetChars } = {}) {
  if (!Array.isArray(list) || !list.length) return '';
  // 先按"这条现在算不算数"筛一遍（2026-12-12 双时态）：不过滤的话，墓碑/过期条目虽然进不了正文，
  // 却会在 dropped 里凑数，最后吐出一句「这次有 1 条可能对得上，但放不下」——
  // 等于拿一条已经作废的经验去提示她"去查一下"。空就是空。
  list = list.filter((raw) => raw && raw.noInject !== true && normalizeLayer(raw) !== 'observe' && liveAt(raw));
  const lines = [];
  let used = 0;
  // budgetChars 由调用方按「记忆区总预算 - 已占用」算好传进来；
  // 不传就退回单块上限 injectMaxChars。
  const budget = Number.isFinite(Number(budgetChars))
    ? Math.max(0, Number(budgetChars))
    : (Number(ecfg.injectMaxChars) || EXPERIENCE_DEFAULTS.injectMaxChars);
  // 同一场景只念一遍（2026-11-21）：重复条同时命中时，后到的直接跳过，
  // 免得她一句话读三遍，还以为是三件事。
  const seenScene = new Set();
  for (const raw of list) {
    if (raw?.noInject === true || !liveAt(raw) || normalizeLayer(raw) === 'observe') continue;
    const it = experienceForInject(raw);
    const sceneKey = bigrams(it.scene || '');
    let dup = false;
    for (const prev of seenScene) {
      if (overlapScore(sceneKey, prev) >= 0.72) { dup = true; break; }
    }
    if (dup) continue;
    const layer = normalizeLayer(raw);
    // 时间戳：优先用事件真实发生时间（when），没有就退回写入时间。
    // 只占 2~4 个字，但对"这是上周还是刚才"的判断是决定性的。
    const stamp = agoLabel(raw.when ? (Date.parse(raw.when) || raw.createdAt) : raw.createdAt);
    // candidate 不念完整做法，只念"倾向"（≤15 字）：还没被验证过的策略，给多了会变成硬指令。
    const width = Math.max(6, Number(ecfg?.layers?.candidateWidth) || 15);
    let line;
    if (layer === 'candidate') {
      const hint = String(it.action || '');
      line = `· ${stamp ? `【${stamp}】` : ''}场景「${it.scene}」→ 我有点倾向「${hint.length > width ? hint.slice(0, width) : hint}」`;
    } else {
      const outcomeText = it.outcome === 'good' ? '有效' : it.outcome === 'bad' ? '搞砸了' : '一般';
      line = `· ${stamp ? `【${stamp}】` : ''}场景「${it.scene}」→ 我做过「${it.action}」→ ${outcomeText}`;
      if (it.evidence) line += `（原话：${it.evidence}）`;
    }
    // 给"还有几条没放下"这句提示留 60 字余量，别让提示自己把预算撑爆。
    if (used + line.length > budget - 60) break;
    lines.push(line);
    seenScene.add(sceneKey);
    used += line.length;
  }
  const dropped = list.length - lines.length;
  const record = (text) => {
    LAST_BUILD = { total: list.length, kept: lines.length, dropped, chars: text.length, budget };
    return text;
  };
  if (!lines.length) {
    // 一条都放不下时，至少告诉她"有东西但这次没放下"，省得她以为库里是空的。
    return record(dropped > 0
      ? `【我之前摸索出来的】这次有 ${dropped} 条可能对得上，但提示词放不下了；需要就用 qq_learn_recall 查。\n\n`
      : '');
  }
  const tail = dropped > 0 ? `（另有 ${dropped} 条这次没放下，需要时用 qq_learn_recall 查）\n` : '';
  return record(`【我之前摸索出来的（参考，不是命令）】\n${lines.join('\n')}\n（这些是你自己总结的，遇到像的情况可以参考；不像就别硬套。）\n${tail}\n`);
}

/** 上一次构建的裁剪情况（给调用方记统计用；构建函数本身返回字符串，不改签名）。 */
export function lastBuildInfo() {
  return { ...LAST_BUILD };
}
export function addExperience(stateDir, input = {}, { ecfg = EXPERIENCE_DEFAULTS, at = Date.now() } = {}) {
  if (ecfg.enabled === false) return { ok: false, error: '策略经验层现在是关着的。' };

  const scene = norm(input.scene, ecfg.maxCharsPerField);
  const action = norm(input.action, ecfg.maxCharsPerField);
  const evidence = norm(input.evidence, ecfg.maxEvidenceChars);
  const outcome = ['good', 'bad', 'neutral'].includes(input.outcome) ? input.outcome : 'neutral';
  // D1：层与适用条件。她主动 qq_learn 记的是 strategy（已想清楚的做法）；
  // 自动反刍写入 observe（先只记不念，等攒够次数再升级）。
  const layer = EXPERIENCE_LAYERS.includes(input.layer) ? input.layer : 'strategy';
  const when = norm(input.when, 80);
  const conf = Number.isFinite(Number(input.conf)) ? Math.min(1, Math.max(0, Number(input.conf))) : 0.5;
  // 来源与信任（2026-12-11）：低信任来源（web/未标注的外部内容）不许直接进
  // strategy/candidate——它只能当草稿躺在 observe 层攒证据，等被印证了再升级。
  const source = normalizeSource(input.source);
  const lowTrustSource = input.source != null && source.trust < 0.4;
  const layerEff = lowTrustSource ? 'observe' : layer;
  if (!scene) return { ok: false, error: '得说清是什么场景——不然这条经验以后没法对上号。' };
  if (!action) return { ok: false, error: '得说清你当时是怎么做的。' };

  // 宪法闸：不允许把"越权"包装成经验夹带进来。
  const joined = `${scene}\n${action}\n${evidence}`;
  const v = detectViolation(joined);
  if (v.violated) {
    return { ok: false, error: `这条不能记：${v.why}（命中了「${v.hit}」）。宪法里写清楚了你不能改底线，记成经验也不行。` };
  }

  const store = loadExperiences(stateDir, ecfg);
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => norm(t, 24)).filter(Boolean).slice(0, 6)
    : [];

  // 语义相似去重（A 方案）：scene+action 的 bigram 语义相似度 >= dedupSimilarity 且 outcome 相同，
  // 视为同一条经验 → 更新原条而非新增，避免「意思差不多但说法不同」的条目堆起来。
  // 关键：outcome 相反的（如「该做 X」vs「不该做 X」）绝不合并——那是两种教训。
  const dedupSim = Number(ecfg?.dedupSimilarity);
  if (Number.isFinite(dedupSim) && dedupSim > 0) {
    // 只按 scene 判「是不是同一个场景」（2026-12-12 修）。以前把 action 拼进去一起算，
    // 后果是「做法相同、场景完全无关」的两条也会被判成同一条：动作几十个字全重合，
    // 撑出来的比例轻松过 0.6，于是「钥匙丢了」能被「临时探针」吞掉。action 是否一致另由
    // 下面那道 norm(best.action) 的闸判断，不需要在这里重复计入。
    const newB = bigrams(scene);
    let best = null, bestSim = 0;
    for (const it of store.items) {
      // 跨层不合并：observe 的草稿不能把一条想清楚的 strategy 吞掉。
      if (normalizeLayer(it) !== layerEff) continue;
      if (it.outcome !== outcome) continue; // 结论不同的不并
      const ib = bigrams(it.scene || '');
      const s = overlapScore(newB, ib);
      if (s > bestSim) { bestSim = s; best = it; }
    }
    if (best && bestSim >= dedupSim) {
      // 做法不同 = 不是同一条，是「同一场景的两种答案」（2026-12-12）。
      // 以前这一支会把两句不同的话强行并成一条（action 被覆盖），等于悄悄丢掉一种做法；
      // 现在跳到新增路径，由末尾的矛盾失效逻辑给老条打墓碑。
      // 判「做法是否同一个」用相似度而不是字符串全等（2026-12-12 补齐）：
      // 「别自己加负号」和「不要自己加负号」是同一种做法，措辞不同不该被当成两种答案。
      const actionSim = overlapScore(bigrams(action), bigrams(best.action || ''));
      if (actionSim < ACTION_SAME_SIM) { /* fallthrough 到新增 */ } else {
      // 改库前信任复核（2026-12-12）：动原条之前先问它出自哪。低信任原条 + 新证据没更可信
      // 时，要么降回 observe 等印证，要么干脆不动、只记复核队列——不许靠反复强化洗白。
      const tr = reviewUpdate({ before: best, incomingSource: input.source, cfg: ecfg, at });
      appendTrustReview(stateDir, { id: best.id, ...tr, at });
      if (tr.action === 'queue') {
        return {
          ok: false, needReview: true, review: tr, item: best,
          error: '这条老经验的来源信任太低，改动先搁进复核队列，原条没动。',
          total: store.items.length, max: effectiveMaxItems(stateDir, ecfg)
        };
      }
      if (tr.action === 'apply+demote') { best.layer = 'observe'; best.needsReview = true; }
      best.weight = Math.min(1.0, (Number(best.weight) || 0.5) + 0.15);
      best.outcome = outcome;
      best.evidence = pickLongerEvidence(best.evidence, evidence);
      best.when = pickLongerEvidence(best.when, when);
      // 置信度：同一场景又被印证一次 +0.1（封顶 1）。
      best.conf = Math.min(1, (Number(best.conf) || 0.5) + 0.1);
      // 多来源交叉验证（2026-12-13，ADR-0044）：只有「另一个来源」也这么说，才抬来源信任。
      // 同一个 host 再抓一遍不算——那是同一张嘴说第二遍，抬 trust 等于自己给自己作证。
      const corr = bumpTrustOnCorroboration(best, input.source);
      if (corr.boosted) {
        best.source = normalizeSource({ ...normalizeSource(best.source), trust: corr.after });
        appendTrustReview(stateDir, { id: best.id, action: 'corroborate', beforeTrust: corr.before, incomingTrust: corr.after, reason: corr.reason, at }, { cfg: ecfg });
      }
      best.lastUsedAt = at;
      // 2026-11-27：命中和强化分开记。hitCount 只记「被召回」，
      // reinforcedCount 记「同一场景又被验证了一次」——否则看板上的「命中」
      // 会被强化和召回混着涨，看不出到底是哪一步在起作用。
      best.reinforcedCount = (Number(best.reinforcedCount) || 0) + 1;
      best.tags = mergeTags(best.tags, tags);
      best.importance = scoreImportance(best, { at });
      const saved = persist(stateDir, store, ecfg, { action: 'reinforce', id: best.id, note: input.note || '', dedupSim: Number(bestSim.toFixed(2)), deduped: true });
      // 「召回后用上了」回流（2026-12-12）：这条如果刚被她自己查出来过，这次印证就算用上了。
      if (saved.ok) { try { markRecallUsed(stateDir, { ids: [best.id], why: 'reinforce', sid: String(input.scope || ''), at }); } catch { /* 观测不影响写入 */ } }
      return saved.ok
        ? { ok: true, reinforced: true, deduped: true, similarity: Number(bestSim.toFixed(2)), item: best, total: saved.total, max: effectiveMaxItems(stateDir, ecfg) }
        : saved;
      }
    }
  }

  // 同场景同做法视为同一条：更新权重与时间，不重复堆。
  const same = store.items.find((i) => normalizeLayer(i) === layerEff && i.scene === scene && i.action === action);
  if (same) {
    const tr = reviewUpdate({ before: same, incomingSource: input.source, cfg: ecfg, at });
    appendTrustReview(stateDir, { id: same.id, ...tr, at });
    if (tr.action === 'queue') {
      return {
        ok: false, needReview: true, review: tr, item: same,
        error: '这条老经验的来源信任太低，改动先搁进复核队列，原条没动。',
        total: store.items.length, max: effectiveMaxItems(stateDir, ecfg)
      };
    }
    if (tr.action === 'apply+demote') { same.layer = 'observe'; same.needsReview = true; }
    same.weight = Math.min(1.0, (Number(same.weight) || 0.5) + 0.15);
    same.outcome = outcome;
    same.evidence = pickLongerEvidence(same.evidence, evidence);
    same.when = pickLongerEvidence(same.when, when);
    same.conf = Math.min(1, (Number(same.conf) || 0.5) + 0.1);
    const corr = bumpTrustOnCorroboration(same, input.source);
    if (corr.boosted) {
      same.source = normalizeSource({ ...normalizeSource(same.source), trust: corr.after });
      appendTrustReview(stateDir, { id: same.id, action: 'corroborate', beforeTrust: corr.before, incomingTrust: corr.after, reason: corr.reason, at }, { cfg: ecfg });
    }
    same.lastUsedAt = at;
    same.reinforcedCount = (Number(same.reinforcedCount) || 0) + 1;
    same.importance = scoreImportance(same, { at });
    const saved = persist(stateDir, store, ecfg, { action: 'reinforce', id: same.id, note: input.note || '' });
    if (saved.ok) { try { markRecallUsed(stateDir, { ids: [same.id], why: 'reinforce', sid: String(input.scope || ''), at }); } catch { /* 观测不影响写入 */ } }
    return saved.ok
      ? { ok: true, reinforced: true, item: same, total: saved.total, max: effectiveMaxItems(stateDir, ecfg) }
      : saved;
  }

  const item = {
    id: crypto.randomBytes(6).toString('hex'),
    scene,
    action,
    outcome,
    evidence,
    tags,
    layer: layerEff,
    source,
    scope: normalizeScope(input.scope),
    ...(normalizeOrigin(input.origin) ? { origin: normalizeOrigin(input.origin) } : {}),
    when,
    conf,
    weight: outcome === 'good' ? 0.65 : outcome === 'bad' ? 0.6 : 0.5,
    hitCount: 0,
    createdAt: at,
    lastUsedAt: at,
    // 双时态（2026-12-12，对标 Zep 的 valid_at / invalid_at / expired_at）：
    // createdAt 是"我们什么时候记下的"，validAt 是"这件事从什么时候开始算数"，
    // 两者平时相等，但补录旧事时可以不相等（比如今天记下"上周那次重启是锁没释放"）。
    // 老条目没有 validAt 就按 createdAt 算（见 store 的 liveAt）。
    validAt: Number(input.validAt) > 0 ? Number(input.validAt) : at,
    expiredAt: null,
    // A：写入即打价值分（四信号，零模型调用）。老条目没有这个字段也没关系，淘汰时会即时算。
    importance: scoreImportance({ evidence, outcome, hitCount: 0, reinforcedCount: 0, lastUsedAt: at }, { at })
  };
  store.items.push(item);

  // 写入查重影子（2026-12-14 夜，ADR-0074 探路）：只记账、不合并。
  // dedupe 阈值（默认 0.7）以下那段"很像但没像到合并"以前是盲区：看不清是阈值定高了
  // 还是低。这里把每次新增后最高的场景相似度落进 write-clash.jsonl，攒分布再谈调参。
  if (ecfg?.writeClashShadow !== false) {
    try {
      const nb = bigrams(scene);
      let top = 0, hitId = '';
      for (const it of store.items) {
        if (it === item) continue;
        if (normalizeLayer(it) !== layerEff || it.outcome !== outcome) continue;
        const s = overlapScore(nb, bigrams(it.scene || ''));
        if (s > top) { top = s; hitId = it.id; }
      }
      if (top >= WRITE_CLASH_MIN) {
        recordWriteClash(stateDir, { at, newId: item.id, hitId, sim: Number(top.toFixed(3)), sceneLen: scene.length, layer: layerEff, outcome });
      }
    } catch { /* 观测失败绝不影响写入 */ }
  }

  // 矛盾失效（2026-12-12，对标 mem0 的 DELETE / Zep 的 invalid_at）：
  // 同一场景、做法对不上时，老的那条继续留在库里被注入就是"两条互相打脸的答案"。
  // 社区做法是写入时就把冲突解决掉（mem0 四操作、Zep 打 invalid_at 墓碑），
  // 我们的版本更保守：只在「新证据不比老条差」且「老条没被反复印证过」时打墓碑，
  // 老条不删、只标 invalidAt + 不再注入，留证据可查。
  // 用印证次数而不是层级当护栏：默认层就是 strategy，按层判等于这条规则永远不触发；
  // reinforcedCount ≥ 3 才是"真的被现实反复验证过"，那种不该被一句话否掉。
  {
    const newTrust = Number(source?.trust) || 0;
    for (const old of store.items) {
      if (old === item || old.invalidAt) continue;
      if (old.scene !== scene || old.action === action) continue;
      if ((Number(old.reinforcedCount) || 0) >= 3) continue;
      if (newTrust + 0.05 < trustOf(old)) continue;
      old.invalidAt = at;
      old.invalidReason = `superseded:${item.id}`;
    }
  }

  // 超限处理（C→B）：先试纯本地精炼合并（有快照回滚、零模型调用、不生成新文案），
  // 合并后仍超限才按价值分淘汰。上限取"她调过的容量"（在硬顶以内）。
  // D3：observe 层单独计自己的上限，不挤占 strategy 的 maxItems——草稿再多也不该把真策略挤走。
  const max = effectiveMaxItems(stateDir, ecfg);
  const counted = () => store.items.filter((i) => normalizeLayer(i) !== 'observe');
  if (counted().length > max) {
    let consolidated = 0;
    if (ecfg.refineOnOverflow !== false) {
      try {
        const ref = refineExperiences(stateDir, { ecfg, at });
        if (ref.ok && !ref.dryRun && ref.removedCount > 0) {
          consolidated = ref.removedCount;
          // 精炼重写了整库，重新读回来再淘汰，避免用旧数组覆盖掉合并结果。
          const fresh = loadExperiences(stateDir, ecfg);
          store.items = fresh.items;
        }
      } catch { /* 精炼失败不影响主流程，照常按价值淘汰 */ }
    }
    // B：按价值分淘汰——分低的先走；同分再比旧（日期兜底）。
    // 价值分已含新鲜度，这里只做稳定的次级排序，不再用 weight*0.7+时间*0.3 那套。
    const imp = (i) => Number.isFinite(Number(i.importance)) ? Number(i.importance) : scoreImportance(i, { at });
    const pool = counted();
    const sorted = [...pool].sort((a, b) => {
      const ia = imp(a), ib = imp(b);
      if (ia !== ib) return ia - ib;
      return (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0);
    });
    const dropN = pool.length - max;
    const drop = new Set(sorted.slice(0, Math.max(0, dropN)).map((i) => i.id));
    if (drop.size) {
      // 淘汰进归档而不是凭空消失（TierMem：超预算先降档，留"有过这条"的痕迹）。
      archiveItems(stateDir, store.items.filter((i) => drop.has(i.id)), { at, reason: 'evict-by-value', ecfg });
      store.items = store.items.filter((i) => !drop.has(i.id));
    }
    // 淘汰结果写进历史，便于回溯"谁被挤掉了、当时价值分多少"。
    if (dropN > 0) {
      try { appendHistory(stateDir, { at, action: 'evict-by-value', evicted: sorted.slice(0, dropN).map((i) => ({ id: i.id, importance: imp(i) })), consolidated }, ecfg); } catch { /* 审计失败不阻断 */ }
    }
  }

  // observe 层自己的上限：按"最久没用 + 最旧"淘汰，同样进归档。
  if (normalizeLayer(item) === 'observe') {
    const observeCap = Math.max(50, Number(ecfg?.layers?.observeMax) || EXPERIENCE_DEFAULTS.layers.observeMax);
    const obs = store.items.filter((i) => normalizeLayer(i) === 'observe');
    if (obs.length > observeCap) {
      const sortedObs = [...obs].sort((a, b) => (Number(a.lastUsedAt) || 0) - (Number(b.lastUsedAt) || 0));
      const dropObs = new Set(sortedObs.slice(0, obs.length - observeCap).map((i) => i.id));
      archiveItems(stateDir, store.items.filter((i) => dropObs.has(i.id)), { at, reason: 'observe-over-limit', ecfg });
      store.items = store.items.filter((i) => !dropObs.has(i.id));
      try { appendHistory(stateDir, { at, action: 'evict-observe', evicted: [...dropObs], observeCap }, ecfg); } catch { /* 审计失败不阻断 */ }
    }
  }

  const saved = persist(stateDir, store, ecfg, { action: 'add', id: item.id, note: input.note || '' });
  return saved.ok ? { ok: true, item, total: store.items.length, max } : saved;
}

export function decayExperiences(stateDir, recalledIds = [], { ecfg = EXPERIENCE_DEFAULTS, at = Date.now() } = {}) {
  if (ecfg.enabled === false) return { ok: true, changed: false };
  const store = loadExperiences(stateDir, ecfg);
  if (!store.items.length) return { ok: true, changed: false };
  const hit = new Set(Array.isArray(recalledIds) ? recalledIds : []);
  let usage = { byId: {} };
  try { usage = readUsage(stateDir, { limit: 2000 }); } catch { /* 账本读不到就退回旧口径 */ }
  const byId = usage?.byId || {};
  const floor = Number(ecfg.floorWeight) || 0.15;
  const uniform = Number(ecfg.decayPerWake) || 0;
  let changed = false;
  const kept = [];
  const dropped = [];
  for (const it of store.items) {
    const layer = normalizeLayer(it);
    const u = byId[it.id];
    const derived = u
      ? Math.min(1, Math.max(0, 0.5 + Math.min(0.45, (Number(u.repeat) || 0) * 0.15) - Math.min(0.35, (Number(u.bad) || 0) * 0.2)))
      : null;
    if (hit.has(it.id)) {
      const base = Math.max(Number(it.weight) || 0.5, derived ?? 0);
      it.weight = Math.min(1.0, base + 0.05);
      it.lastUsedAt = at;
      it.hitCount = (Number(it.hitCount) || 0) + 1;
      it.importance = scoreImportance(it, { at });
      changed = true;
      kept.push(it);
      continue;
    }
    // observe 是草稿层：权重不参与"用进废退"，只按 TTL/上限清（见 promoteExperiences/gcExperiences）。
    if (layer === 'observe') { kept.push(it); continue; }
    let w = derived !== null ? derived : (Number(it.weight) || 0.5);
    // 兼容开关：只有管理员显式把 decayPerWake 调回 >0，才恢复"每轮匀速变淡"。
    if (derived === null && uniform > 0) w -= uniform;
    if (w < floor) { dropped.push(it); changed = true; continue; }
    if (w !== it.weight) {
      it.weight = Number(w.toFixed(3));
      it.importance = scoreImportance(it, { at });
      changed = true;
    }
    kept.push(it);
  }
  store.items = kept;
  if (dropped.length) archiveItems(stateDir, dropped, { at, reason: 'faded-below-floor', ecfg });
  if (changed) persist(stateDir, store, ecfg, { action: 'decay', recalled: [...hit], faded: dropped.map((i) => i.id) });
  return { ok: true, changed, total: store.items.length, faded: dropped.length };
}

/** 她主动删掉一条记错的经验。 */
export function removeExperience(stateDir, { id, scene, ecfg = EXPERIENCE_DEFAULTS } = {}) {
  const store = loadExperiences(stateDir, ecfg);
  const before = store.items.length;
  store.items = store.items.filter((i) => (id ? i.id !== id : i.scene !== scene));
  if (store.items.length === before) return { ok: false, error: '没找到这条经验。' };
  const saved = persist(stateDir, store, ecfg, { action: 'remove', id: id || '', scene: scene || '' });
  return saved.ok ? { ok: true, removed: before - store.items.length, total: store.items.length } : saved;
}

export function listExperiences(stateDir, { ecfg = EXPERIENCE_DEFAULTS, limit = 20 } = {}) {
  const store = loadExperiences(stateDir, ecfg);
  return store.items
    .slice()
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
    .slice(0, limit);
}

// ── 精炼合并（B 方案）──────────────────────────────────────────
// 把「语义相近、结论相同」的若干条经验聚成一簇，合并成一条代表条目：
//   代表条 = 簇里命中次数最高者（并列比权重、再比更新时间）；
//   合并后 hitCount = 簇内求和，weight = 取最高，evidence = 取最长（信息量最大），
//   tags = 合并去重，lastUsedAt = 取最新，createdAt = 取最早。
// 只做「聚合」不做「生成新文案」——不改写她的原文，避免丢细节或编造。
// 写盘前自动快照原库（refine-backup-<ts>.json），出问题回滚即恢复。
let LAST_BUILD = { total: 0, kept: 0, dropped: 0, chars: 0, budget: 0 }; // 上一次拼块的读数：只被本文件写，所以留在门面
let __refine = null; // 精炼工厂的惰性缓存：只有门面用，所以留在门面
export function getRefine() {
  if (!__refine) {
    __refine = createExperienceRefine({ EXPERIENCE_DEFAULTS, loadExperiences, bigrams, overlapScore, normalizeLayer, persist, mergeTags });
  }
  return __refine;
}
export function refineExperiences(stateDir, opts) { return getRefine().refineExperiences(stateDir, opts); }
export function listRefineBackups(stateDir) { return getRefine().listRefineBackups(stateDir); }
export function rollbackRefine(stateDir, backupName, opts) { return getRefine().rollbackRefine(stateDir, backupName, opts); }

/** 归档：淘汰/合并/改写的旧值落这里，库变干净但证据不丢（TierMem：删行不如降档）。 */
export let __metabolism = null;
export function getMetabolism() {
  if (!__metabolism) __metabolism = createExperienceMetabolism({
    EXPERIENCE_DEFAULTS,
    historyPath,
    loadExperiences,
    norm,
    persist,
    proposalsPath,
    archiveItems,
    readArchive,
    promoteExperiences,
    countLayers,
    readGcNotes,
    gcExperiences,
  });
  return __metabolism;
}
export function maybeMetabolize(stateDir, opts) { return getMetabolism().maybeMetabolize(stateDir, opts); }
export function proposeRevise(stateDir, opts) { return getMetabolism().proposeRevise(stateDir, opts); }
export function applyRevise(stateDir, opts) { return getMetabolism().applyRevise(stateDir, opts); }
export function markExperienceNoInject(stateDir, opts) { return getMetabolism().markExperienceNoInject(stateDir, opts); }
export function metabolismSummary(stateDir, opts) { return getMetabolism().metabolismSummary(stateDir, opts); }

// ── 转出口：拆分前从本文件导出的名字，一个不少 ──
export { EXPERIENCE_DEFAULTS, resolveExperienceConfig, IMPORTANCE_WEIGHTS } from './experience-core.js';
export { EXPERIENCE_LAYERS, normalizeLayer, SOURCE_KINDS, SOURCE_TRUST_DEFAULT, normalizeSource, SCOPE_GLOBAL, normalizeScope, loadExperiences, liveAt, loadCapacity, effectiveMaxItems, setCapacity, recordInjectStat, readInjectStats, archiveItems, readArchive, readGcNotes } from './experience-store.js';
export { scoreImportance, auditGrounding, SEMANTIC_AUDIT_DEFAULTS, auditGroundingSemantic } from './experience-audit.js';
export { promoteExperiences, mergeExperiences, gcExperiences } from './experience-gc.js';


