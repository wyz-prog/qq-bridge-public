#!/usr/bin/env node
/**
 * lease-prune.mjs — 租约僵尸清理，独立命令 + 可复用模块（2026-12-12 抽出）
 *
 * 判死口径（社区）：
 *   · 锁的 owner 必须记「pid + 进程启动时间」，只记 pid 会被 PID 复用骗过；
 *   · 只凭"心跳超时"不回收——休眠的会话也会超时，误杀比晚清贵（CVE-2026-112935 同款教训）。
 * 因此：
 *   默认（fail-closed）：只清「锚点进程已死 / 启动时间对不上」的租约；
 *   --max-age N：心跳超过 N 分钟但锚点还活着的，只报告不回收；
 *   --older-than N：操作员显式通道，心跳早于 N 分钟的一律按年龄清（含无会话记录的旧数据），
 *                   同 sid 的新租约按 id 精确剔除，不误伤。
 *
 * 用法：
 *   node scripts/lease-prune.mjs [--dry-run] [--max-age 90] [--older-than 60] [--json]
 *   import { pruneLeases } from './lease-prune.mjs';
 *   const r = pruneLeases({ root, dryRun: true, releaseFn: (sid) => ... });
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readSession, anchorAlive } from './session-identity.mjs';

const DEFAULT_LEDGER = () => process.env.COORD_LEASES || path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json');
const COORD = () => process.env.COORD_CLI || path.join(os.homedir(), '.workbuddy', 'coord', 'coord.js');

/** 默认释放动作：coord release --owner <sid>（按 desc/sid 子串匹配，精确到那条租约）。 */
export function releaseByOwner(sid) {
  return spawnSync(process.execPath, [COORD(), 'release', '--owner', sid], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, NO_COLOR: '1' },
  });
}

/**
 * @param {object} o
 * @param {string} [o.root]        仓库根（读 state/lease-sessions）
 * @param {string} [o.ledgerPath]  台账路径（默认 $COORD_LEASES 或 ~/.workbuddy/coord/leases.json）
 * @param {boolean} [o.dryRun]
 * @param {number} [o.maxAge]      心跳超 N 分钟只报告（不回收）
 * @param {number} [o.olderThan]   操作员通道：心跳 ≥ N 分钟按年龄判死
 * @param {Function} [o.releaseFn] 释放动作，默认 releaseByOwner
 * @param {Function} [o.out]       输出接收器，默认 console.log
 * @param {number} [o.now]         便于测试注入时间
 */
export function pruneLeases(o = {}) {
  const root = o.root || process.cwd();
  const ledgerPath = o.ledgerPath || DEFAULT_LEDGER();
  const dryRun = Boolean(o.dryRun);
  const maxAge = Number(o.maxAge) || 0;
  const olderThan = Number(o.olderThan) || 0;
  const releaseFn = o.releaseFn || releaseByOwner;
  const say = o.out || ((s) => console.log(s));
  const now = Number(o.now) || Date.now();

  let ledger = { leases: [] };
  try { ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')); } catch { /* 没台账 = 没僵尸 */ }
  const leases = Array.isArray(ledger.leases) ? ledger.leases : [];

  const dead = [];
  const rows = [];
  let reported = 0;
  for (const l of leases) {
    const sid = String(l.sid || (String(l.desc || '').match(/#sid=([^\s]+)/) || [])[1] || '');
    const ageMin = Math.round((now - Date.parse(l.heartbeatAt || l.acquiredAt || 0)) / 60000);
    const byAge = Boolean(olderThan && ageMin >= olderThan);
    let why = '';
    let isDead = byAge;
    if (byAge) why = `操作员指定 --older-than ${olderThan} 分钟，本条心跳 ${ageMin} 分钟`;
    else if (!sid) why = '台账无 sid（旧租约）→ 不自动清，需要时 --owner <持有者> 手工解';
    else {
      const rec = readSession(root, sid);
      if (!rec) why = `有 sid 但本机无会话记录（别的机器/旧数据）→ 心跳 ${ageMin} 分钟，不自动清`;
      else if (!anchorAlive(rec)) { isDead = true; why = `锚点进程 ${rec.anchorPid} 已不在（启动时间/存活判定）`; }
      else why = `锚点 ${rec.anchorPid} 存活，心跳 ${ageMin} 分钟`;
    }
    if (!isDead && maxAge && ageMin > maxAge) { why += `；超过 ${maxAge} 分钟但锚点还在 → 只报告`; reported++; }
    const row = { id: l.id, sid, ws: l.ws, desc: l.desc, files: l.files || [], ageMin, why, dead: isDead, byAge };
    rows.push(row);
    if (isDead) dead.push(row);
    else say(`  · 保留 [${l.ws}] ${String(l.desc || '').slice(0, 40)} —— ${why}`);
  }

  if (!dead.length) {
    say(`✓ 没有可机械判死的租约（${reported} 条超龄但持有者仍活着，按社区口径不回收）`);
    return { scanned: leases.length, rows, dead, released: 0, reported, dryRun };
  }

  let released = 0;
  for (const d of dead) {
    say(`  ✗ 判死 ${d.sid || '(无 sid)'}：[${String(d.desc || '').slice(0, 40)}] ${d.why}（${d.files.length} 个文件）`);
    if (dryRun || d.byAge) continue;
    const r = releaseFn(d.sid);
    if (r && r.status === 0) released++;
    say(`      → release --owner ${d.sid} exit=${r ? r.status : '?'}`);
  }

  // 年龄通道：按 id 精确剔除（同 sid 的新租约保留），先备份台账
  const aged = dead.filter((d) => d.byAge && d.id);
  if (!dryRun && aged.length) {
    try {
      const bak = path.join(os.tmpdir(), `leases.bak-${Date.now()}.json`);
      fs.copyFileSync(ledgerPath, bak);
      const ids = new Set(aged.map((d) => d.id));
      const next = { ...ledger, leases: leases.filter((l) => !ids.has(l.id)) };
      fs.writeFileSync(ledgerPath, JSON.stringify(next, null, 1), 'utf8');
      released += aged.length;
      say(`      → 按 id 从台账剔除 ${aged.length} 条（同 sid 的新租约保留），备份在 ${bak}`);
    } catch (e) {
      say(`      ! 台账写回失败：${e.message}`);
    }
  }
  say(dryRun ? `（--dry-run：以上 ${dead.length} 条可清）` : `✓ 已清 ${dead.length} 条僵尸租约`);
  return { scanned: leases.length, rows, dead, released, reported, dryRun };
}

function main() {
  const argv = process.argv.slice(2);
  const num = (k) => { const i = argv.indexOf(k); return i >= 0 ? Number(argv[i + 1]) || 0 : 0; };
  const str = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] || '' : ''; };
  const o = {
    root: str('--root') || process.cwd(),
    ledgerPath: str('--ledger') || undefined,
    dryRun: argv.includes('--dry-run'),
    maxAge: num('--max-age'),
    olderThan: num('--older-than'),
    out: argv.includes('--json') ? () => {} : undefined,
  };
  const r = pruneLeases(o);
  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify({
      scanned: r.scanned, released: r.released, reported: r.reported, dryRun: r.dryRun,
      dead: r.dead.map((d) => ({ id: d.id, sid: d.sid, ws: d.ws, desc: d.desc, files: d.files, ageMin: d.ageMin, why: d.why, byAge: d.byAge })),
    }, null, 2) + '\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:'))) main();
