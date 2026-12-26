#!/usr/bin/env node
// 分层校准 dry-run（2026-12-14 夜）
//
// 为什么：分层审计（scripts/layer-audit.mjs）在真库判红两条——strategy(23) 的
// conf 中位 0.5 / weight 中位 0.25 反而低于 candidate(7) 的 conf 1.0；且高频召回
// 20 条里 14 条 weight<0.5、"被用得多、权重不涨"。这轮先只做**校准**（不改回流逻辑）：
// 只抬不降，把 strategy 层补到"至少比草稿可信"的下限（weight≥0.5 / conf≥0.6）。
//
// 本脚本默认 **dry-run**：把真库复制到 tmp/layer-calibrate 改副本，再用一批查询
// 对比"改前/改后"的 top5 排序，回答"会改几条、排序动多少"，真库一个字节不写。
//
// 为什么 --apply 没实现：桥接进程内存里有一份旧库，它 persist 时会整条覆盖我们的改动
// （conf/weight 会被写回 0.5）——真写必须停桥接或走桥接侧写入，留给拍板后单独做。
//
// 用法：node scripts/layer-calibrate.mjs [--state=state] [--q=20] [--json]
//       [--weight-min=0.5] [--conf-min=0.6]
import fs from 'node:fs';
import path from 'node:path';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { storePath, normalizeLayer } from '../src/experience/experience-store.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const stateDir = path.resolve(ROOT, flag('state', 'state'));
const Q = Math.max(6, Number(flag('q', 20)) || 20);
const W_MIN = Number(flag('weight-min', 0.5));
const C_MIN = Number(flag('conf-min', 0.6));
const asJson = argv.includes('--json');

const realFile = storePath(stateDir);
const raw = JSON.parse(fs.readFileSync(realFile, 'utf8'));
const items = Array.isArray(raw) ? raw : (raw.items || []);

// 只动 strategy 层，且只抬不降
const targets = items.filter((it) => normalizeLayer(it) === 'strategy'
  && ((Number(it.weight) || 0) < W_MIN || (Number(it.conf) || 0) < C_MIN));
const wRaise = targets.filter((it) => (Number(it.weight) || 0) < W_MIN).length;
const cRaise = targets.filter((it) => (Number(it.conf) || 0) < C_MIN).length;

// 临时库：真库副本 + 校准
const tmpRoot = path.join(ROOT, 'tmp', 'layer-calibrate');
const tmpFile = path.join(tmpRoot, 'experience', 'policy.json');
fs.mkdirSync(path.dirname(tmpFile), { recursive: true });
const tmap = new Map(targets.map((it) => [it.id, it]));
const patched = items.map((it) => {
  const t = tmap.get(it.id);
  if (!t) return it;
  return {
    ...it,
    weight: Math.max(Number(it.weight) || 0, W_MIN),
    conf: Math.max(Number(it.conf) || 0, C_MIN),
  };
});
fs.writeFileSync(tmpFile, JSON.stringify(Array.isArray(raw) ? patched : { ...raw, items: patched }), 'utf8');

// 查询样本：两层的 scene 各取一半，避免"只用 strategy 的句子问，等于自己问自己"
const byLayer = { strategy: [], observe: [] };
for (const it of items) {
  const ly = normalizeLayer(it);
  if (ly === 'observe' || ly === 'candidate') byLayer.observe.push(it);
  else byLayer.strategy.push(it);
}
const qs = [];
for (const src of [byLayer.strategy, byLayer.observe]) {
  for (const it of src) {
    const s = String(it.scene || '').trim();
    if (s.length >= 4 && !qs.includes(s)) qs.push(s);
    if (qs.length >= Q) break;
  }
  if (qs.length >= Q) break;
}

const top = (dir, q) => {
  try {
    const r = recallExperiences(dir, q, { ecfg: EXPERIENCE_DEFAULTS, limit: 5 });
    return r.map((x) => x.id);
  } catch { return []; }
};

let top1Changed = 0; let top5Changed = 0; let overlapSum = 0; let stratIn5Before = 0; let stratIn5After = 0;
const rows = [];
const stratIds = new Set(byLayer.strategy.map((i) => i.id));
const tmpDir = tmpRoot;
for (const q of qs) {
  const b = top(stateDir, q);
  const a = top(tmpDir, q);
  if (!b.length || !a.length) continue;
  const o = b.filter((x) => a.includes(x)).length;
  overlapSum += o;
  if (b[0] !== a[0]) top1Changed += 1;
  if (b.slice(0, 5).join(',') !== a.slice(0, 5).join(',')) top5Changed += 1;
  stratIn5Before += b.filter((x) => stratIds.has(x)).length;
  stratIn5After += a.filter((x) => stratIds.has(x)).length;
  rows.push({ q: q.slice(0, 24), before: b, after: a, overlap: o });
}

const out = {
  total: items.length,
  targets: targets.length,
  weightRaised: wRaise,
  confRaised: cRaise,
  bounds: { weightMin: W_MIN, confMin: C_MIN },
  queries: rows.length,
  top1Changed,
  top5Changed,
  avgOverlap: rows.length ? Math.round((overlapSum / rows.length) * 100) / 100 : 0,
  strategyInTop5Before: stratIn5Before,
  strategyInTop5After: stratIn5After,
  applied: false,
  note: 'dry-run：真库未写；真写需停桥接（内存副本会覆盖 conf/weight）',
  sample: rows.slice(0, 3),
};

if (asJson) console.log(JSON.stringify(out));
else {
  console.log(`分层校准 dry-run：库 ${out.total} 条 · 目标 ${out.targets} 条（strategy 层，只抬不降）`);
  console.log(`  会抬 weight→${W_MIN} 的 ${out.weightRaised} 条 · 会抬 conf→${C_MIN} 的 ${out.confRaised} 条`);
  console.log(`  排序对照 ${out.queries} 问：top1 变了 ${out.top1Changed} 个 · top5 变了 ${out.top5Changed} 个 · top5 平均重合 ${out.avgOverlap}/5`);
  console.log(`  strategy 进 top5 的次数：${out.strategyInTop5Before} → ${out.strategyInTop5After}`);
  for (const r of out.sample) console.log(`  例：${r.q}…\n    前 ${r.before.join(' ')}\n    后 ${r.after.join(' ')}`);
  console.log('  真库一个字节没动；真写要停桥接，等你拍板。');
}
try { fs.writeFileSync(path.join(ROOT, 'tmp', 'layer-calibrate.last.json'), JSON.stringify({ ...out, at: Date.now() }), 'utf8'); } catch { /* 落盘失败不影响读数 */ }
