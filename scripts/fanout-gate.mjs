#!/usr/bin/env node
/**
 * fanout-gate.mjs — 派活前的粗预算闸（2026-12-12，N11）
 *
 * 为什么需要（社区依据）：
 *   Anthropic 的多 agent 实测是约 15× token，且 "token 用量单独解释 80% 的方差"。
 *   我们的现状是：一口气派五个子会话，事前没有任何东西会拦；账本只有日粒度，
 *   事后只能看到"今天花了多少"，看不到"这一次派活要花多少"。
 *
 * 这道闸只做一件老实事：用今天的实测均值估一次 fan-out 的代价，超线就不许派。
 * 它**不精确**——日粒度账本拆不开每任务，所以只能估。这比"看起来有归因"更好：
 * 宁可写"这是估算"，也不给一个假装精确的数字。
 *
 * 判据：
 *   · 今日已用 + 本次估算 > 预算       → exit 2（超预算）
 *   · 本次并行数 + 在跑的租约 > 上限   → exit 2（并行过载）
 * 用法：
 *   node scripts/fanout-gate.mjs --tasks 3 [--budget-tokens 3000000] [--max-parallel 3] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const JSON_OUT = process.argv.includes('--json');
const TASKS = Math.max(1, Number(arg('--tasks', 1)) || 1);
const BUDGET = Number(arg('--budget-tokens', process.env.FANOUT_BUDGET_TOKENS || 3_000_000));
const MAX_PARALLEL = Math.max(1, Number(arg('--max-parallel', 3)) || 3);
const REQ_PER_TASK = Math.max(1, Number(arg('--req-per-task', 3)) || 3);

const usageFile = process.env.GATEWAY_USAGE || path.join(ROOT, 'state', 'gateway-usage.json');
const leasesFile = process.env.COORD_LEASES || path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json');

function todayUsage() {
  try {
    const j = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
    const today = new Date().toISOString().slice(0, 10);
    if (j.day && j.day !== today) return { day: j.day, requests: 0, tokens: 0, stale: true };
    let requests = 0; let tokens = 0;
    for (const v of Object.values(j.byKey || {})) { requests += Number(v.requests) || 0; tokens += Number(v.tokens) || 0; }
    return { day: j.day || '', requests, tokens, stale: false };
  } catch { return { day: '', requests: 0, tokens: 0, stale: true }; }
}
function activeLeases() {
  try {
    const j = JSON.parse(fs.readFileSync(leasesFile, 'utf8'));
    return (j.leases || []).length;
  } catch { return 0; }
}

const u = todayUsage();
const avgPerReq = u.requests > 0 ? u.tokens / u.requests : 0;
const estTokens = Math.round(avgPerReq * REQ_PER_TASK * TASKS);
const projected = u.tokens + estTokens;
const leases = activeLeases();
const parallelAfter = leases + TASKS;

const reasons = [];
if (avgPerReq > 0 && projected > BUDGET) {
  reasons.push(`预算：今日 ${u.tokens.toLocaleString()} + 本次估 ${estTokens.toLocaleString()} = ${projected.toLocaleString()} > 上限 ${BUDGET.toLocaleString()}`);
}
if (parallelAfter > MAX_PARALLEL) {
  reasons.push(`并行：在跑租约 ${leases} + 本次 ${TASKS} = ${parallelAfter} > 上限 ${MAX_PARALLEL}`);
}

const out = {
  ok: !reasons.length,
  tasks: TASKS,
  today: { day: u.day, requests: u.requests, tokens: u.tokens, stale: u.stale },
  avgPerReq: Math.round(avgPerReq),
  estimate: { reqPerTask: REQ_PER_TASK, tokens: estTokens, basis: avgPerReq > 0 ? '今日实测均值' : '无数据（未拦预算）' },
  budget: BUDGET,
  projected,
  leases,
  maxParallel: MAX_PARALLEL,
  reasons,
};

if (JSON_OUT) { console.log(JSON.stringify(out, null, 2)); process.exit(out.ok ? 0 : 2); }
console.log(`派活闸 — ${TASKS} 个任务 / 预算 ${BUDGET.toLocaleString()} token / 并行上限 ${MAX_PARALLEL}`);
console.log(`  今日(${u.day || '无数据'}) ${u.requests} 请求 · ${u.tokens.toLocaleString()} token${u.stale ? '（数据非今日）' : ''}`);
console.log(`  估算 每请求均值 ${Math.round(avgPerReq).toLocaleString()} × ${REQ_PER_TASK} 请求 × ${TASKS} 任务 = ${estTokens.toLocaleString()}（这是估算，不是归因）`);
console.log(`  在跑租约 ${leases} 条，派完 ${parallelAfter} 个并行`);
if (reasons.length) { for (const r of reasons) console.log(`  ✗ ${r}`); process.exit(2); }
console.log('  ✓ 可以派');
process.exit(0);
