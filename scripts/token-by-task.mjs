#!/usr/bin/env node
/**
 * token-by-task.mjs — 按任务归因报表（2026-12-12，N22）
 *
 * 为什么需要（社区依据）：
 *   AWS Tokenomics / MLflow 的请求成本追踪要求"每一笔用量落到发起它的任务"；
 *   Zylos 的双账本原则是「估算账 ≠ 权威账」。账本里每条 turn 行本来就有 cost，
 *   缺的只是"这条属于哪一单"——映射在 state/session-task.json（scripts/task-attribution.mjs 维护）。
 *
 * 口径：**不在本脚本里折叠账本**，直接调 `token-ledger.byTask()`——
 *   它和 summary 共用 buildIndex / sessionView 的同一套成本口径，否则两套算法必然漂移
 *   （初版自己折叠时，真实账本上多报了 17 元）。
 *   守恒判据：byTask 合计 vs summary 合计，两边独立算，差 >1e-6 判红。
 *
 * 用法：
 *   node scripts/token-by-task.mjs
 *   node scripts/token-by-task.mjs --json
 *   node scripts/token-by-task.mjs --check      # 守恒判据，不守恒 exit 1
 * 退出码：0 正常/守恒／1 不守恒
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTokenLedger } from '../src/token/token-ledger.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const FILE = argOf('--file', process.env.TOKEN_USAGE_FILE || path.join(ROOT, 'state', 'token-usage.jsonl'));
if (argOf('--map', '')) process.env.SESSION_TASK_FILE = argOf('--map', '');
const MAP = process.env.SESSION_TASK_FILE || path.join(ROOT, 'state', 'session-task.json');
const round6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;

const missing = !fs.existsSync(FILE);
const ledger = createTokenLedger({ file: FILE, log: () => {} });
const bt = ledger.byTask();
const summary = ledger.summary({ limit: 1 });
const total = round6(bt.total);
const conserved = Math.abs(bt.total - summary.totals.cost) <= 1e-6;

const out = {
  file: FILE,
  map: MAP,
  tasks: bt.tasks.map((t) => ({ taskId: t.taskId, cost: round6(t.cost), turns: t.turns, sessions: t.sessions })),
  unattributed: { cost: round6(bt.unattributed.cost), turns: bt.unattributed.turns, sessions: bt.unattributed.sessions },
  total,
  conserved,
  missing,
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(conserved ? 0 : 1);
}

console.log(`按任务归因 — ${FILE}`);
console.log(`  映射 ${MAP}${missing ? '（账本不存在，读数为空）' : ''}`);
for (const t of out.tasks) console.log(`  ${t.taskId}  ¥${t.cost.toFixed(6)}  ${t.turns} 次 / ${t.sessions} 会话`);
console.log(`  unattributed  ¥${out.unattributed.cost.toFixed(6)}  ${out.unattributed.turns} 次 / ${out.unattributed.sessions} 会话`);
console.log(`  合计 ¥${out.total.toFixed(6)}  守恒 ${conserved ? '✓' : '✗'}`);
if (argv.includes('--check')) process.exit(conserved ? 0 : 1);
process.exit(0);
