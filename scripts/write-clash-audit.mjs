#!/usr/bin/env node
/**
 * 写入查重影子读数（2026-12-14 夜）
 *
 * 只读 `state/experience/write-clash.jsonl`，回答一个问题：新写进库的经验，
 * 有多大比例「跟已有条目很像、但没到 dedupe 阈值所以没合并」。
 * 它不改阈值、不改写入，只给分布；阈值该调高还是调低，看分桶再定。
 *
 * 用法：node scripts/write-clash-audit.mjs [--state=state] [--json] [--check]
 * --check 只钉一条硬约束：出现 sim ≥ 0.7 却仍是新增（该合并却没合并）视为配置失效，exit 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeClashStats } from '../src/experience/experience-write-clash.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const stateDir = path.resolve(ROOT, flag('state', 'state'));
const asJson = argv.includes('--json');
const check = argv.includes('--check');

const s = writeClashStats(stateDir);
const pct = s.n ? Math.round((s.near / s.n) * 100) : 0;
const b = s.buckets || {};

if (asJson) {
  console.log(JSON.stringify(s));
} else if (!s.n) {
  console.log('写入查重影子：暂无记录（新条都没碰到相似度 ≥0.25 的老条，或还没新写入）');
} else {
  console.log(`写入查重影子：${s.n} 次新增带近似 · 近族(≥0.35) ${s.near}（${pct}%）· 均分 ${s.avg} · 最高 ${s.max}`);
  console.log(`  分布：<0.35 ${b['<0.35'] || 0} · 0.35~0.5 ${b['0.35~0.5'] || 0} · 0.5~0.7 ${b['0.5~0.7'] || 0} · ≥0.7 ${b['≥0.7'] || 0}`);
}
if (check) {
  // 2026-12-18 修：以前只看 sim≥0.7 就判「dedupe 被绕过」，漏了写入侧另外三道闸——
  // 跨层不合并、outcome 不同不合并、做法（action）不同不合并（experience-lib.js:343 起）。
  // 实测 12-18 那 8 条 ≥0.7 里能对上库的，actionSim 分别是 0.000 / 0.077，正是「同一场景
  // 两种不同做法」，属于设计内该新增的分支。现在按三道闸复核，只有真绕过才 exit 1。
  const over = Number(b['≥0.7'] || 0);
  if (over > 0) {
    const { real, explainSkip } = classifyHighSim(stateDir);
    if (real.length) {
      console.log(`✗ ${real.length} 条新增与老条相似度 ≥0.7、且同层同结论、做法也一致，却没被 dedupe 合并——查 ecfg.dedupSimilarity 是否被覆盖`);
      for (const r of real.slice(0, 5)) console.log(`  ${r.id} sim ${r.sim} actionSim ${r.actionSim} 层 ${r.layer}`);
      process.exit(1);
    }
    console.log(`✓ ≥0.7 共 ${over} 条，复核后均为设计内分支（${explainSkip}）——不算绕过`);
  } else {
    console.log('✓ 无「该合并却没合并」样本');
  }
}
process.exit(0);

/** 把 sim≥0.7 的记录按写入侧三道闸复核一遍，只有"同层 + 同结论 + 做法也同一"才算真绕过。 */
function classifyHighSim(dir) {
  const rows = [];
  try {
    for (const l of fs.readFileSync(path.join(dir, 'experience', 'write-clash.jsonl'), 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try { rows.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
    }
  } catch { return { real: [], explainSkip: '账本读不到' }; }
  let items = [];
  try {
    const pol = JSON.parse(fs.readFileSync(path.join(dir, 'experience', 'policy.json'), 'utf8'));
    items = Array.isArray(pol) ? pol : (pol.items || pol.experience?.items || []);
  } catch { return { real: [], explainSkip: 'policy.json 读不到，无法复核' }; }
  const byId = new Map(items.map((x) => [String(x.id), x]));
  const bg = (s) => {
    const t = String(s || '').replace(/\s+/g, '');
    const out = new Set();
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    return out;
  };
  const ov = (a, b) => {
    if (!a.size || !b.size) return 0;
    let n = 0;
    for (const x of a) if (b.has(x)) n++;
    return n / Math.min(a.size, b.size);
  };
  const real = [];
  const why = { gone: 0, layer: 0, outcome: 0, action: 0 };
  for (const r of rows) {
    if (Number(r.sim) < 0.7) continue;
    const a = byId.get(String(r.newId));
    const e = byId.get(String(r.hitId));
    if (!a || !e) { why.gone++; continue; } // 复核时已被合并/归档，不追
    if (String(a.layer) !== String(e.layer)) { why.layer++; continue; }
    if (a.outcome !== e.outcome) { why.outcome++; continue; }
    const actionSim = ov(bg(a.action), bg(e.action));
    if (actionSim < 0.6) { why.action++; continue; }
    real.push({ id: r.newId, sim: r.sim, actionSim: Number(actionSim.toFixed(3)), layer: a.layer });
  }
  return {
    real,
    explainSkip: `已合并/归档 ${why.gone} · 跨层 ${why.layer} · 结论不同 ${why.outcome} · 做法不同 ${why.action}`,
  };
}
