// 分层 × 使用 × 注入面 审计（2026-12-14 夜，记忆线）
// 只读、零写入、零网络：把"分层到底有没有在起作用"变成可复算的读数。
//
// 为什么要有它：注入侧排序是 sim*0.6 + weight*0.25 + conf*0.15 + bm*0.15。
// 如果 strategy（"已确认、逐字给做法"）的 conf / weight 反而低于 candidate，
// 那 layer 只是贴在条目上的标签，排序全靠相似度——分层维就是纸面分。
// 判据（都能判红）：
//   ① 层序倒挂：strategy 的 conf 中位 < candidate 的 conf 中位（两边各 ≥3 条才判断，
//      样本太小不做结论——3 条以下的中位数说明不了"层"的事）。
//   ② 召回-权重脱钩：**被印证过**的高频召回（hitCount ≥ 50 且 reinforcedCount > 0）
//      里 weight < 0.5 的占比 ≥ 50%（≥3 条才判断）。
//      v2（2026-12-14 夜自我纠正）：初版只看 hitCount，"召回多=该涨权"——但真库 21 条高频
//      条目 reinforcedCount **全是 0**（只被看见、从没被验证）。按"召回"抬权等于把"被看见"
//      当"被验证"，正是社区明令禁止的。判据改看"用过却没回流"，否则会造出假问题。
// 观察项（不判红）：注入面宽度。observe 是草稿层、设计上不注入（ADR-0041），
// 所以 226 条里只有 30 条能进提示词是"设计后果"，不是故障——但它必须可见，
// 不然会一直以为"库有 200 多条经验都在用"。
import fs from 'node:fs';
import { storePath, normalizeLayer, liveAt } from './experience-store.js';
import { recallExperiences } from './experience-lib.js';
import { EXPERIENCE_DEFAULTS } from './experience-core.js';

export const LAYER_AUDIT_DEFAULTS = { hotHits: 50, hotWeight: 0.5, hotRatio: 0.5, minSample: 3, probe: false, probeQ: 12, contestRatio: 0.2 };

// 层间竞争探针（2026-12-14 夜）：第一版只按"数据标定"判红，但校准 dry-run 证明——
// 把 23 条 strategy 的 weight/conf 抬到下限，20 问的 top5 排序一个都没变（相似度项占 0.6，
// 权重差 0.06 不够翻盘）。所以"倒挂"有没有伤害，取决于**同一个问题会不会同时召回不同层**。
// 跨层竞争多 → 倒挂有行为伤害；几乎不竞争 → 降为 watch（数据该修，但不急）。
function probeCrossLayer(stateDir, items, qN) {
  const qs = [];
  for (const it of items) {
    if (normalizeLayer(it) === 'observe') continue;
    const s = String(it.scene || '').trim();
    if (s.length >= 4 && !qs.includes(s)) qs.push(s);
    if (qs.length >= qN) break;
  }
  let multi = 0; let got = 0;
  for (const q of qs) {
    try {
      const r = recallExperiences(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS, limit: 3 });
      if (!r.length) continue;
      got += 1;
      if (new Set(r.map((x) => normalizeLayer(x))).size > 1) multi += 1;
    } catch { /* 探针失败不判，不影响主读数 */ }
  }
  return { queries: got, multiLayer: multi, ratio: got ? multi / got : 0 };
}

const round2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const median = (arr) => {
  if (!arr.length) return null;
  const v = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

export function layerAudit(stateDir, opts = {}) {
  const cfg = { ...LAYER_AUDIT_DEFAULTS, ...(opts || {}) };
  const file = storePath(stateDir);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { ok: false, file, error: `读不到经验库：${e.message}`, total: 0, layers: {}, checks: [], verdict: 'unknown' };
  }
  const items = Array.isArray(raw) ? raw : (raw.items || []);

  const buckets = { strategy: [], candidate: [], observe: [] };
  for (const it of items) buckets[normalizeLayer(it)].push(it);
  // n = 层里条目总数；live = 其中时间上还算数（没被 superseded/过期）的条数。
  // 2026-12-16：两层数必须分开看。本机 strategy 32 里 3 条、candidate 5 里 1 条是 12-12 03:35
  // 被同一条 725352e133b1 取代后标了 invalidAt 的死条——它们是双时态要留的历史（asof 要能回看
  // "失效前还算数"），不该删，但永远不可能再被注入、也永远不会涨 repeat。
  // 只报 n 会让人把"4 条候选一直 repeat=0"误判成判据太严，实际其中 1 条是死的、另 4 条样本不够。
  const stat = (arr) => (arr.length
    ? { n: arr.length, live: arr.filter((x) => liveAt(x)).length, confMed: round2(median(arr.map((x) => Number(x.conf) || 0))), weightMed: round2(median(arr.map((x) => Number(x.weight) || 0))) }
    : { n: 0, live: 0, confMed: null, weightMed: null });
  const layers = { strategy: stat(buckets.strategy), candidate: stat(buckets.candidate), observe: stat(buckets.observe) };

  // 注入面：非草稿层 + 没标 noInject + 时间上算数（墓碑/过期都不算）
  const injectable = items.filter((it) => normalizeLayer(it) !== 'observe' && it.noInject !== true && liveAt(it));
  const hot = injectable.filter((it) => (Number(it.hitCount) || 0) >= cfg.hotHits);
  // v2：只有"真被印证过"的才要求权重上浮
  const hotRef = hot.filter((it) => (Number(it.reinforcedCount) || 0) > 0);
  const hotLow = hotRef.filter((it) => (Number(it.weight) || 0) < cfg.hotWeight);
  const useLoop = { hot: hot.length, reinforced: hotRef.length, ratio: hot.length ? hotRef.length / hot.length : 0 };

  const checks = [];
  const crossLayer = cfg.probe ? probeCrossLayer(stateDir, items, cfg.probeQ) : null;
  if (layers.strategy.n >= cfg.minSample && layers.candidate.n >= cfg.minSample
    && layers.strategy.confMed < layers.candidate.confMed) {
    const contested = crossLayer ? crossLayer.ratio >= cfg.contestRatio : true;
    checks.push({
      id: 'layer-order', level: (cfg.probe && !contested) ? 'watch' : 'bad',
      msg: `层序倒挂：strategy 的 conf 中位 ${layers.strategy.confMed} 低于 candidate ${layers.candidate.confMed}`
        + (crossLayer ? `；跨层竞争 ${crossLayer.multiLayer}/${crossLayer.queries} 问（${Math.round(crossLayer.ratio * 100)}%）${contested ? '——有行为伤害' : '——层间几乎不竞争，暂无行为伤害'}` : ''),
    });
  }
  if (hotRef.length >= 3 && (hotLow.length / hotRef.length) >= cfg.hotRatio) {
    checks.push({
      id: 'hot-weight', level: 'bad',
      msg: `召回-权重脱钩：高频(≥${cfg.hotHits})且被印证过 ${hotRef.length} 条里 ${hotLow.length} 条 weight<${cfg.hotWeight}（${Math.round((hotLow.length / hotRef.length) * 100)}%）——用过却没回流权重`,
    });
  }

  return {
    ok: true, file, total: items.length, layers,
    injectable: injectable.length,
    cover: items.length ? Math.round((injectable.length / items.length) * 100) : 0,
    hot: { hits: cfg.hotHits, weight: cfg.hotWeight, n: hot.length, reinforced: hotRef.length, lowWeight: hotLow.length },
    useLoop,
    crossLayer,
    checks,
    verdict: checks.some((c) => c.level === 'bad') ? 'bad' : (checks.length ? 'watch' : 'ok'),
  };
}
