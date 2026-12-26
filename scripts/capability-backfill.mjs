#!/usr/bin/env node
// capability-backfill.mjs — 把历史审计回灌成「能力记忆」（S1，2026-12-14）
//
// 为什么需要它：
//   S1 要的是「她记得自己用过什么、上次成没成」。能力账从今天开始记的话，
//   第一次注入给她的全是「还没试过」——那不是记忆，是从零开始。
//   审计里本来就有真实历史（EXECUTE / EXEC_FAILED / DENY，带 detail.action 与 ts），
//   按时间顺序重放一遍，能力账一上来就是真的。重放只写 capabilities.json，不碰审计链。
//
// 幂等与安全：
//   · 能力账已有非零计数时默认拒绝重放（重复重放会把次数翻倍）；
//     确认要重来一遍，先 `--force`（会从全零种子重建，不删别的文件）。
//   · 只认 CAPABILITY_SEEDS 里的动作名；种子外的动作不建条目。
//   · --dry 只打印将要写入的结果，不落盘。
//
// 用法：
//   node scripts/capability-backfill.mjs [--dry] [--force] [--file <audit路径>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPABILITY_SEEDS, loadCapabilities, recordCapabilityResult } from '../src/autonomous/autonomous-capability-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const dry = has('dry');
const force = has('force');
const fileArg = (() => {
  const i = argv.indexOf('--file');
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
})();

const auditFile = fileArg || path.join(ROOT, 'state', 'audit.jsonl');
const capFile = path.join(ROOT, 'state', 'autonomous', 'capabilities.json');
const KNOWN = new Set(CAPABILITY_SEEDS.map((s) => s.action));

function readCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); }
  catch { return {}; }
}

function main() {
  if (!fs.existsSync(auditFile)) {
    console.error(`审计文件不存在：${auditFile}`);
    process.exitCode = 2;
    return;
  }
  const cfg = readCfg();
  const before = loadCapabilities({ root: ROOT, cfg });
  const used = Object.values(before.items || {}).reduce((n, it) => n + (it.ok || 0) + (it.failed || 0) + (it.denied || 0), 0);
  if (used > 0 && !force && !dry) {
    console.error(`能力账里已经有 ${used} 次记录，拒绝重复回灌（会把次数翻倍）。确要重建请加 --force。`);
    process.exitCode = 1;
    return;
  }

  const rows = [];
  const lines = fs.readFileSync(auditFile, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const ev = String(row?.event ?? '');
    const action = String(row?.detail?.action ?? '');
    if (!KNOWN.has(action)) continue;
    const outcome = ev === 'EXECUTE' ? 'ok' : (ev === 'EXEC_FAILED' ? 'failed' : (ev === 'DENY' ? 'denied' : ''));
    if (!outcome) continue;
    const at = Date.parse(row?.ts ?? '');
    if (!Number.isFinite(at)) continue;
    rows.push({ at, action, outcome, error: String(row?.detail?.error ?? row?.detail?.reason ?? '').slice(0, 120) });
  }
  rows.sort((a, b) => a.at - b.at);
  if (!rows.length) {
    console.log('审计里没有可回灌的动作记录（EXECUTE / EXEC_FAILED / DENY 都没有）。');
    return;
  }

  if (force && !dry) {
    // 从全零种子重建：只重置本文件，别的状态一概不碰。
    const empty = { version: 1, updatedAt: Date.now(), items: {} };
    for (const seed of CAPABILITY_SEEDS) {
      empty.items[seed.action] = {
        action: seed.action, name: seed.name, can: seed.can, limits: seed.limits,
        firstAt: 0, lastAt: 0, lastOutcome: null, lastMs: 0, ok: 0, failed: 0, denied: 0, consecFails: 0, lastError: ''
      };
    }
    fs.mkdirSync(path.dirname(capFile), { recursive: true });
    fs.writeFileSync(capFile, JSON.stringify(empty), 'utf8');
  }

  const tally = new Map();
  for (const r of rows) {
    if (!dry) {
      const res = recordCapabilityResult({
        root: ROOT, cfg, action: r.action, outcome: r.outcome, ms: 0, at: r.at, error: r.error
      });
      if (!res?.ok) console.error(`跳过一条（${res?.reason ?? 'unknown'}）：${r.action} ${r.outcome} @ ${new Date(r.at).toISOString()}`);
    }
    const t = tally.get(r.action) || { ok: 0, failed: 0, denied: 0, lastAt: 0 };
    t[r.outcome] += 1;
    t.lastAt = Math.max(t.lastAt, r.at);
    tally.set(r.action, t);
  }

  console.log(`${dry ? '[dry] ' : ''}回灌 ${rows.length} 条历史动作 → ${path.relative(ROOT, capFile)}`);
  console.log('动作              成功  失败  被拒  最后一次');
  for (const seed of CAPABILITY_SEEDS) {
    const t = tally.get(seed.action);
    if (!t) continue;
    const when = t.lastAt ? new Date(t.lastAt).toLocaleString('zh-CN', { hour12: false }) : '-';
    console.log(`${(seed.name + '（' + seed.action + '）').padEnd(22)} ${String(t.ok).padStart(4)} ${String(t.failed).padStart(5)} ${String(t.denied).padStart(5)}  ${when}`);
  }
  const never = CAPABILITY_SEEDS.filter((s) => !tally.get(s.action)).map((s) => s.name);
  console.log(never.length ? `从没动过：${never.join('、')}` : '八个动作都动过。');
}

main();