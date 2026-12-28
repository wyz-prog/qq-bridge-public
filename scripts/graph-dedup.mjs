#!/usr/bin/env node
// 实体消歧（2026-12-13，ADR-0047）：把同一个文件的不同写法并成一个节点。
//
// 用法：
//   node scripts/graph-dedup.mjs              # dry-run：只报要合并多少组、举例
//   node scripts/graph-dedup.mjs --apply      # 真合并
//   node scripts/graph-dedup.mjs --state=<dir>
//
// 为什么单独成脚本而不是自动跑：合并会改边，属于不可逆操作（只能靠重抽恢复）。
// 所以默认 dry-run，看清楚再 --apply；合并完重跑 graph-shadow 看覆盖率有没有涨。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openGraph, planMerges, planKeyMigrations, mergeEntity, graphStats, pruneNonEntities } from '../src/experience/experience-graph.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const STATE = flag('state', path.join(ROOT, 'state'));
const APPLY = args.includes('--apply');
const dbPath = path.join(STATE, 'graph.db');
if (!fs.existsSync(dbPath)) { console.log('还没有 state/graph.db——先跑 node scripts/graph-extract.mjs'); process.exit(0); }

const before = (() => { const d = new DatabaseSync(dbPath, { readOnly: true }); const s = graphStats(d); d.close(); return s; })();
const db = openGraph(dbPath);
// 第一步：旧节点改名（`D:/qq-bridge/src/x.js` → `src/x.js`），这一步不改语义，只是把写法统一。
const renames = planKeyMigrations(db);
// 第二步：别名合并（`bridge.js` → `src/bridge.js`），必须在改名之后再算，否则会误判成"同名文件在多个目录"。
const { merges, ambiguous } = planMerges(db);

console.log(`实体消歧 · ${dbPath}`);
console.log(`合并前：${before.entities} 实体 · ${before.edges} 边 · ${before.items} 条知识`);
console.log(`① 路径改名 ${renames.length} 个${renames.length ? '：' : ''}`);
for (const r of renames.slice(0, 8)) console.log(`  ${r.from}  →  ${r.to}`);
if (renames.length > 8) console.log(`  …还有 ${renames.length - 8} 个`);
console.log(`② 别名合并 ${merges.length} 组${merges.length ? '：' : ''}`);
for (const m of merges.slice(0, 8)) console.log(`  ${m.from}  →  ${m.to}`);
if (merges.length > 8) console.log(`  …还有 ${merges.length - 8} 组`);
if (ambiguous.length) {
  console.log(`\n有歧义不合并 ${ambiguous.length} 组（同名文件出现在多个目录）：`);
  for (const a of ambiguous.slice(0, 5)) console.log(`  ${a.base}  ←  ${a.keys.join(' | ')}`);
}

if (args.includes('--check')) {
  // 门禁用：库里还有待归一/待合并的节点就报错，提醒先跑 --apply
  const pending = renames.length + merges.length;
  db.close();
  console.log(pending ? `✗ 还有 ${pending} 个节点待消歧（跑 --apply）` : '✓ 实体已消歧：没有待改名/待合并的节点');
  process.exit(pending ? 1 : 0);
}

if (!APPLY) {
  console.log('\ndry-run：加 --apply 才会改库（合并不可逆，只能靠重抽恢复）');
  db.close();
  process.exit(0);
}

let ok = 0; let failed = 0;
for (const r of renames) {
  const res = mergeEntity(db, r.from, r.to);
  if (res.ok) ok += 1; else { failed += 1; console.log(`  ✗ 改名 ${r.from} → ${r.to}: ${res.reason}`); }
}
// 改名后再算一次别名计划：dirs 唯一性要基于归一后的 key
const second = planMerges(db);
for (const m of second.merges) {
  const res = mergeEntity(db, m.from, m.to);
  if (res.ok) ok += 1; else { failed += 1; console.log(`  ✗ ${m.from} → ${m.to}: ${res.reason}`); }
}
const pruned = pruneNonEntities(db);
const after = graphStats(db);
console.log(`\n已合并 ${ok} 个 · 失败 ${failed} · 清掉非实体节点 ${pruned} 个`);
console.log(`合并后：${after.entities} 实体 · ${after.edges} 边 · ${after.items} 条知识`);
console.log('下一步：node scripts/graph-shadow.mjs --sample=40 看图命中有没有涨');
db.close();