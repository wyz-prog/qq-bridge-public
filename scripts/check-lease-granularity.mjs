#!/usr/bin/env node
/**
 * check-lease-granularity.mjs — 租约粒度只读体检（WP5 5.7.3）。
 *
 * 事由（2026-12-20 摸底）：台账里出现 `D:/qq-bridge/src`、`D:/qq-bridge/scripts` 这类
 * 整目录长租约（ttlMin=600）。目录级锁会把本该并发改同目录其他文件的会话一并挡住，
 * 粒度偏宽。社区协调协议（lane）只列文件；相邻文件申请 lane 更新，单文件竞争串行 handoff。
 *
 * 判据（只读，不写台账、不调 release；判活口径与 lease-prune.mjs 同源，不另造一套）：
 *   1. 条目是目录还是文件：优先 fs.statSync 实判；文件已删/取不到 stat 时按启发式兜底，
 *      标 missing-unknown，不强行当目录。
 *   2. 锚点存活复用 session-identity 的 readSession/anchorAlive；锚点已死的指向 prune 清理，
 *      本闸不回收。心跳超龄但锚点存活 → 只报告，按社区口径不误杀（休眠会话也会超龄）。
 *   3. 默认只报告不拦（存量目录级租约随 5.7.3 收口）；--strict 才把目录级租约判成失败。
 *
 * 边界：
 *   - 本闸只审查粒度与存活状态，不做互斥决策；互斥仍由 coord/task-lease/commit-gate 四层负责。
 *   - 确需目录锁的 cohesive 目录（整组重构）应在 desc 写明排除清单（产物/锁文件/消息包），
 *     本闸把这类目录级租约点出来人工复核。
 *
 * 用法：node scripts/check-lease-granularity.mjs [根目录] [--json] [--strict]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSession, anchorAlive } from './session-identity.mjs';

const argv = process.argv.slice(2);
const NAMED = new Set(['--root', '--ledger']);
const str = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] || '' : ''; };
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (NAMED.has(argv[i])) { i++; continue; }
  if (!argv[i].startsWith('--')) positional.push(argv[i]);
}
const ROOT = str('--root') || positional[0] || process.cwd();
const AS_JSON = argv.includes('--json');
const STRICT = argv.includes('--strict');

const ledgerPath = process.env.COORD_LEASES || str('--ledger') || path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json');

function statEntry(f) {
  let st;
  try { st = fs.statSync(f); } catch { st = null; }
  if (st) return st.isDirectory() ? 'dir' : 'file';
  // 兜底启发式：末段不含扩展名、且不是尾分隔符 → 存疑目录；含扩展名 → 文件
  const base = f.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
  return /\.[a-z0-9]+$/i.test(base) ? 'file' : 'missing-unknown';
}

/**
 * 只读审查台账，返回结构化结果（供 CLI 输出与测试复用）。
 * @param {object} o
 * @param {string} [o.root] 仓库根（读 state/lease-sessions）
 * @param {string} [o.ledgerPath] 台账路径
 * @param {number} [o.now] 便于测试注入时间
 */
export function reviewLeases(o = {}) {
  const root = o.root || process.cwd();
  const ledgerPathArg = o.ledgerPath || ledgerPath;
  const now = Number(o.now) || Date.now();
  let ledger = { leases: [] };
  try { ledger = JSON.parse(fs.readFileSync(ledgerPathArg, 'utf8')); } catch { ledger = { leases: [] }; }
  const leases = Array.isArray(ledger.leases) ? ledger.leases : (Array.isArray(ledger) ? ledger : []);

  const rows = [];
  for (const l of leases) {
    const sid = String(l.sid || (String(l.desc || '').match(/#sid=([^\s]+)/) || [])[1] || '');
    const ageMin = Math.round((now - Date.parse(l.heartbeatAt || l.acquiredAt || 0)) / 60000);
    const ttlMin = Number(l.ttlMin) || 120;
    const files = l.files || [];
    const dirEntries = [];
    const fileEntries = [];
    const missingEntries = [];
    for (const f of files) {
      const kind = statEntry(f);
      if (kind === 'dir') dirEntries.push(f);
      else if (kind === 'missing-unknown') missingEntries.push(f);
      else fileEntries.push(f);
    }
    let alive = null;
    if (sid) {
      const rec = readSession(root, sid);
      alive = rec ? anchorAlive(rec) : null;
    }
    rows.push({
      id: l.id, ws: l.ws, sid, desc: l.desc || '', ageMin, ttlMin,
      mode: String(l.mode || 'X').toUpperCase(), // 2026-12-21 MGL：无 mode 的老条目按 X（行为同改造前）
      dirEntries, fileEntries, missingEntries,
      alive, // true=存活 false=已死 null=无会话记录/无 sid
      staleAlive: alive === true && ageMin > ttlMin,
    });
  }

  const dirLeases = rows.filter((r) => r.dirEntries.length);
  const deadLeases = rows.filter((r) => r.alive === false);
  const staleAlive = rows.filter((r) => r.staleAlive);
  // 目录整锁 X：挡住整棵子树。MGL 下这类锁只在"真的整目录重建"时才该出现。
  const wideX = rows.filter((r) => r.dirEntries.length && r.mode === 'X');
  // DMGL（de-escalation 的只读版）：目录整锁 X，但同一会话在该目录下另有文件级租约，
  // 说明真实工作集只是那几份文件 —— 目录锁买贵了，应改成 --mode ix。
  const deescalate = [];
  for (const r of wideX) {
    if (!r.sid) continue;
    const inner = rows.filter((o2) => o2 !== r && o2.sid === r.sid
      && o2.fileEntries.some((f) => r.dirEntries.some((d) => f.startsWith(d))));
    const innerFiles = inner.reduce((n, o2) => n + o2.fileEntries.length, 0);
    if (innerFiles) deescalate.push({ id: r.id, ws: r.ws, dirEntries: r.dirEntries, innerFiles, ageMin: r.ageMin });
  }
  return { scanned: rows.length, rows, dirLeases, dead: deadLeases, staleAlive, wideX, deescalate };
}

function main() {
  const { dirLeases, dead: deadLeases, staleAlive, scanned, deescalate } = reviewLeases({ root: ROOT, ledgerPath });
  const deescalateIds = new Set(deescalate.map((d) => d.id));

  if (!AS_JSON) {
    console.log(`租约粒度体检：台账 ${scanned} 条（${ledgerPath}）`);
    if (!scanned) { console.log('✓ 台账为空或无租约'); process.exit(0); }
    for (const r of dirLeases) {
      const isIntent = r.mode === 'IX' || r.mode === 'IS';
      const tag = isIntent ? `意图锁 ${r.mode}` : '整目录独占 X';
      console.log(`  ${isIntent ? '·' : '⚠'} 目录级租约（${tag}）[${r.ws}] ${r.dirEntries.join(', ')}`);
      console.log(`      desc=${String(r.desc).slice(0, 50)}｜age=${r.ageMin}min ttl=${r.ttlMin}min｜锚点=${r.alive === null ? '无记录' : r.alive ? '存活' : '已死'}`);
      if (deescalateIds.has(r.id)) {
        const d = deescalate.find((x) => x.id === r.id);
        console.log(`      ↳ 建议降级 --mode ix：同一会话在该目录下另有 ${d.innerFiles} 个文件级租约，实际只用这几份文件`);
      }
    }
    for (const r of deadLeases) {
      console.log(`  ✗ 锚点已死 [${r.ws}] ${r.fileEntries.concat(r.dirEntries).join(', ')} → 交 lease-prune.mjs 清理`);
    }
    for (const r of staleAlive) {
      console.log(`  · 超龄但锚点存活（只报不收）[${r.ws}] age=${r.ageMin}min > ttl=${r.ttlMin}min`);
    }
    if (!dirLeases.length && !deadLeases.length) {
      console.log('✓ 无目录级宽锁；锚点无已死租约');
    }
    console.log(`目录级 ${dirLeases.length}（建议降级 ${deescalate.length}）｜锚点已死 ${deadLeases.length}｜超龄存活 ${staleAlive.length}｜文件级 ${scanned - dirLeases.length}`);
  }

  if (AS_JSON) {
    process.stdout.write(JSON.stringify({
      scanned,
      dirLeases: dirLeases.map((r) => ({ id: r.id, ws: r.ws, mode: r.mode, dirEntries: r.dirEntries, desc: r.desc, ageMin: r.ageMin, ttlMin: r.ttlMin, alive: r.alive })),
      dead: deadLeases.map((r) => ({ id: r.id, sid: r.sid, files: r.fileEntries.concat(r.dirEntries) })),
      staleAlive: staleAlive.map((r) => ({ id: r.id, ageMin: r.ageMin, ttlMin: r.ttlMin })),
      deescalate,
    }, null, 2) + '\n');
  }

  // 默认报告不拦；--strict 下存在目录级宽锁才判失败（跑稳一周再收紧）
  if (STRICT && dirLeases.length) process.exit(1);
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:'))) main();
