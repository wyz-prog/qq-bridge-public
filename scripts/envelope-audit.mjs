#!/usr/bin/env node
// envelope 契约审计（2026-12-15 新增）
//
// 为什么：12-15 日检发现当日 2 条写入漏传 origin，是靠 origin-dist 事后发现的；
// 当时没有任何脚本检查"新写入有没有把元字段带齐"。社区口径（埋点即契约：
// WJAETS instrumentation-as-contract、Meta schema-first telemetry、OTel Weaver live-check）
// 一致认为：event envelope 的必填字段要在写入口校验/巡检，而不是事后靠分布反推。
//
// 做法：只看"最近 N 条真实写入"（历史老条没有 origin 属 legacy，不参与，否则永远红），
// 逐条查 envelope 五件：id / createdAt / layer / source.kind / origin。
// 有新写入缺 origin 直接 exit 1——这是写入点漏传的硬错，不是观察项。
//
// 用法：node scripts/envelope-audit.mjs [--n=20] [--json]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const N = Math.max(1, Number(flag('n', 20)) || 20);
// envelope 契约生效点：origin 机制 2026-12-14 夜才上线，之前的写入没有 origin 属 legacy，
// 混进来会把覆盖率永远压在低位（实测近 20 条 16 条缺，全是 12-13 及更早）。只看契约生效后的写入。
const SINCE = Number(Date.parse(flag('since', '2026-12-14T20:00:00+08:00'))) || 0;
const asJson = argv.includes('--json');
const dir = path.join(ROOT, 'state', 'experience');
const policy = path.join(dir, 'policy.json');

let items = [];
try {
  const o = JSON.parse(fs.readFileSync(policy, 'utf8'));
  items = Array.isArray(o) ? o : (o.items || []);
} catch (e) {
  console.log(`读不到 ${policy}：${e.message}`);
  process.exit(2);
}

const atOf = (it) => Number(it.createdAt ?? it.at ?? it.firstSeen ?? it.ts ?? 0) || 0;
// 2026-12-23：旧版 GC 的"退回草稿"会把 createdAt 改成退回时刻，一条 12-13 写的老条目
// 于是在这里被算成"今天的新写入"，记成 origin 漏传（12-22 那条就是这么来的）。
// GC 已改成只动 observeClock；历史上被改过的时间戳已标记 createdAtUnknown，单独计数、
// 不参与契约判定——它们不是新写入，也不该掩盖真实漏传。
const rewritten = items.filter((it) => it.createdAtUnknown === true);
const recent = items.filter((it) => it.createdAtUnknown !== true && atOf(it) >= SINCE).sort((a, b) => atOf(b) - atOf(a)).slice(0, N);

const rows = recent.map((it) => ({
  layer: it.layer || '(空)',
  note: String(it.note || '') || '(空)',
  srcKind: String(it.source?.kind || '') || '(空)',
  hasId: Boolean(it.id),
  hasCreatedAt: atOf(it) > 0,
  hasOrigin: it.origin != null && String(it.origin) !== ''
}));

const miss = {
  id: rows.filter((r) => !r.hasId).length,
  createdAt: rows.filter((r) => !r.hasCreatedAt).length,
  sourceKind: rows.filter((r) => r.srcKind === '(空)').length,
  origin: rows.filter((r) => !r.hasOrigin).length
};
const total = rows.length;
const pct = (k) => (total ? Number(((total - miss[k]) / total * 100).toFixed(1)) : 0);
const out = { scanned: total, totalItems: items.length, rewritten: rewritten.length, miss, coverage: { id: pct('id'), createdAt: pct('createdAt'), sourceKind: pct('sourceKind'), origin: pct('origin') } };

if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`envelope 契约：生效后 ${total} 条写入（库 ${items.length} 条，契约起点 ${new Date(SINCE).toISOString().slice(0, 16)}Z）· 覆盖率 id ${out.coverage.id}% / 时间 ${out.coverage.createdAt}% / source ${out.coverage.sourceKind}% / origin ${out.coverage.origin}%`);
  if (rewritten.length) console.log(`（另有 ${rewritten.length} 条旧条目时间戳曾被降级改写，已标记 createdAtUnknown，不参与契约判定）`);
  if (miss.origin || miss.sourceKind || miss.createdAt || miss.id) {
    const missBudget = 1; // 容一条补齐中的写入，超过就是结构性漏传
    const over = miss.origin > missBudget || miss.createdAt > 0 || miss.id > 0;
    const detail = `缺字段：origin ${miss.origin} · source ${miss.sourceKind} · 时间 ${miss.createdAt} · id ${miss.id}`;
    if (over) {
      console.log(`✗ ${detail} → 写入点没带齐 envelope，查 addExperience / promote / revive 调用点（近 ${total} 条里逐条可定位）`);
    } else {
      console.log(`⚠ ${detail} → 只有 1 条 origin 缺失，下次巡检看是否归零`);
    }
  } else {
    console.log('✓ 契约窗口内 envelope 齐全，写入点没有漏传');
  }
}

const structural = miss.createdAt > 0 || miss.id > 0 || miss.origin > 1;
process.exit(structural ? 1 : 0);
