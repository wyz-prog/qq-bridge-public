// 经验库整合候选盘点（2026-12-14，ADR-0066 之后的社区「睡眠期整合」轻量版第一步）
//
// 为什么先只做盘点：ADR-0066 量出「库不成族」（225 条 → 217 个场景组、211 个只有 1 条），
// 社区低成本那条方案是把同族多条蒸馏成一条 semantic 条目、保留原条（Microsoft 6 小时批处理、
// mnemos SleepDaemon 同一思路）。但这条实验能不能跑，取决于「有多少组满足条件」——
// 组太少就接定时任务攒数，不要硬跑一次为 1 条数据做蒸馏。
//
// 候选条件（三条全部满足）：
//   ① 同一场景组（bigram ≥ 0.6，与 quality-audit / scene-fanout 同口径）
//   ② 组内 ≥2 条且全部落同一族（scene｜action 向量余弦 ≥ 0.7）——即"同一件事被记了多遍"
//   ③ 最老与最新的 touchedAt 跨度 ≥ 7 天——防止同日批量写入的重复被当成跨期重复
//
// 注意：经验库的 staged 裁决 CLI 已另有一个 memory-consolidate.mjs（小吉记忆修正层），本脚本只读盘点，不碰那个。
// 默认 dry-run 只报数；--apply 也只列清单（蒸馏调模型与写盘留在拿到用户点头之后）。
import fs from 'node:fs';
import path from 'node:path';
import { bigrams, overlapScore } from '../src/experience/experience-core.js';

const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const APPLY = args.includes('--apply');
const root = path.resolve(import.meta.dirname, '..');
const stateDir = (() => {
  const p = args.find((a) => a.startsWith('--state='));
  return p ? path.resolve(p.slice(8)) : path.join(root, 'state');
})();
const SCENE_SIM = Number((args.find((a) => a.startsWith('--scene-sim=')) || '').slice(12) || 0.6);
const FAM_SIM = Number((args.find((a) => a.startsWith('--fam-sim=')) || '').slice(10) || 0.7);
const MIN_GAP_DAYS = Number((args.find((a) => a.startsWith('--gap=')) || '').slice(6) || 7);

const items = (() => {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8'));
    return Array.isArray(d.items) ? d.items : [];
  } catch { return []; }
})();
const vecs = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'vectors.json'), 'utf8')).items || {};
  } catch { return {}; }
})();

const day = 86400000;
const touchOf = (it) => Number(it.lastUsedAt) || Number(it.validAt) || Number(it.createdAt) || 0;
function cosine(a, b) {
  let dot = 0; let na = 0; let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}
class DSU {
  constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }
  union(a, b) { const ra = this.find(a); const rb = this.find(b); if (ra !== rb) this.p[rb] = ra; }
}

const ids = items.map((it) => String(it.id));
// ① 场景组
const dsu = new DSU(items.length);
const sgrams = items.map((it) => bigrams(it.scene || ''));
for (let i = 0; i < items.length; i++) {
  if (!items[i].scene) continue;
  for (let j = i + 1; j < items.length; j++) {
    if (!items[j].scene) continue;
    if (overlapScore(sgrams[i], sgrams[j]) >= SCENE_SIM) dsu.union(i, j);
  }
}
const groups = new Map();
for (let i = 0; i < items.length; i++) {
  if (!items[i].scene) continue;
  const r = dsu.find(i);
  if (!groups.has(r)) groups.set(r, []);
  groups.get(r).push(i);
}

// ②③ 同族 + 跨期
const cand = [];
const rejected = { single: 0, multiFam: 0, shortGap: 0 };
for (const members of groups.values()) {
  if (members.length < 2) { rejected.single++; continue; }
  const famDsu = new DSU(members.length);
  for (let a = 0; a < members.length; a++) {
    for (let b = a + 1; b < members.length; b++) {
      const va = vecs[ids[members[a]]]?.v; const vb = vecs[ids[members[b]]]?.v;
      if (va && vb) { if (cosine(va, vb) >= FAM_SIM) famDsu.union(a, b); }
      else if (overlapScore(bigrams(items[members[a]].action || ''), bigrams(items[members[b]].action || '')) >= FAM_SIM) famDsu.union(a, b);
    }
  }
  if (new Set(members.map((_, k) => famDsu.find(k))).size > 1) { rejected.multiFam++; continue; }
  const touches = members.map((m) => touchOf(items[m])).filter(Boolean);
  const gap = touches.length ? (Math.max(...touches) - Math.min(...touches)) / day : 0;
  if (!touches.length || gap < MIN_GAP_DAYS) { rejected.shortGap++; continue; }
  cand.push({ n: members.length, gapDays: Math.round(gap), ids: members.map((m) => ids[m]) });
}

const out = {
  at: new Date().toISOString(),
  total: items.length,
  sceneSim: SCENE_SIM, famSim: FAM_SIM, minGapDays: MIN_GAP_DAYS,
  groups: groups.size,
  candidates: cand.length,
  candidateItems: cand.reduce((s, c) => s + c.n, 0),
  saveIfMerged: cand.reduce((s, c) => s + c.n - 1, 0),
  rejected,
  top: cand.sort((a, b) => b.n - a.n || b.gapDays - a.gapDays).slice(0, 5).map((c) => ({ items: c.n, gapDays: c.gapDays }))
};

if (JSON_OUT) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
else {
  const lines = [
    `整合候选盘点 · ${stateDir} · ${out.total} 条 · 场景 ${SCENE_SIM} / 族 ${FAM_SIM} / 跨度 ≥${MIN_GAP_DAYS} 天`,
    `  场景组 ${out.groups}，满足三条件的候选 ${out.candidates} 组（涉及 ${out.candidateItems} 条）`,
    `  若合并可省 ${out.saveIfMerged} 条 · 被挡：单条 ${rejected.single} · 多族 ${rejected.multiFam} · 跨度不足 ${rejected.shortGap}`,
    `  最大候选：${out.top.map((c) => `${c.items}条/${c.gapDays}天`).join(' · ') || '无'}`,
    APPLY ? '  （--apply 目前只列清单，蒸馏调模型与写盘在下一步）' : '  只读盘点，不写盘。'
  ];
  process.stdout.write(lines.join('\n') + '\n');
}
