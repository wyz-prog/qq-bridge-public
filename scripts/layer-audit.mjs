#!/usr/bin/env node
// 分层审计 CLI（2026-12-14 夜）：只读、零写入、零网络。
//   node scripts/layer-audit.mjs                 人读三/五行
//   node scripts/layer-audit.mjs --json          机器读
//   node scripts/layer-audit.mjs --check         判据有 bad 才 exit 1（观察项不算坏）
import path from 'node:path';
import { layerAudit } from '../src/experience/experience-layer-audit.js';

function arg(name, dflt) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
}
const stateDir = path.resolve(arg('state', process.env.EXPERIENCE_STATE_DIR || 'state'));
const asJson = process.argv.includes('--json');
const asCheck = process.argv.includes('--check');

const r = layerAudit(stateDir, { probe: process.argv.includes('--probe') });
if (!r.ok) {
  console.log(r.error);
  process.exit(2);
}
if (asJson) {
  console.log(JSON.stringify(r, null, 2));
} else {
  console.log(`分层审计（只读）：${r.total} 条 · 注入面 ${r.injectable}（${r.cover}%）`);
  for (const k of ['strategy', 'candidate', 'observe']) {
    const s = r.layers[k];
    const tail = k === 'observe' ? '（草稿层，不注入）' : '';
    console.log(`  ${k.padEnd(9)} ${String(s.n).padStart(3)} 条 · conf 中位 ${s.confMed ?? '-'} · weight 中位 ${s.weightMed ?? '-'}${tail}`);
  }
  console.log(`  高频召回(≥${r.hot.hits}) ${r.hot.n} 条 · 其中被印证过 ${r.hot.reinforced} 条 · 印证过但 weight<${r.hot.weight} ${r.hot.lowWeight} 条`);
  if (r.crossLayer) console.log(`  跨层竞争：${r.crossLayer.multiLayer}/${r.crossLayer.queries} 问 top3 里同时出现两个层`);
  if (r.checks.length) for (const c of r.checks) console.log(`  [${c.level}] ${c.msg}`);
  else console.log('  判据全通过');
}
if (asCheck && r.verdict === 'bad') process.exit(1);
