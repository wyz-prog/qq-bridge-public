#!/usr/bin/env node
/**
 * 门禁时长 SLO（2026-12-18）
 *
 * 为什么需要：门禁最怕的不是不严，是**慢到没人愿意等**。一旦 pre-commit 要两分钟、全量 verify 要二十分钟，
 * 下一个人就会开始 `--no-verify`，然后闸在、规则在、一次都没生效。所以要给闸本身定 SLO 并留痕：
 *   - 每一次 pre-commit / verify / coverage-gate 的耗时都写进 `state/gate-timings.jsonl`；
 *   - `--check` 按最近 N 次的 P90 和预算比：超了就红，逼着先优化闸，而不是把闸关掉。
 * 只记「名字 / 毫秒 / 退出码 / 时间」，不记命令参数，避免把本机路径和 token 混进日志。
 *
 * 预算（可按实测调，但调大要写在提交说明里）：
 *   pre-commit     90 s    —— 超过就是一分钟以上的等待，人会开始跳闸
 *   verify         10 min  —— 提交前跑的那一套
 *   coverage-gate  25 min  —— 全量覆盖率闸，已知 15~20 分钟
 *   test-suite     5 min   —— 单套测试
 *
 * 用法：
 *   node scripts/gate-slo.mjs --record <name> <ms> [--exit 0]
 *   node scripts/gate-slo.mjs --run <name> -- <cmd...>       包一层：测时 + 记录 + 透传退出码
 *   node scripts/gate-slo.mjs --check [--days 14] [--json] [--root <dir>]   巡检：P90 超预算就 exit 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const BUDGETS_MS = {
  'pre-commit': 90_000,
  verify: 600_000,
  'coverage-gate': 1_500_000,
  'test-suite': 300_000,
};

export function timingsFileOf(root) {
  return path.join(root, 'state', 'gate-timings.jsonl');
}

/** 最近邻插值的分位数，样本少时也不会给出「0 秒」这种假结论。 */
export function percentile(values, p) {
  const xs = values.map(Number).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const idx = Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1));
  return xs[idx];
}

export function recordTiming(root = ROOT, { name, ms, exit = 0, now = Date.now() }) {
  if (!name) throw new Error('缺 name');
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) throw new Error(`ms 非法：${ms}`);
  const file = timingsFileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const row = { at: now, name: String(name), ms: Math.round(n), exit: Number(exit) || 0 };
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
  return row;
}

export function readTimings(root = ROOT) {
  let raw = '';
  try { raw = fs.readFileSync(timingsFileOf(root), 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* 脏行跳过 */ }
  }
  return rows;
}

/**
 * 按名字汇总窗口内的耗时。
 * 判据：样本 ≥3 才判超预算（一两次冷启动不算），比的是 P90 而不是平均——平均会把偶发卡顿洗掉。
 */
export function summarizeTimings(rows, { days = 14, now = Date.now(), budgets = BUDGETS_MS } = {}) {
  const span = Math.max(1, Number(days) || 14) * 24 * 3600 * 1000;
  const win = rows.filter((r) => Number.isFinite(Number(r.at)) && now - Number(r.at) <= span);
  const names = [...new Set(win.map((r) => String(r.name)))].sort();
  return names.map((name) => {
    const mine = win.filter((r) => String(r.name) === name);
    const ms = mine.map((r) => Number(r.ms));
    const budget = Number(budgets[name]) || null;
    const p90 = percentile(ms, 90);
    return {
      name,
      samples: mine.length,
      p50: percentile(ms, 50),
      p90,
      budget,
      over: Boolean(budget && mine.length >= 3 && p90 > budget),
      worst: Math.max(...ms),
      fails: mine.filter((r) => Number(r.exit) !== 0).length,
    };
  });
}

function main() {
  const argv = process.argv.slice(2);
  const argOf = (n) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : null; };
  // --root：默认本仓；测试与巡检别的 worktree 时指定
  const root = path.resolve(argOf('--root') || ROOT);
  if (argv.includes('--record')) {
    const i = argv.indexOf('--record');
    const name = argv[i + 1];
    const ms = argv[i + 2];
    const row = recordTiming(root, { name, ms, exit: Number(argOf('--exit')) || 0 });
    console.log(`[gate-slo] ${row.name} ${(row.ms / 1000).toFixed(1)}s（预算 ${((BUDGETS_MS[row.name] ?? 0) / 1000).toFixed(0) || '—'}s）`);
    return 0;
  }
  if (argv.includes('--run')) {
    const i = argv.indexOf('--run');
    const name = argv[i + 1];
    const sep = argv.indexOf('--');
    const cmd = sep > 0 ? argv.slice(sep + 1) : [];
    if (!cmd.length) { console.log('用法: --run <name> -- <cmd...>'); return 2; }
    const t0 = Date.now();
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, stdio: 'inherit' });
    const ms = Date.now() - t0;
    const code = typeof r.status === 'number' ? r.status : 1;
    recordTiming(root, { name, ms, exit: code });
    console.log(`[gate-slo] ${name} ${(ms / 1000).toFixed(1)}s exit=${code}`);
    return code;
  }
  const days = Number(argOf('--days')) || 14;
  const rows = summarizeTimings(readTimings(root), { days });
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ days, rows }));
    return rows.some((r) => r.over) ? 1 : 0;
  }
  if (!rows.length) { console.log(`[gate-slo] 近 ${days} 天没有门禁耗时记录`); return 0; }
  console.log(`[gate-slo] 近 ${days} 天门禁耗时（P90 / 预算）：`);
  for (const r of rows) {
    const fmt = (ms) => (ms === null ? '—' : `${(ms / 1000).toFixed(1)}s`);
    console.log(`  ${r.name.padEnd(14)} n=${String(r.samples).padEnd(3)} P50 ${fmt(r.p50).padStart(7)}  P90 ${fmt(r.p90).padStart(7)}  预算 ${r.budget ? fmt(r.budget) : '—'}  ${r.over ? '✗ 超' : '✓'}${r.fails ? `（失败 ${r.fails} 次）` : ''}`);
  }
  if (rows.some((r) => r.over)) {
    console.log('  → 有门禁超预算：先优化闸（拆测试/并行/加缓存），不要靠 --no-verify 绕。');
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}