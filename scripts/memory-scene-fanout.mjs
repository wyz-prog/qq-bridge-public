// 同场景话术扇出诊断（2026-12-14，ADR-0066）：矛盾率两把尺子都是 0，但 44 对同题里 43 对"同极性"，
// 说明真正的问题不是互相打架，而是同一个场景囤了多条不同做法（"他熬夜还嘴硬时"一个场景 6 条）。
// 这里把这件事量成三组数：
//   ① 场景扇出：每个场景组有几条（场景用 bigram 0.6 归并，与 memory-quality-audit 同口径）
//   ② 族内扇出：组内做法按已落盘向量余弦 0.7 归族（与注入侧 dedupeByVector 同阈值），一个组有几族
//   ③ 可压缩量：所有组"条数 - 族数"之和 = 仅靠族内压缩能省掉的条数（不含新增）
//
// 只读：读 policy.json 与 vectors.json，不写盘。--json 给面板，默认给人看。
import fs from 'node:fs';
import path from 'node:path';
import { bigrams, overlapScore } from '../src/experience/experience-core.js';

const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const root = path.resolve(import.meta.dirname, '..');
const stateDir = (() => {
  const p = args.find((a) => a.startsWith('--state='));
  return p ? path.resolve(p.slice(8)) : path.join(root, 'state');
})();
const SCENE_SIM = Number((args.find((a) => a.startsWith('--scene-sim=')) || '').slice(12) || process.env.MEMORY_FANOUT_SCENE_SIM || 0.6);
const FAM_SIM = Number((args.find((a) => a.startsWith('--fam-sim=')) || '').slice(10) || process.env.MEMORY_FANOUT_FAM_SIM || 0.7);

function loadItems() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8'));
    return Array.isArray(d.items) ? d.items : [];
  } catch { return []; }
}
function loadVectors() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'vectors.json'), 'utf8'));
    return (d && d.items) || {};
  } catch { return {}; }
}

function cosine(a, b) {
  let dot = 0; let na = 0; let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

// 并查集：用来把"同一场景""同一族"分别聚成组，避免 N² 反复比同一对
class DSU {
  constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }
  union(a, b) { const ra = this.find(a); const rb = this.find(b); if (ra !== rb) this.p[rb] = ra; }
}

const items = loadItems();
const vecs = loadVectors();
const ids = items.map((it) => String(it.id));

// ① 场景组
const sceneDsu = new DSU(items.length);
const sgrams = items.map((it) => bigrams(it.scene || ''));
for (let i = 0; i < items.length; i++) {
  if (!items[i].scene) continue;
  for (let j = i + 1; j < items.length; j++) {
    if (!items[j].scene) continue;
    if (overlapScore(sgrams[i], sgrams[j]) >= SCENE_SIM) sceneDsu.union(i, j);
  }
}
const sceneGroups = new Map();
for (let i = 0; i < items.length; i++) {
  if (!items[i].scene) continue;
  const r = sceneDsu.find(i);
  if (!sceneGroups.has(r)) sceneGroups.set(r, []);
  sceneGroups.get(r).push(i);
}

// ② 族内扇出：只在同一场景组内比做法向量（跨场景不必比，本来就不是一件事）
const groupRows = [];
let compressible = 0;
for (const members of sceneGroups.values()) {
  const famDsu = new DSU(members.length);
  for (let a = 0; a < members.length; a++) {
    for (let b = a + 1; b < members.length; b++) {
      const va = vecs[ids[members[a]]]?.v; const vb = vecs[ids[members[b]]]?.v;
      // 没有向量的条目退回 bigram 判同族（只在两边都有向量时才算余弦，避免 0 维当真 0 相似）
      if (va && vb) { if (cosine(va, vb) >= FAM_SIM) famDsu.union(a, b); }
      else if (overlapScore(bigrams(items[members[a]].action || ''), bigrams(items[members[b]].action || '')) >= FAM_SIM) famDsu.union(a, b);
    }
  }
  const fams = new Set(members.map((_, k) => famDsu.find(k)));
  const n = members.length;
  compressible += Math.max(0, n - fams.size);
  groupRows.push({ n, fams: fams.size, ageDays: Math.round(Math.min(...members.map((m) => Date.now() - (Number(items[m].lastUsedAt) || Number(items[m].validAt) || Number(items[m].createdAt) || Date.now()))) / 86400000) });
}
groupRows.sort((x, y) => y.n - x.n || x.fams - y.fams);

const sizeDist = { one: 0, two: 0, threeTo4: 0, fiveTo9: 0, tenPlus: 0 };
for (const g of groupRows) {
  if (g.n === 1) sizeDist.one++;
  else if (g.n === 2) sizeDist.two++;
  else if (g.n <= 4) sizeDist.threeTo4++;
  else if (g.n <= 9) sizeDist.fiveTo9++;
  else sizeDist.tenPlus++;
}
const withVec = items.filter((it) => vecs[it.id]?.v).length;
const out = {
  at: new Date().toISOString(),
  total: items.length,
  withVector: withVec,
  sceneSim: SCENE_SIM,
  famSim: FAM_SIM,
  scenes: groupRows.length,
  sizeDist,
  compressible,
  multiFamScenes: groupRows.filter((g) => g.fams > 1).length,
  top: groupRows.slice(0, 5).map((g) => ({ items: g.n, families: g.fams, ageDays: g.ageDays }))
};

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
} else {
  const d = out.sizeDist;
  const lines = [
    `同场景扇出 · ${stateDir} · 共 ${out.total} 条（有向量 ${out.withVector}）· 场景阈值 ${SCENE_SIM} · 族阈值 ${FAM_SIM}`,
    `  场景组 ${out.scenes}：1 条 ${d.one} · 2 条 ${d.two} · 3~4 条 ${d.threeTo4} · 5~9 条 ${d.fiveTo9} · ≥10 条 ${d.tenPlus}`,
    `  多族场景 ${out.multiFamScenes} 个 · 仅族内压缩可省 ${out.compressible} 条`,
    `  最大的 5 组（条数/族数/最老天数）：${out.top.map((g) => `${g.items}/${g.families}/${g.ageDays}d`).join(' · ')}`,
    '  只读诊断，不写盘。'
  ];
  process.stdout.write(lines.join('\n') + '\n');
}
