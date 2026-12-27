// 语义召回通道（2026-12-11）
//
// 病因：准入一直是 bigram 独裁，换说法就漏（「住哪」对不上「住址」）。
// 自建基准把这点量出来了：Recall@5 只有 66.5%，漏的全是跨措辞。
// BM25 救不了同义（没有共同 bigram 就没有信号），唯一正解是向量。
//
// 设计上刻意做小的三件事：
//   1. **不动准入语义**：向量只在"余弦高到能单独放行"时才通过 admitExtra 放行，
//      否则只参与排序（rankBoost）。旧调用方不传这两个参数，判据一个字都不变。
//   2. **向量落盘缓存**：条目向量按 (id, 场景哈希) 缓存，句子没改就不重算；
//      一次维护最多算 maxPerRun 条，避免把接口打爆。
//   3. **失败即降级**：没 key、超时、接口 5xx、返回维度不对——一律返回 null，
//      调用方退回纯字面召回。语义是"加分项"，不是"生死线"。
//
// 与内核包的关系：这里只依赖 embedder 注入（内核里是 embedder.js 的 bailianEmbed），
// 换任何 OpenAI 兼容的 embedding 服务都行。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { bailianEmbed, cosine } from '../bailian-api.js';
import { recallExperiences, EXPERIENCE_DEFAULTS } from './experience-lib.js';
import { recordRecall } from './experience-metrics.js';

export const SEMANTIC_DEFAULTS = {
  enabled: true,
  model: 'text-embedding-v4',
  dim: 512,
  // 余弦达到它才"单独放行"（bigram 判 0 也能被召回）。
  // 2026-12-12 由 0.55 降到 0.50（ADR-0034）：244 条语料扫参，0.50 的 Recall 0.6025 /
  // MRR 0.5443，0.55 是 0.5451 / 0.5049；代价是每轮多注入约 34 字、多 0.6 条低相关经验。
  // 再降到 0.45 分数更高（0.6352 / 0.5585）但废条涨到 4.02 条——等于每轮塞一半无关经验，没跟。
  admitGate: 0.50,
  // 参与排序的权重上限：cos * weight 加进 score（score 的主项是 sim*0.6）。
  weight: 0.25,
  // 语义去冗余（2026-12-13）：同一件事最多占 keep 个名额。线上账本实测 227 次注入里
  // 两两同族对 32.2%，34.9% 的注入行 5 条里有 4 条同题（"他熬夜还嘴硬时"在 strategy/candidate 各一条），
  // 等于注入预算大半花在同一句话上。判据用向量不用 bigram：pickDiverse 的 0.85 只吃"几乎逐字重复"，
  // 同义不同词进不来。关法：dedupe=false。
  dedupe: true,
  dedupeSim: 0.7,
  dedupeKeep: 2,
  timeoutMs: 1500,
  // 查询侧单独的超时（2026-12-12，ADR-0025）：唤醒时这一步的耗时**直接加在首字上**，
  // 实测 p50 158ms / p95 411ms。（2026-12-20 更正：面板 slow-recall 线已从 300ms 统一到
  // 1200ms，与 memory-upkeep 的 LAT_P95_MAX 同口径——300 那条线在远端 embed 243ms 下限之上必红。）
  // 批量建向量可以慢（一次几十条、在后台补），查询不行——超时就退回字面，
  // 少一轮语义只是排序略差，拖慢首字是每句都能感觉到的。
  //
  // 2026-12-14 复核：280ms 定得比实测 p95（411ms）还紧，等于**每次窗口里约 6% 的查询
  // 必然撞线降级**（recall.jsonl 实测 degrade 68/1118，且降级行耗时 300~400ms 正是超时开销）。
  // 单点 512 维 embed 往返重测 p50 161ms / min 118ms / max 274ms（6 次全成功），说明服务是好的、
  // 是这个阈值太激进。改 600ms：覆盖 p95 且留 2~3 倍抖动余量；真正的极端卡由下面的熔断兜。
  queryTimeoutMs: 600,
  maxPerRun: 64,
  batch: 10
};

function vectorsPath(stateDir) {
  return path.join(stateDir, 'experience', 'vectors.json');
}

export function readVectorCache(stateDir) {
  try {
    const d = JSON.parse(fs.readFileSync(vectorsPath(stateDir), 'utf8'));
    if (!d || typeof d !== 'object' || !d.items) return { model: '', dim: 0, items: {} };
    return d;
  } catch {
    return { model: '', dim: 0, items: {} };
  }
}

// 热读缓存（2026-12-13，ADR-0057）：vectors.json 每次召回都 parse 一遍（899 KB，约 6–10ms），
// 但文件绝大多数时间不变。按 (mtimeMs,size) 失效，变了才重读。
// 注意：只给**只读**调用方用（semanticRecall 只读）；syncItemVectors 会就地改 cache 对象，
// 它必须走 readVectorCache 每次从磁盘取，否则内存里的对象会跟写盘结果打架。
const vectorHot = new Map(); // stateDir → { key, data }
export function readVectorCacheHot(stateDir) {
  try {
    const st = fs.statSync(vectorsPath(stateDir));
    const key = `${st.mtimeMs}:${st.size}`;
    const m = vectorHot.get(stateDir);
    if (m && m.key === key) return m.data;
    const data = readVectorCache(stateDir);
    vectorHot.set(stateDir, { key, data });
    return data;
  } catch {
    return { model: '', dim: 0, items: {} };
  }
}

function writeVectorCache(stateDir, cache) {
  try {
    fs.mkdirSync(path.join(stateDir, 'experience'), { recursive: true });
    const tmp = `${vectorsPath(stateDir)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
    fs.renameSync(tmp, vectorsPath(stateDir));
    vectorHot.delete(stateDir); // 写盘后让热读失效，下次读会拿到新文件
    return true;
  } catch {
    return false;
  }
}

const hashText = (s) => crypto.createHash('sha1').update(String(s || ''), 'utf8').digest('hex').slice(0, 16);

// 场景 + 动作都进向量：只嵌场景，"怎么做"的信息就丢了，而经验的价值一半在怎么做。
function itemText(it) {
  return `${it.scene || ''}｜${it.action || ''}`;
}

/**
 * 维护条目向量：只补"缺的"和"场景变了的"，一次最多 maxPerRun 条。
 * @returns {Promise<{ok:boolean, added:number, pending:number, error?:string}>}
 */
export async function syncItemVectors(stateDir, { items = null, sem = SEMANTIC_DEFAULTS, log = () => {}, embed = bailianEmbed } = {}) {
  if (sem.enabled === false) return { ok: true, added: 0, pending: 0 };
  const cache = readVectorCache(stateDir);
  if (cache.model && cache.model !== sem.model) { cache.items = {}; cache.dim = 0; } // 换模型 = 旧向量作废

  let live = items;
  if (!live) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8'));
      live = Array.isArray(d.items) ? d.items : [];
    } catch {
      live = [];
    }
  }

  const need = [];
  const seen = new Set();
  for (const it of live) {
    if (!it?.id) continue;
    seen.add(it.id);
    const h = hashText(itemText(it));
    const cur = cache.items[it.id];
    if (cur && cur.h === h && Array.isArray(cur.v) && cur.v.length === sem.dim) continue;
    need.push({ id: it.id, h, text: itemText(it) });
  }
  // 清掉已删除条目，避免缓存无限长大
  for (const id of Object.keys(cache.items)) if (!seen.has(id)) delete cache.items[id];

  if (!need.length) {
    cache.model = sem.model; cache.dim = sem.dim;
    writeVectorCache(stateDir, cache);
    return { ok: true, added: 0, pending: 0 };
  }

  const slice = need.slice(0, Math.max(1, sem.maxPerRun));
  let added = 0;
  for (let i = 0; i < slice.length; i += sem.batch) {
    const group = slice.slice(i, i + sem.batch);
    const r = await embed({
      input: group.map((g) => g.text),
      model: sem.model,
      dimensions: sem.dim,
      timeoutMs: sem.timeoutMs,
      log
    });
    if (!r || !Array.isArray(r.vectors)) return { ok: false, added, pending: need.length - added, error: '向量接口失败' };
    group.forEach((g, k) => {
      const v = r.vectors[k];
      if (Array.isArray(v) && v.length === sem.dim) {
        cache.items[g.id] = { h: g.h, v: v.map((x) => Math.round(x * 1e5) / 1e5) };
        added++;
      }
    });
  }
  cache.model = sem.model; cache.dim = sem.dim;
  writeVectorCache(stateDir, cache);
  return { ok: true, added, pending: need.length - added };
}

// 查询向量：内存里留最近 64 条，同一句话不重复算（同一轮里可能被召回两次）。
const queryCache = new Map();
export function _clearQueryCache() { queryCache.clear(); }
export function _resetEmbedBreaker() { embedOpenUntil = 0; } // 测试/排障用：手动半开

// ── 查询向量持久缓存（2026-12-13，ADR-0057）────────────────────────────
// 进程内 LRU 只在"桥接进程活着"时有；重启、memory-upkeep、各种脚本都会重新打一次 embed API。
// 同模型同文本的向量恒定，所以落盘是安全的（key 里带 model+dim，换模型自动作废）。
// 社区口径（三篇一致）：query embedding 缓存是最划算的一层，迟早要落到"跨进程"。
// 2026-12-16 收口：上限从 1000 收到 300、落盘节流从 800ms 拉到 3000ms。
// 实测底账：721 条 × 512 维 = 7.78 MB，单次 JSON.parse 51ms；每次落盘后 queryDiskMem 失效，
// 下一次召回又整份 parse 一遍，且每 800ms 重写一次 7.8MB —— 在注入热路径上是纯开销。
// 查询文本是"最近对话切片"，几乎不复用，缓存本来就难命中；进程内 LRU(64) 已挡住同轮重复，
// 所以留 300 条足够兜住"同一句话被反复召回"，同时把文件压到 ~2.3 MB、写盘次数降 4 倍。
const QUERY_DISK_MAX = 300;
const queryDiskMem = new Map(); // stateDir → { key, data }
const queryFlushTimer = new Map();

function queryDiskPath(stateDir) {
  return path.join(stateDir, 'experience', 'vectors-query.json');
}

function readQueryDisk(stateDir) {
  try {
    const st = fs.statSync(queryDiskPath(stateDir));
    const key = `${st.mtimeMs}:${st.size}`;
    const m = queryDiskMem.get(stateDir);
    if (m && m.key === key) return m.data;
    const d = JSON.parse(fs.readFileSync(queryDiskPath(stateDir), 'utf8'));
    const data = d && d.items && typeof d.items === 'object' ? d : { model: '', dim: 0, items: {} };
    queryDiskMem.set(stateDir, { key, data });
    return data;
  } catch {
    return { model: '', dim: 0, items: {} };
  }
}

export function queryDiskStats(stateDir) {
  const d = readQueryDisk(stateDir);
  return { model: d.model, dim: d.dim, count: Object.keys(d.items || {}).length };
}

function rememberQueryVec(stateDir, sem, h, v) {
  try {
    const data = readQueryDisk(stateDir);
    if (data.model !== sem.model || data.dim !== sem.dim) { data.model = sem.model; data.dim = sem.dim; data.items = {}; }
    data.items[h] = v;
    const ks = Object.keys(data.items);
    if (ks.length > QUERY_DISK_MAX) for (const k of ks.slice(0, ks.length - QUERY_DISK_MAX)) delete data.items[k];
    if (queryFlushTimer.has(stateDir)) return;
    // 写盘节流：一次对话会连续打几十个 query，每条都同步写 1MB 会拖慢；攒 800ms 落一次。
    // （2026-12-16：节流窗口没动——单测 test-semantic-cache 的 C4~C6 按 900ms 等落盘，
    //  拉长会连带改成测实现细节；真正降下来的是文件本身，见 QUERY_DISK_MAX 1000→300。）
    const timer = setTimeout(() => {
      queryFlushTimer.delete(stateDir);
      try {
        fs.mkdirSync(path.join(stateDir, 'experience'), { recursive: true });
        const tmp = `${queryDiskPath(stateDir)}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ model: data.model, dim: data.dim, at: Date.now(), items: data.items }), 'utf8');
        fs.renameSync(tmp, queryDiskPath(stateDir));
        queryDiskMem.delete(stateDir); // 下次读拿新文件
      } catch { /* 写不进就下次再写，别挡召回 */ }
    }, 800);
    timer.unref?.();
    queryFlushTimer.set(stateDir, timer);
  } catch { /* 缓存失败不影响召回 */ }
}

// 规范化只做"对语义无影响"的那部分：折叠空白 + trim。大小写/标点不改——那会改变向量含义。
const normQuery = (t) => String(t || '').replace(/\s+/g, ' ').trim();

// 熔断（2026-12-14）：查询侧 embed 失败/超时后，60s 内直接走字面兜底，不再每次都等一个超时。
// 社区通用做法是 circuit breaker（失败计数 → 打开 → 半开探测）；这里只做最轻的一档：
// 打开期间省掉超时开销（首字不被反复拖），60s 后自动半开、成功即清零。
const EMBED_COOLDOWN_MS = 60_000;
let embedOpenUntil = 0;

// meta（2026-12-16 夜）：可选出参，把"这次查询向量是热的还是冷的"记下来。
// 为什么要：注入延迟 p50 混着两拨完全不同的账——命中本地向量（几乎 0ms）和真跑远端 embed（约 243ms），
// 混在一起算 p50 只会得出一个既不代表缓存、也不代表接口的中间数。meta 由调用方传，缺省不传即零影响。
async function embedQuery(stateDir, text, sem, log, embed = bailianEmbed, meta = null) {
  const q = normQuery(text);
  const h = hashText(`${sem.model}|${sem.dim}|${q}`);
  if (queryCache.has(h)) {
    if (meta) meta.fromCache = 'mem';
    return queryCache.get(h);
  }
  if (stateDir) {
    const disk = readQueryDisk(stateDir);
    const dv = disk.model === sem.model && disk.dim === sem.dim ? disk.items[h] : null;
    if (Array.isArray(dv) && dv.length === sem.dim) {
      queryCache.set(h, dv);
      if (queryCache.size > 64) queryCache.delete(queryCache.keys().next().value);
      if (meta) meta.fromCache = 'disk';
      return dv;
    }
  }
  if (Date.now() < embedOpenUntil) {
    if (meta) meta.breaker = true;
    return null; // 熔断窗口内：不试网络，直接降级
  }
  const tEmbed = Date.now();
  let r = null;
  try {
    r = await embed({ input: [q], model: sem.model, dimensions: sem.dim, timeoutMs: sem.queryTimeoutMs ?? sem.timeoutMs, log });
  } catch (e) {
    log(`[语义] 查询 embed 抛出：${String(e?.message ?? e).slice(0, 80)}`);
    r = null;
  }
  const v = r?.vectors?.[0];
  if (!Array.isArray(v) || v.length !== sem.dim) {
    embedOpenUntil = Date.now() + EMBED_COOLDOWN_MS; // 打开熔断：60s 内不吃超时
    if (meta) meta.breaker = true;
    return null;
  }
  embedOpenUntil = 0;
  if (meta) { meta.fromCache = false; meta.embedMs = Date.now() - tEmbed; }
  queryCache.set(h, v);
  if (queryCache.size > 64) queryCache.delete(queryCache.keys().next().value);
  if (stateDir) rememberQueryVec(stateDir, sem, h, v);
  return v;
}

// ── 召回结果缓存（Tier 2，按语料版本失效）───────────────────────────────
// 社区提醒这条最危险：语料一更新，旧结果就是陈旧答案。所以 key 里钉死 policy.json 的
// (mtimeMs,size)——写一次库版本就变，缓存自动失效，不靠 TTL 猜。
const resultCache = new Map(); // stateDir → { ver, entries: Map }
export function _clearResultCache() { resultCache.clear(); }

function corpusVersion(stateDir) {
  try {
    const st = fs.statSync(path.join(stateDir, 'experience', 'policy.json'));
    return `${st.mtimeMs}:${st.size}`;
  } catch { return '0'; }
}

/**
 * 带语义的召回：先算语义，再交给 recallExperiences 做最终打分。
 * 语义只提供两样东西——排序加成（rankBoost）与"余弦足够高时单独放行"（admitExtra）。
 * 任何一步失败都退回纯字面召回，绝不让注入整段消失。
 *
 * @returns {Promise<Array>} 与 recallExperiences 同形状（带 _score）
 */
/**
 * 语义去冗余（2026-12-13，ADR-0057 第二轮）。
 * 输入是按分排好的候选；第一条（分最高）永远保留——gold 不会因为去重被整段挤掉。
 * 之后每条都与已选条目比余弦，同族已满 keep 条就跳过。
 * 只吃"意思一样"（默认 0.7），不吃"同一主题的两个侧面"——0.6 会把 163/177 并成一族，太凶。
 */
export function dedupeByVector(list, vecs, { sim = 0.7, keep = 2 } = {}) {
  if (!Array.isArray(list) || list.length <= keep) return list;
  const out = [];
  for (const it of list) {
    const v = vecs?.[it.id]?.v;
    if (!Array.isArray(v)) { out.push(it); continue; }
    let fam = 0;
    for (const p of out) {
      const pv = vecs?.[p.id]?.v;
      if (!Array.isArray(pv) || pv.length !== v.length) continue;
      if (cosine(v, pv) >= sim) fam++;
    }
    if (fam >= keep) continue;
    out.push(it);
  }
  return out;
}

export async function semanticRecall(stateDir, queryText, { ecfg = EXPERIENCE_DEFAULTS, limit, scope, sem = SEMANTIC_DEFAULTS, log = () => {}, embed = bailianEmbed, warm = true, trace = true, meta = null } = {}) {
  const t0 = Date.now();
  let mode = { sem: false, degrade: false, vec: 0, items: 0 };
  // 段内细分（2026-12-23 夜）：注入账里 seg.recall 是"语义召回整段"，可它一笔能到 183 秒，
  // 而 cpu 只有零点几秒——光看总数无法判断是卡在 embed、读盘、打分还是别的。这里按内部步骤
  // 再切一刀，只经 meta 出参（不传 meta 时零开销、不写任何账），供注入侧落 inject-stats.semSeg。
  const semSeg = {};
  let segT = t0;
  const lap = (k) => {
    const n = Date.now();
    semSeg[k] = (semSeg[k] || 0) + (n - segT);
    segT = n;
  };
  const ver = corpusVersion(stateDir);
  const rkey = hashText(`${ver}|${normQuery(queryText)}|${scope || ''}|${limit || ''}|${sem.model}|${sem.admitGate}|${sem.weight}|${sem.dedupe}|${sem.dedupeSim}|${sem.dedupeKeep}|${process.env.EXPERIENCE_BM25_ADMIT || ''}`);
  // 2026-12-26（收口 8a742ba）：rkey 的 corpusVersion+hash 以前全被并进下面那段 'rchit'，
  // 于是「读语料版本」和「查结果缓存」两件完全不同的事共用一个数字，看账分不清慢在哪一端。
  lap('rkey');
  const cacheable = sem.cache !== false;
  const resultCacheGet = () => {
    if (!cacheable) return null;
    const rc = resultCache.get(stateDir);
    if (!rc || rc.ver !== ver) return null;
    const hit = rc.entries.get(rkey);
    return hit ? hit.map((x) => x) : null;
  };
  const resultCachePut = (list) => {
    if (!cacheable || !Array.isArray(list) || !list.length) return;
    let rc = resultCache.get(stateDir);
    if (!rc || rc.ver !== ver) { rc = { ver, entries: new Map() }; resultCache.set(stateDir, rc); }
    if (rc.entries.size >= 32) rc.entries.delete(rc.entries.keys().next().value);
    rc.entries.set(rkey, list.map((x) => x));
  };
  const finish = (list) => {
    // meta 出参（2026-12-16 夜）：调用方（注入侧）拿它把"热/冷"落到 inject-stats，
    // 否则 p50 永远是两拨账混着算。只在有 meta 时写，纯函数行为不变。
    if (meta && typeof meta === 'object') { Object.assign(meta, mode); if (Object.keys(semSeg).length) meta.semSeg = { ...semSeg }; }
    // 面板埋点（2026-12-11 晚）：注入侧每次召回记一行，语义是否真跑了、降没降级、
    // 库里有几成条目带向量——这三个数是"语义通道有没有在干活"的唯一证据。
    // vec / items 分开记：覆盖率必须在面板里现算，别把"条数"当"比例"。
    // ms 记的是整条链路的耗时（含 embed 网络调用），这才是真正加在唤醒上的延迟（2026-12-12）。
    // trace=false（2026-12-12，ADR-0023）：基准/脚本调召回时不许写线上账本。
    // 踩过一次：跑 `memory-abs-bench --sem` 的 44 次召回全进了 recall.jsonl，
    // 把注入 p95 拉到 497ms，面板立刻多了条假告警——账本是线上行为的证据，不是跑分的草稿纸。
    if (trace) {
      // ids（2026-12-14，ADR-0068）：把这次真正注进去的条目 id 一并记下，供注入面口径对账；只记 id 不记正文。
      const rIds = Array.isArray(list) ? list.map((x) => (x && x.id) || '').filter(Boolean).slice(0, 8) : [];
      // qh（2026-12-17）：记查询向量的缓存键（sha1(model|dim|规范化查询) 前 16 位），**不是原文**。
      // 为什么必须记：事后想复算"这轮零命中到底离库多远"，只能从 chat-days 猜当时那句话，
      // 猜错文本就算出另一组余弦——12-17 两次诊断（bigram / 向量）都栽在这，结论互相打架。
      // 有了 qh，直接用 vectors-query.json 同 key 取回当时那个向量，复算才是复算。
      const qh = hashText(`${sem.model}|${sem.dim}|${normQuery(queryText)}`);
      try { recordRecall(stateDir, { via: 'inject', n: list.length, qlen: String(queryText || '').length, ms: Date.now() - t0, ...mode, ids: rIds, qh }); } catch { /* 观测不影响注入 */ }
    }
    return list;
  };
  // 顺序有讲究：结果缓存命中时**不跑字面召回**——否则"热"这一档永远带着一遍全库打分，
  // 量出来是假的 8ms 而不是缓存该有的 2ms。字面只在真的要算的时候算一次。
  if (sem.enabled === false || !String(queryText || '').trim()) {
    return finish(recallExperiences(stateDir, queryText, { ecfg, limit, scope }));
  }
  // 结果缓存命中：同一句话、语料版本没变 → 直接返回上次算好的（语义其实跑过，标 sem=true 才不误导面板）
  const cached = resultCacheGet();
  lap('rchit');
  if (cached) { mode.sem = true; mode.cache = 'result'; return finish(cached); }
  const literal = recallExperiences(stateDir, queryText, { ecfg, limit, scope });
  lap('literal');
  // 低内存保护（2026-12-23 夜）：本机物理内存 15.8GB，常驻集合私有合计已经超过物理量，
  // 可用长期在 0~2GB 之间——这种时候同步读 3MB 的 vectors-query.json 会卡在换页上，
  // 实测一笔召回能到 183 秒（cpu 只 0.3 秒）。此时宁可走纯字面召回：慢在这儿不是算法问题，
  // 拿几 MB 的盘读去换几十秒的等待，对一条聊天回复毫无意义。
  // 阈值可用 EXPERIENCE_LOWMEM_MB 覆盖。默认 0 = 关（2026-12-24 改）：
  // 这道闸会拿「召回质量」换「响应速度」——内存紧的时候只走字面、语义那一路整段跳过，
  // 长期开着等于悄悄降级功能。回收内存本来就该靠不跟机器抢，而不是砍自己的召回。
  // 真要临时顶一下（比如机器在换页、每轮都几十秒），显式传 EXPERIENCE_LOWMEM_MB=600 这类阈值。
  const lowMemMb = Number(process.env.EXPERIENCE_LOWMEM_MB ?? 0);
  let freeMb = 0;
  if (Number.isFinite(lowMemMb) && lowMemMb > 0) {
    freeMb = Math.round((os.freemem() || 0) / 1048576);
    if (freeMb < lowMemMb) {
      mode.degrade = true;
      mode.degradeWhy = 'lowmem';
      mode.freeMb = freeMb;
      lap('lowmem');
      log(`[语义] 可用内存只剩 ${freeMb}MB（阈值 ${lowMemMb}MB），这一轮走纯字面召回`);
      return finish(literal);
    }
  }
  try {
    const cache = readVectorCacheHot(stateDir);
    lap('vecread');
    // 向量保温：库里有条目还没算向量时，顺手补一批（不 await，不给这轮回复加延迟）。
    // 放在这里而不是放在 bridge，是为了让 bridge 只留一行接线——它是巨石，能不加就不加。
    if (warm) void syncItemVectors(stateDir, { sem, log, embed }).catch(() => {});
    mode.vec = Object.keys(cache.items).length;

    // 候选池是"库里所有条目"，不只看字面命中的那些——否则换说法永远进不来。
    const pool = [];
    try {
      const d = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8'));
      if (Array.isArray(d.items)) pool.push(...d.items);
    } catch { mode.degrade = true; return finish(literal); }
    mode.items = pool.length;
    lap('policy');

    if (!cache.model || cache.model !== sem.model || !Object.keys(cache.items).length) {
      mode.degrade = true;
      return finish(literal);
    }

    const qmeta = {};
    const qv = await embedQuery(stateDir, String(queryText), sem, log, embed, qmeta);
    lap('embed');
    if (!qv) {
      mode.degrade = true;
      if (qmeta.breaker) mode.degradeWhy = 'breaker';
      return finish(literal);
    }
    mode.sem = true;
    // 热/冷分开记：命中本地向量记 cacheHit=mem/disk，真跑远端记 embedMs。
    if (qmeta.fromCache) mode.cacheHit = qmeta.fromCache;
    else if (Number.isFinite(Number(qmeta.embedMs))) mode.embedMs = Number(qmeta.embedMs);

    const boost = new Map();
    const admit = new Set();
    let best = 0;
    let bestId = '';
    for (const it of pool) {
      const cur = cache.items[it.id];
      if (!cur || !Array.isArray(cur.v) || cur.v.length !== qv.length) continue;
      if (cur.h !== hashText(itemText(it))) continue; // 场景改过、向量还没重算 → 不信
      const c = cosine(qv, cur.v);
      if (!(c > 0)) continue;
      if (c > best) { best = c; bestId = it.id; }
      boost.set(it.id, c * sem.weight);
      if (c >= sem.admitGate) admit.add(it.id);
    }
    // 候选层证据（2026-12-17）：不管这轮结果如何，把"最近的那一条"记下来。
    // 判零命中成因靠它：nearCos 贴着 0.45~0.50 是门槛问题，nearCos 只有 0.2~0.3 才是库缺口。
    // 只在真跑了语义时写（降级路径没有可信余弦，写了等于撒谎）。
    mode.qm = `${sem.model}:${sem.dim}`;
    mode.nearId = bestId;
    mode.nearCos = Number(best.toFixed(3));
    if (!boost.size) { mode.degrade = true; return finish(literal); }
    lap('cos');
    const hit = recallExperiences(stateDir, queryText, { ecfg, limit, scope, rankBoost: boost, admitExtra: admit });
    lap('rank');
    // 语义去冗余：同族最多 keep 条，第一条（分最高）永远留下。只在本轮语义真跑起来时做——
    // 降级路径没有可信的向量，硬去重等于拿假信号删候选。
    const deduped = sem.dedupe === false
      ? hit
      : dedupeByVector(hit, cache.items, { sim: Number(sem.dedupeSim ?? 0.7), keep: Number(sem.dedupeKeep ?? 2) });
    lap('dedupe');
    // 记账只记"真的删了"：面板分母 = 保留了 n 条 + 删了 dd 条。没删过的行不写字段，
    // 老账本行因此不会被算进分母（不然去冗余的收益率会被人为压低）。
    const dropped = Math.max(0, hit.length - deduped.length);
    if (dropped) mode.dd = dropped;
    if (deduped.length) { resultCachePut(deduped); return finish(deduped); }
    // 零命中兜底（2026-12-12，ADR-0023）：字面与语义都没进来时，把"最接近的那一条"
    // 单独放行。门槛 fallbackGate 低于 admitGate，因为这里只给 1 条、且是"完全没有"时的
    // 最后一块垫子——宁可给她一条弱相关的,也不要整段空白让她凭上下文硬答。
    // 关法：config.experience.fallbackEnabled = false（或 fallbackGate 调到 0.9 等于没用）。
    if (ecfg?.fallbackEnabled !== false && bestId && best >= Number(ecfg?.fallbackGate ?? 0.45)) {
      const fb = recallExperiences(stateDir, queryText, { ecfg, limit: 1, scope, admitExtra: new Set([bestId]) });
      lap('fallback');
      if (fb.length) {
        mode.fallback = true;
        mode.fbCos = Number(best.toFixed(3));
        resultCachePut(fb);
        return finish(fb);
      }
    }
    return finish(hit);
  } catch (e) {
    log(`[语义召回] 降级为字面召回：${e?.message ?? e}`);
    mode.degrade = true;
    // 区分"超时"与"真错"（2026-12-12，ADR-0025）：压了查询超时之后，
    // 降级率一定会涨一点，必须能看出涨的是主动放弃还是接口坏了，否则没法调门槛。
    mode.degradeWhy = /abort|timeout|timed out/i.test(String(e?.name || '') + String(e?.message || '')) ? 'timeout' : 'error';
    return finish(literal);
  }
}
// 见 ADR-0059：注入侧召回延迟 600ms + embed 熔断（queryTimeoutMs/embedOpenUntil 就是那套口径）
