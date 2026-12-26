// scripts/memory-gap-vector.mjs
// 离线只读（向量判据版）：零命中的长查询到底离库有多远。
// 为什么不用 bigram（2026-12-17）：同一判据跑在"真召回到了"的长查询上，p90 只有 0.059，
// 0.10 阈值卡不住任何东西，71.7% 是假数。系统自己的门槛才是硬判据——
// admitGate 0.50 / fallbackGate 0.45，零命中就是库内最高余弦 < 0.45。
// 这里把 237 轮逐轮算 top1/top3 余弦，并按主题聚合，用来指导"该往库里写什么"。
// 查询向量优先读 vectors-query.json（key=sha1(model|dim|规范化文本)），命中就不打 API。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const stateDir = path.resolve(arg('state', '/srv/\qq-bridge\\state'));
const limit = Number(arg('limit', '400'));
const ctlN = Number(arg('control', '0'));
const exp = path.join(stateDir, 'experience');
const outFile = path.join(exp, 'gap-vector.json');

const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const qkey = (model, dim, t) => crypto.createHash('sha1')
  .update(`${model}|${dim}|${norm(t)}`, 'utf8').digest('hex').slice(0, 16);

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const qcache = JSON.parse(fs.readFileSync(path.join(exp, 'vectors-query.json'), 'utf8'));
const vcache = JSON.parse(fs.readFileSync(path.join(exp, 'vectors.json'), 'utf8'));
const policy = JSON.parse(fs.readFileSync(path.join(exp, 'policy.json'), 'utf8'));
const itemVecs = Object.entries(vcache.items).map(([id, o]) => [id, o && o.v]).filter(([, v]) => Array.isArray(v) && v.length === vcache.dim);
// 每条目的出生时间：拿今天的库回算"当时的零命中"，必须先把事后新增的条目剔掉，
// 否则"12-17 补写了一条"会被错算成"当时召回到了却没给"——这正是自评虚高的老坑。
const createdMap = new Map((policy.items || []).map((it) => [String(it.id), Number(it.createdAt) || 0]));

const rows = fs.readFileSync(path.join(exp, 'recall.jsonl'), 'utf8').trim().split('\n')
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const chatDir = path.join(stateDir, 'chat-days');
const dayCache = new Map();
function dayRows(ms) {
  const d = new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
  if (!dayCache.has(d)) {
    const p = path.join(chatDir, `${d}.jsonl`);
    const list = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n')
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    dayCache.set(d, list);
  }
  return dayCache.get(d);
}
const SELF = /小吉|吉吉|assistant|self/i;
function findMsg(at) {
  const list = dayRows(at);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!(m.t <= at && m.t >= at - 180e3)) continue;
    if (SELF.test(String(m.who || ''))) continue;
    if (!String(m.text || '').trim()) continue;
    return m;
  }
  return null;
}

const STOP = new Set(['什么', '怎么', '这个', '那个', '我们', '你们', '他们', '就是', '不是', '可以', '一个', '没有', '知道', '现在', '还是', '因为', '所以', '但是', '一下', '时候']);
function grams(s) {
  const t = String(s || '').replace(/[^\u4e00-\u9fa5]+/g, ' ').trim();
  const out = new Set();
  for (const seg of t.split(/\s+/)) {
    for (let i = 0; i + 1 < seg.length; i += 1) {
      const g = seg.slice(i, i + 2);
      if (!STOP.has(g)) out.add(g);
    }
  }
  return out;
}

const vecMap = new Map(); // at → 现算的查询向量（--embed 时用，只存内存）
function measure(at) {
  const q = findMsg(at);
  if (!q) return { state: 'noMsg' };
  const h = qkey(qcache.model, qcache.dim, q.text);
  let vec = qcache.model === vcache.model && qcache.dim === vcache.dim ? qcache.items[h] : null;
  if (!Array.isArray(vec) || vec.length !== vcache.dim) vec = vecMap.get(at) || null;
  if (!Array.isArray(vec) || vec.length !== vcache.dim) return { state: 'noVec', msg: q };
  let best = -1; let bestId = ''; let bestNow = -1; const top = [];
  for (const [id, v] of itemVecs) {
    const s = cosine(vec, v);
    if (s > bestNow) bestNow = s;
    const created = createdMap.get(id);
    if (created && created > at) continue; // 当时这条还不存在，不算召回侧漏
    top.push([id, s]);
    if (s > best) { best = s; bestId = id; }
  }
  top.sort((a, b) => b[1] - a[1]);
  const fix = (x) => (x < 0 ? 0 : Number(x.toFixed(3)));
  return { state: 'ok', msg: q, best: fix(best), bestNow: fix(bestNow), bestId, top3: top.slice(0, 3).map(([id, s]) => ({ id, cos: Number(s.toFixed(3)) })) };
}

const misses = rows.filter((r) => Number(r.n) === 0 && (Number(r.qlen) || 0) >= 80).slice(-limit);
const ctlHits = ctlN > 0 ? rows.filter((r) => Number(r.n) > 0 && (Number(r.qlen) || 0) >= 80).slice(-ctlN) : [];

// 补算缺失的查询向量（--embed）：只放内存，不写 vectors-query.json——
// 那个文件桥在跑时会写盘，脚本再写一遍就是两个写者抢同一份缓存（ADR-0057 的写盘节流是给单写者的）。
let embedded = 0;
let embedFail = 0;
if (argv.includes('--embed')) {
  const need = [];
  for (const r of [...misses, ...ctlHits]) {
    const m = measure(r.at);
    if (m.state === 'noVec') need.push({ at: r.at, text: m.msg.text });
  }
  const { bailianEmbed } = await import('../src/bailian-api.js');
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    try {
      const res = await bailianEmbed({ model: vcache.model, input: batch.map((b) => b.text), dimensions: vcache.dim, timeoutMs: 20000, log: () => {} });
      if (res && res.vectors) batch.forEach((b, k) => { if (res.vectors[k]) { vecMap.set(b.at, res.vectors[k]); embedded += 1; } });
    } catch { embedFail += 1; }
    process.stderr.write(`  embed ${Math.min(i + 10, need.length)}/${need.length}\n`);
  }
}
const buckets = { far: 0, near: 0, recallMiss: 0, lateAdded: 0, noMsg: 0, noVec: 0 };
const grp = { sem: { n: 0, hit: 0 }, deg: { n: 0, hit: 0 }, other: { n: 0, hit: 0 } };
const themes = new Map();
const gapTop = [];

for (const r of misses) {
  const m = measure(r.at);
  if (m.state === 'noMsg') { buckets.noMsg += 1; continue; }
  if (m.state === 'noVec') { buckets.noVec += 1; continue; }
  if (m.best < 0.30) buckets.far += 1;
  else if (m.best < 0.45) buckets.near += 1;
  else buckets.recallMiss += 1;
  // 降级轮根本没跑语义，不能用"现算余弦"判它漏；两类必须分开看，
  // 否则会把"语义通道降级"混成"库里有条却没给"。
  const g = r.degrade === true ? grp.deg : (r.sem === true ? grp.sem : grp.other);
  g.n += 1;
  if (m.best >= 0.45) g.hit += 1;
  // 当时没有近条、今天有：这是"事后补写"，不是漏召回，单独一格别混进结论
  if (m.best < 0.45 && m.bestNow >= 0.45) buckets.lateAdded += 1;
  if (m.best < 0.45) {
    for (const g of grams(m.msg.text)) themes.set(g, (themes.get(g) || 0) + 1);
    if (gapTop.length < 40) gapTop.push({ at: r.at, best: m.best, top3: m.top3 });
  }
}

// 对照：真召回到了的长查询，同样的 top1 余弦分布
let control = null;
if (ctlN > 0) {
  const dist = [];
  for (const r of ctlHits) {
    const m = measure(r.at);
    if (m.state === 'ok') dist.push(m.best);
  }
  dist.sort((a, b) => a - b);
  const at = (p) => (dist.length ? Number(dist[Math.floor(dist.length * p)].toFixed(3)) : 0);
  control = { n: dist.length, p10: at(0.1), p50: at(0.5), p90: at(0.9) };
}

const topThemes = [...themes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([g, n]) => ({ gram: g, n }));
const report = {
  generatedAt: new Date().toISOString(),
  sampled: misses.length,
  vectorCacheHit: buckets.far + buckets.near + buckets.recallMiss,
  buckets,
  gates: { admit: 0.50, fallback: 0.45 },
  control,
  topThemes,
  gapTop,
  note: 'far=<0.30 真远(库无此类); near=0.30~0.45 贴兜底线; recallMiss=>=0.45 库内有近条却没召回到(召回侧问题); noVec=查询向量未在缓存里(本脚本不现算 embed)',
};
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

const pc = (n) => (misses.length ? Math.round((n / misses.length) * 1000) / 10 : 0);
console.log(`向量判据 · 零命中长查询 ${misses.length} 轮（库 ${itemVecs.length} 条向量 · 查询向量缓存命中 ${report.vectorCacheHit} · 现算 ${embedded}${embedFail ? `（${embedFail} 批失败）` : ''}）`);
console.log(`  真远(<0.30) ${buckets.far}（${pc(buckets.far)}%）· 贴线(0.30~0.45) ${buckets.near}（${pc(buckets.near)}%）· 召回侧漏(>=0.45) ${buckets.recallMiss}（${pc(buckets.recallMiss)}%）· 其中事后补写 ${buckets.lateAdded} · 无配文 ${buckets.noMsg} · 无向量 ${buckets.noVec}`);
console.log(`  分组：语义真跑 ${grp.sem.n} 轮里 top1>=0.45 有 ${grp.sem.hit} 轮；降级轮 ${grp.deg.n} 轮里 ${grp.deg.hit} 轮（降级没跑语义，这格只能说明"换条路能不能兜住"，不能当漏召回）`);
if (control) console.log(`  对照(真召回到了 ${control.n} 轮) top1 余弦 p10 ${control.p10} / p50 ${control.p50} / p90 ${control.p90}`);
console.log(`  缺口主题 top：${topThemes.slice(0, 8).map((t) => `${t.gram}×${t.n}`).join(' ')}`);
