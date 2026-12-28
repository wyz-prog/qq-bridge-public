#!/usr/bin/env node
// 淘汰质量审计（2026-12-12，ADR-0029）
//
// 为什么要有它：`memory-scale.mjs` 算出约 15 天后条目顶到 600 上限、开始淘汰。
// 那时候真正要回答的不是"删了多少"，而是"删掉的是不是垃圾"。归档账本
// （state/experience/archive.jsonl）一直在写，但只写不读——等于有一份尸体报告没人验。
//
// 两个判据：
//   · 零复用淘汰率 = hitCount=0 的条 / 全部淘汰条。高（≥85%）说明删的都是没被复用过的，健康。
//   · 高价值误删率 = 淘汰里 hitCount≥3 或 importance≥0.7 的占比。>5% 报警——说明价值函数把好东西删了。
//
// 用法：
//   node scripts/experience-evict-audit.mjs [--limit=2000] [--json] [--fail-on-misdelete]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readArchive } from '../src/experience/experience-store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};

function resolveStateDir() {
  const explicit = flag('state', '');
  if (explicit) return explicit;
  if (process.env.QQ_BRIDGE_STATE) return process.env.QQ_BRIDGE_STATE;
  const a = path.join(ROOT, 'state');
  if (fs.existsSync(path.join(a, 'experience'))) return a;
  return a;
}

const stateDir = resolveStateDir();
const limit = Math.max(1, Number(flag('limit', 2000)) || 2000);
const { rows } = readArchive(stateDir, { limit });

if (!rows.length) {
  const msg = '归档账本还是空的——说明还没触发过淘汰（容量没顶到）。等条目数到上限、GC 真的跑过之后再看。';
  if (args.includes('--json')) process.stdout.write(JSON.stringify({ stateDir, total: 0, note: msg }, null, 2) + '\n');
  else process.stdout.write(`淘汰质量审计 · ${stateDir}\n  ${msg}\n`);
  process.exit(0);
}

const DAY = 86400000;
const now = Date.now();
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

// 归档原因分三类（2026-12-12，ADR-0029）：
//   · 真淘汰：内容从库里没了（容量 GC、过期丢弃）→ 只有这些算"误删"
//   · 晋升/合并：内容已经活在合成后的上位条目里 → 不是丢，不计误删
//   · 旧数据 observe-promoted-or-expired：两者共用过同一个标签，判不出来，单列不算
const REAL_EVICT = new Set(['gc', 'observe-expired', 'merge']);
const PROMOTED = new Set(['observe-merged']);
const AMBIGUOUS = new Set(['observe-promoted-or-expired']);

const stat = {
  total: rows.length,
  byReason: {},
  layers: {},
  real: 0,
  realZeroReuse: 0,
  realHighValue: 0,
  impOnlyHighValue: 0,
  promotedHighValue: 0,
  ambiguous: 0,
  ageDays: [],
  topKept: []
};

for (const r of rows) {
  const it = r?.item || {};
  const reason = String(r?.reason || 'unknown');
  stat.byReason[reason] = (stat.byReason[reason] || 0) + 1;
  const layer = String(it.layer || 'unknown');
  stat.layers[layer] = (stat.layers[layer] || 0) + 1;
  if (AMBIGUOUS.has(reason)) stat.ambiguous++;
  const hit = num(it.hitCount);
  const imp = num(it.importance, NaN);
  // 2026-12-27 判据收紧：原判据 hit≥3 **或** importance≥0.7 一起算「高价值误删」，
  // 实测 7/98 全落在「hit=0、imp 恰好 0.7」这一侧——即从没被用过的新条被容量 GC 清掉，
  // 属正常代谢，不是「删了好东西」。现在拆两笔：真误删只认 hit≥3（确实被复用过的）；
  // 仅靠 importance 触发**且 hit 恰为 0**的单列成 impOnly，只记录不报警（防口径继续糊下去）。
  // 审查 dbd2c191（低）：impOnly 必须限定 hit===0，否则 hit=1~2 的条会被文案说成「从没被用过」。
  const hitHigh = hit >= 3;
  const impOnlyHigh = hit === 0 && Number.isFinite(imp) && imp >= 0.7;
  const isHigh = hitHigh;
  const isReal = REAL_EVICT.has(reason);
  if (isReal) {
    stat.real++;
    if (hit === 0) stat.realZeroReuse++;
    if (impOnlyHigh) stat.impOnlyHighValue++;
    if (isHigh) {
      stat.realHighValue++;
      stat.topKept.push({ at: r.at, hit, importance: Number.isFinite(imp) ? imp : null, scene: String(it.scene || '').slice(0, 40), reason });
    }
  } else if (PROMOTED.has(reason) && isHigh) {
    stat.promotedHighValue++;
  }
  const born = num(it.createdAt, 0);
  if (born > 0) stat.ageDays.push((num(r.at, now) - born) / DAY);
}

const rate = (a, b) => (b ? Number((a / b).toFixed(4)) : null);
const zeroRate = rate(stat.realZeroReuse, stat.real);
const misRate = rate(stat.realHighValue, stat.real);
const impOnlyRate = rate(stat.impOnlyHighValue, stat.real);
const avgAge = stat.ageDays.length ? Number((stat.ageDays.reduce((a, b) => a + b, 0) / stat.ageDays.length).toFixed(1)) : null;
stat.topKept.sort((a, b) => (b.hit - a.hit) || ((b.importance || 0) - (a.importance || 0)));

const verdict = [];
if (!stat.real) {
  verdict.push({ level: 'info', msg: `还没有真淘汰（${stat.total} 条归档全是晋升/合并或旧标签），误删率无从谈起——等条目顶到上限跑过 GC 再看` });
} else {
  if (zeroRate !== null && zeroRate >= 0.85) verdict.push({ level: 'ok', msg: `零复用淘汰 ${(zeroRate * 100).toFixed(1)}%——删的基本都是没人用过的` });
  else verdict.push({ level: 'watch', msg: `零复用淘汰只有 ${zeroRate === null ? '—' : (zeroRate * 100).toFixed(1)}%——有不少被淘汰的条是有过复用的，要看价值函数` });
  if (misRate !== null && misRate > 0.05) verdict.push({ level: 'warn', msg: `高价值误删 ${(misRate * 100).toFixed(1)}%——价值函数在删好东西，需要调 importance 或保护命中过的条` });
  else verdict.push({ level: 'ok', msg: `高价值误删 ${misRate === null ? '—' : (misRate * 100).toFixed(1)}%，在 5% 线内` });
}
  if (impOnlyRate !== null && stat.impOnlyHighValue > 0) {
    verdict.push({ level: 'info', msg: `另有 ${stat.impOnlyHighValue} 条（${(impOnlyRate * 100).toFixed(1)}%）只是 importance 曾到 0.7、hit=0 就被容量清掉——从没被用过，不算误删，仅记录` });
  }
if (stat.ambiguous) verdict.push({ level: 'info', msg: `另有 ${stat.ambiguous} 条旧标签（observe-promoted-or-expired）分不清晋升还是过期，不计入判据` });

if (args.includes('--json')) {
  process.stdout.write(JSON.stringify({
    stateDir, limit, total: stat.total, byReason: stat.byReason, layers: stat.layers,
    realEvicted: stat.real, zeroReuse: stat.realZeroReuse, zeroReuseRate: zeroRate,
    highValue: stat.realHighValue, misdeleteRate: misRate, impOnlyHighValue: stat.impOnlyHighValue, impOnlyRate, promotedHighValue: stat.promotedHighValue,
    ambiguous: stat.ambiguous, avgAgeDays: avgAge, verdict, topKept: stat.topKept.slice(0, 10)
  }, null, 2) + '\n');
} else {
  const lines = [];
  lines.push(`淘汰质量审计 · ${stateDir}`);
  lines.push(`  归档 ${stat.total} 条 · 原因 ${Object.entries(stat.byReason).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
  lines.push(`  ? 真淘汰 ${stat.real} 条 · 晋升/合并 ${stat.total - stat.real - stat.ambiguous} 条 · 旧标签存疑 ${stat.ambiguous} 条`);
  lines.push(`  层 ${Object.entries(stat.layers).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
  lines.push(`  零复用淘汰 ${stat.realZeroReuse}/${stat.real}（${zeroRate === null ? '—' : (zeroRate * 100).toFixed(1)}%）· 高价值误删(hit≥3) ${stat.realHighValue}/${stat.real}（${misRate === null ? '—' : (misRate * 100).toFixed(1)}%）· 仅importance ${stat.impOnlyHighValue} 条 · 平均存活 ${avgAge === null ? '—' : avgAge + ' 天'}`);
  for (const v of verdict) lines.push(`  ${v.level === 'ok' ? '✓' : v.level === 'warn' ? '✗' : '·'} [${v.level}] ${v.msg}`);
  if (stat.topKept.length) {
    lines.push('  被淘汰里最该复核的几条：');
    for (const t of stat.topKept.slice(0, 5)) {
      lines.push(`    hit=${t.hit} imp=${t.importance ?? '—'} 「${t.scene}」`);
    }
  }
  process.stdout.write(lines.join('\n') + '\n');
}

if (args.includes('--fail-on-misdelete') && misRate !== null && misRate > 0.05) process.exit(1);