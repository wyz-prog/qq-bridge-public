#!/usr/bin/env node
/**
 * 注入面口径审计（只读，ADR-0068 落地后新增）
 * 目的：账本有了 ids，才能回答"这一次真注入了哪几条、它们还在不在库里、有没有同族重复塞进来"。
 * 用法：
 *   node scripts/memory-inject-audit.mjs               # 审计真账本里带 ids 的行
 *   node scripts/memory-inject-audit.mjs --probe=12    # 在临时 state 副本上跑 12 次召回生成样本后审计
 *   node scripts/memory-inject-audit.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { semanticRecall } from '../src/experience/experience-semantic.js';

const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const asJson = args.includes('--json');
const probeN = Number(argVal('probe', '0')) || 0;
const ROOT = path.join(import.meta.dirname, '..');
const STATE = path.join(ROOT, 'state', 'experience');

const readPolicy = (dir) => {
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'policy.json'), 'utf8'));
  return (j.items || []).filter((x) => x && x.id);
};
const bigrams = (s) => {
  const t = String(s || '').toLowerCase().replace(/[\s，。、；：！？"'（）()《》【】…—-]+/g, '');
  const out = [];
  for (let i = 0; i + 2 <= t.length; i += 2) out.push(t.slice(i, i + 2));
  return out;
};
const bsim = (a, b) => {
  const A = bigrams(a), B = bigrams(b);
  if (!A.length || !B.length) return 0;
  const S = new Set(B);
  let n = 0;
  for (const g of A) if (S.has(g)) n += 1;
  return (2 * n) / (A.length + B.length);
};

let ledger = path.join(STATE, 'recall.jsonl');
let policyDir = STATE;
let cleanup = null;

if (probeN > 0) {
  const tmp = path.join(ROOT, 'tmp', `inject-audit-${Date.now()}`);
  fs.mkdirSync(path.join(tmp, 'experience'), { recursive: true });
  for (const f of ['policy.json', 'vectors.json']) {
    fs.copyFileSync(path.join(STATE, f), path.join(tmp, 'experience', f));
  }
  const items = readPolicy(`${tmp}/experience`);
  const queries = [];
  for (let i = 0; i < probeN && items.length; i += 1) {
    const idx = Math.floor((i * items.length) / probeN);
    queries.push(String(items[idx].scene || '').slice(0, 40));
  }
  for (const q of queries) {
    await semanticRecall(tmp, q, { sem: { enabled: false }, limit: 4, trace: true });
  }
  ledger = path.join(tmp, 'experience', 'recall.jsonl');
  policyDir = `${tmp}/experience`;
  cleanup = tmp;
}

const items = readPolicy(policyDir);
const byId = new Map(items.map((x) => [String(x.id), x]));
// 归档 = 淘汰后的墓碑：条目被 GC 掉、但 archive.jsonl 留了条目原文。
// 历史注入记录再引用它不算「账本写错」，只是「当时在库、后来被淘汰」。
// 口径依据：arXiv 2611.23346 Table II「Consolidation」要求记 superseded / revoked entry IDs，
// 只拿现存条目对账会把正常淘汰误判成 bug（本机实测 255 次失配全落在 3 条已归档条目上）。
const archiveIds = new Set();
try {
  const p = path.join(policyDir, 'archive.jsonl');
  if (fs.existsSync(p)) {
    for (const l of fs.readFileSync(p, 'utf8').trim().split('\n')) {
      if (!l) continue;
      try {
        const o = JSON.parse(l);
        const id = (o && o.item && o.item.id) || (o && o.id);
        if (id) archiveIds.add(String(id));
      } catch {}
    }
  }
} catch {}
const rows = fs.existsSync(ledger)
  ? fs.readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];
const withIds = rows.filter((r) => Array.isArray(r.ids) && r.ids.length);
const oldRows = rows.length - withIds.length;

let injected = 0;
let found = 0;
let dupPairs = 0;
let dead = 0;
let archivedRefs = 0;
let unknown = 0;
const layer = { strategy: 0, candidate: 0, observe: 0, other: 0 };
for (const r of withIds) {
  injected += r.ids.length;
  for (const id of r.ids) {
    const e = byId.get(String(id));
    if (e) {
      found += 1;
      if (e.invalidAt || e.expiredAt) dead += 1;
      layer[Object.hasOwn(layer, e.layer) ? e.layer : 'other'] += 1;
    } else if (archiveIds.has(String(id))) {
      archivedRefs += 1; // 曾在库、已被淘汰，归档可追溯
    } else {
      unknown += 1; // 既不在库也不在归档：这才是账本真写错
    }
  }
  const scenes = r.ids.map((id) => String((byId.get(String(id)) || {}).scene || ''));
  for (let i = 0; i < scenes.length; i += 1) {
    for (let j = i + 1; j < scenes.length; j += 1) {
      if (bsim(scenes[i], scenes[j]) >= 0.6) dupPairs += 1;
    }
  }
}
const pct = injected ? Math.round((found / injected) * 1000) / 10 : 0;
const reconciled = found + archivedRefs;
const reconciledPct = injected ? Math.round((reconciled / injected) * 1000) / 10 : 0;
const out = {
  rows: rows.length, oldRows, sampledRows: withIds.length, injected, found, pct, dupPairs, dead,
  archivedRefs, unknown, reconciled, reconciledPct,
  layer,
};
if (cleanup) fs.rmSync(cleanup, { recursive: true, force: true });

if (asJson) {
  console.log(JSON.stringify(out));
} else if (!withIds.length) {
  console.log(`注入面：账本 ${rows.length} 行里带 ids 的 0 行（ids 刚落地，等桥接出新行再量）；老行 ${oldRows}`);
} else {
  console.log(`注入面：样本 ${withIds.length} 次 · 注入 ${injected} 条 · 现存 ${found}（${pct}%）· 已归档 ${archivedRefs} 条（当时在库、后被淘汰，归档可追溯）· 未知 ${unknown} 条 · 对账合计 ${reconciled}/${injected}（${reconciledPct}%）· 单次同族重复 ${dupPairs} 对 · 命中失效/过期 ${dead} 条 · 层 strategy/candidate/observe/other = ${layer.strategy}/${layer.candidate}/${layer.observe}/${layer.other}`);
}
