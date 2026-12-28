// scripts/memory-gap-report.mjs
// 离线只读：把"该召回却没召回"的长查询，配上对话档原文，按与库的 bigram 重合度分档。
// 为什么这么做（2026-12-17）：recall.jsonl 里 n=0 的 614 轮中，qlen<80 的短句占 61%，
// 长查询零命中只有 237 轮（17.5%）。短句本来不该触发召回，真正的库缺口只藏在那 237 轮里。
// recall.jsonl 不存查询原文（隐私设计），所以只能拿 at 回对话档反查当时那条消息。
// 输出只给分档计数、主题 2-gram、库里最近条目的分数；不输出任何原文句子。
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const stateDir = path.resolve(arg('state', '/srv/\qq-bridge\\state'));
const limit = Number(arg('limit', '300'));
const outFile = path.join(stateDir, 'experience', 'gap-report.json');

const STOP = new Set(['什么', '怎么', '这个', '那个', '我们', '你们', '他们', '就是', '不是', '可以', '一个', '没有', '知道', '现在', '还是', '因为', '所以', '但是']);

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

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  return inter / (a.size + b.size - inter);
}

// ---------- 库 ----------
const policyPath = path.join(stateDir, 'experience', 'policy.json');
const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
const items = (policy.items || []).map((it) => ({
  id: String(it.id || '').slice(0, 6),
  g: grams(`${it.scene || ''} ${it.action || ''} ${it.outcome || ''} ${(it.tags || []).join(' ')}`),
  layer: it.layer || '',
}));

// ---------- 零命中的长查询 ----------
const recallPath = path.join(stateDir, 'experience', 'recall.jsonl');
const rows = fs.readFileSync(recallPath, 'utf8').trim().split('\n')
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const misses = rows.filter((r) => Number(r.n) === 0 && (Number(r.qlen) || 0) >= 80).slice(-limit);

// ---------- 对话档 ----------
const chatDir = path.join(stateDir, 'chat-days');
const dayCache = new Map();
const dayOf = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
function dayRows(ms) {
  const d = dayOf(ms);
  if (!dayCache.has(d)) {
    const p = path.join(chatDir, `${d}.jsonl`);
    let list = [];
    if (fs.existsSync(p)) {
      list = fs.readFileSync(p, 'utf8').trim().split('\n')
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    }
    dayCache.set(d, list);
  }
  return dayCache.get(d);
}

const SELF = /小吉|吉吉|assistant|self/i;
const buckets = { realGap: 0, weakGap: 0, recallMiss: 0, noMsg: 0 };
const themes = new Map();
const worst = [];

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

for (const r of misses) {
  const q = findMsg(r.at);
  if (!q) { buckets.noMsg += 1; continue; }
  const qg = grams(q.text);
  let best = 0;
  let bestId = '';
  for (const it of items) {
    const s = jaccard(qg, it.g);
    if (s > best) { best = s; bestId = it.id; }
  }
  if (best < 0.10) {
    buckets.realGap += 1;
    // 只在真缺口里统计主题：这时候库确实没有对题的条目
    for (const g of qg) themes.set(g, (themes.get(g) || 0) + 1);
  } else if (best < 0.25) buckets.weakGap += 1;
  else {
    buckets.recallMiss += 1;
    if (worst.length < 10) worst.push({ at: r.at, near: bestId, j: Number(best.toFixed(3)) });
  }
}

const topThemes = [...themes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
  .map(([g, n]) => ({ gram: g, n }));

// 对照（防止判据自评虚高）：同样的 bigram 判据跑在"真召回到了"的长查询上。
// 如果命中轮的最大重合度也普遍低于 0.10，说明阈值卡不住东西，真缺口数就不能当结论。
let control = null;
const ctlN = Number(arg('control', '0'));
if (ctlN > 0) {
  const hits = rows.filter((r) => Number(r.n) > 0 && (Number(r.qlen) || 0) >= 80).slice(-ctlN);
  const dist = [];
  for (const r of hits) {
    const q = findMsg(r.at);
    if (!q) continue;
    const qg = grams(q.text);
    let best = 0;
    for (const it of items) {
      const s = jaccard(qg, it.g);
      if (s > best) best = s;
    }
    dist.push(best);
  }
  dist.sort((a, b) => a - b);
  const at = (p) => (dist.length ? Number(dist[Math.floor(dist.length * p)].toFixed(3)) : 0);
  control = { n: dist.length, p10: at(0.1), p50: at(0.5), p90: at(0.9) };
}

const report = {
  generatedAt: new Date().toISOString(),
  windowRows: rows.length,
  missLongSampled: misses.length,
  buckets,
  topThemes,
  worstNear: worst,
  control,
  note: 'realGap=库确实没有对题条目; weakGap=弱相关; recallMiss=库里有近条目却没被召回(召回侧问题); noMsg=对话档里没配到原话',
};
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

const pctOf = (n) => (misses.length ? Math.round((n / misses.length) * 1000) / 10 : 0);
console.log(`库缺口诊断 · 零命中长查询样本 ${misses.length} 轮（库 ${items.length} 条）`);
console.log(`  真缺口 ${buckets.realGap}（${pctOf(buckets.realGap)}%）· 弱相关 ${buckets.weakGap}（${pctOf(buckets.weakGap)}%）· 召回侧漏 ${buckets.recallMiss}（${pctOf(buckets.recallMiss)}%）· 无配文 ${buckets.noMsg}`);
console.log(`  真缺口主题 top：${topThemes.slice(0, 8).map((t) => `${t.gram}×${t.n}`).join(' ')}`);
if (worst.length) console.log(`  召回侧漏最近条目：${worst.slice(0, 5).map((w) => `${w.near}@${w.j}`).join(' ')}`);
console.log(`  已写 ${path.relative(path.resolve('/srv/\qq-bridge'), outFile)}`);
