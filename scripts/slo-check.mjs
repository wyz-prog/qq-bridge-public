#!/usr/bin/env node
// 耗时 SLO：给每一步一条预算，连续超预算才判红。
// 为什么需要它：`--trend` 只会在人肉看的时候标个 ⚠，没人看等于没有；而"今天忽然慢一倍"正是
// 最容易被忽略的退化（测试还在绿，只是从 40 秒变成 4 分钟，于是没人再跑）。
// 判据：
//   1) 最近一次超预算 → ⚠ 只念，不红（机器负载会抖）；
//   2) 连续 N 次（默认 2）都超 → 红（这不是抖，是变慢）；
//   3) 历史不足 2 次 → 不判断，直接说"样本不够"。
// 用法：node scripts/slo-check.mjs [--json] [--update]
//   环境变量 SLO_HISTORY 可指向别的历史文件（自测用），SLO_BUDGET 可指向别的预算文件。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY = process.env.SLO_HISTORY || path.join(ROOT, '.task-state', 'verify-history.jsonl');
const BUDGET_FILE = process.env.SLO_BUDGET || path.join(ROOT, 'scripts', 'slo-budget.json');
const CONSECUTIVE = 2;

export function readRuns(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 判定单个步骤。
 * @param {number[]} series 该步最近若干次耗时（旧 → 新），缺测为 null 已过滤
 * @param {number} budget 预算 ms
 * @returns {{level:'ok'|'warn'|'fail'|'skip', last:number|null, over:number, why:string}}
 */
export function judgeStep(series, budget) {
  const known = (series || []).filter((v) => typeof v === 'number' && v >= 0);
  if (!budget) return { level: 'skip', last: known[known.length - 1] ?? null, over: 0, why: '没设预算' };
  if (known.length < 2) {
    return { level: 'skip', last: known[known.length - 1] ?? null, over: 0, why: `样本不够（${known.length} 次）` };
  }
  const last = known[known.length - 1];
  // 连续超预算的次数（从最新往回数）
  let over = 0;
  for (let i = known.length - 1; i >= 0 && known[i] > budget; i--) over++;
  if (over >= CONSECUTIVE) {
    return {
      level: 'fail',
      last,
      over,
      why: `连续 ${over} 次超预算 ${budget}ms（最新 ${last}ms）——不是抖，是变慢`,
    };
  }
  if (last > budget) {
    return { level: 'warn', last, over, why: `本次超预算 ${budget}ms（${last}ms），连续 ${over} 次；再来一次就红` };
  }
  return { level: 'ok', last, over: 0, why: `余量 ${Math.round((1 - last / budget) * 100)}%` };
}

export function summarize(runs, budget) {
  const recent = runs.slice(-6);
  const ids = new Set(recent.flatMap((r) => Object.keys(r.steps || {})));
  if (budget.totalMs) ids.add('__total__');
  const rows = [];
  for (const id of ids) {
    const series =
      id === '__total__' ? recent.map((r) => r.totalMs) : recent.map((r) => r.steps?.[id]);
    const b = id === '__total__' ? budget.totalMs : (budget.steps || {})[id];
    rows.push({ id, budget: b || 0, ...judgeStep(series, b) });
  }
  const worst = rows.some((r) => r.level === 'fail')
    ? 'fail'
    : rows.some((r) => r.level === 'warn')
      ? 'warn'
      : rows.length && rows.every((r) => r.level === 'skip')
        ? 'skip'
        : 'ok';
  return { rows, level: worst, samples: recent.length };
}

function loadBudget() {
  try {
    return JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));
  } catch {
    return { steps: {} };
  }
}

function main() {
  const budget = loadBudget();
  const runs = readRuns(HISTORY);
  const s = summarize(runs, budget);
  const args = process.argv.slice(2);

  if (args.includes('--json')) {
    console.log(JSON.stringify(s, null, 2));
    process.exit(s.level === 'fail' ? 1 : 0);
  }
  if (!runs.length) {
    console.log(`【耗时 SLO】还没有耗时账本（${path.relative(ROOT, HISTORY)}）。跑一次全量 verify 就有样本了。`);
    return;
  }
  const icon = { ok: '✅', warn: '⚠', fail: '✗', skip: '·' };
  console.log(`【耗时 SLO】最近 ${s.samples} 次全量 verify`);
  const bad = s.rows.filter((r) => r.level === 'warn' || r.level === 'fail');
  for (const r of s.rows) {
    const name = r.id === '__total__' ? '合计' : r.id;
    console.log(`  ${icon[r.level]} ${name.padEnd(12)} ${String(r.last ?? '-').padStart(7)}ms / 预算 ${r.budget}ms　${r.why}`);
  }
  if (!bad.length) console.log('  全部在预算内');
  process.exit(s.level === 'fail' ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();