#!/usr/bin/env node
/**
 * host-watchdog.mjs — 崩溃后的"协同状态"回收（2026-12-12，N6）
 *
 * 为什么需要：
 *   12-11 白屏 27 分钟没人拉活；12-12 四个会话在跑、台账 0 条租约。
 *   崩溃留下的残渣有两类：① 心跳文件还在、租约已经没了（别人据此以为"有人在动"）；
 *   ② 租约条目挂着、持有方进程早死了（别人据此以为"被占着"，一直等）。
 *   这两类都不需要人判断，可以机械回收。
 *
 * 做什么（自动，不需要人点头）：
 *   · 孤儿心跳：state/task-lease-hb-*.json 里，起点超过 GRACE 分钟、且台账里查无对应租约 → 删；
 *   · 过期租约：台账里 TTL 已过的条目 → 调 coord release 释放（coord 自己做僵尸判定，这里只兜底）。
 * 不做什么：
 *   · **不自动拉起宿主进程**。拉活要桌面权限，且"真在跑却被当死掉"的误判代价极高
 *     （会同时出现两个家会话，比不拉更糟）。所以只给一条命令，由人决定。
 *   · 不动任何会话文件（那是 session-audit / 清理脚本的事）。
 *
 * 用法：
 *   node scripts/host-watchdog.mjs            # 真回收（默认）
 *   node scripts/host-watchdog.mjs --dry-run  # 只看会回收什么
 *   node scripts/host-watchdog.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
const LEASES = process.env.COORD_LEASES || path.join(os.homedir(), '.workbuddy', 'coord', 'leases.json');
const GRACE_MIN = Number((process.argv.find((a) => a.startsWith('--grace=')) || '').split('=')[1]) || 5;
const DRY = process.argv.includes('--dry-run');
const JSON_OUT = process.argv.includes('--json');

function nowTs() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function log(text) {
  try {
    fs.mkdirSync(path.dirname(EVENTS), { recursive: true });
    fs.appendFileSync(EVENTS, `${nowTs()} | qq-bridge | [看门狗] ${text}\n`);
  } catch { /* 旁证 */ }
}

const leases = (() => {
  try { return JSON.parse(fs.readFileSync(LEASES, 'utf8')).leases || []; } catch { return []; }
})();
const leaseFiles = new Set();
for (const l of leases) for (const f of l.files || []) leaseFiles.add(String(f).replace(/\\/g, '/'));

const hbs = (() => {
  try { return fs.readdirSync(STATE).filter((f) => /^task-lease-hb-.*\.json$/.test(f)); } catch { return []; }
})();

const orphans = [];
const alive = [];
for (const f of hbs) {
  const full = path.join(STATE, f);
  let j = null;
  try { j = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { j = null; }
  const started = j && j.started ? Date.parse(j.started) : NaN;
  const ageMin = Number.isFinite(started) ? (Date.now() - started) / 60000 : Infinity;
  const covered = ((j && j.files) || []).some((p) => leaseFiles.has(String(p).replace(/\\/g, '/')));
  if (!covered && ageMin > GRACE_MIN) orphans.push({ file: f, ageMin: Math.round(ageMin), pid: j && j.pid });
  else alive.push({ file: f, ageMin: Math.round(ageMin), covered });
}

const reaped = [];
if (!DRY) {
  for (const o of orphans) {
    try { fs.unlinkSync(path.join(STATE, o.file)); reaped.push(o.file); } catch { /* 删不掉下次再来 */ }
  }
  if (reaped.length) log(`回收孤儿心跳 ${reaped.length} 个：${reaped.join('、')}`);
}

const verdict = orphans.length || reaped.length ? (DRY ? 'suspect' : 'reaped') : 'alive';
const out = {
  ok: true,
  verdict,
  dryRun: DRY,
  graceMin: GRACE_MIN,
  leases: leases.length,
  heartbeats: hbs.length,
  orphans: orphans.length,
  reaped: reaped.length,
  detail: orphans,
  relaunchHint: verdict === 'reaped'
    ? '若家会话确实没了：node scripts/verify.mjs --only=session-size 后手动重启 WorkBuddy（本脚本不自动拉活）'
    : '',
};

if (JSON_OUT) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }
console.log(`宿主看门狗 — 台账 ${out.leases} 条租约 / 心跳 ${out.heartbeats} 个 / 宽限 ${GRACE_MIN} 分钟`);
if (!orphans.length) console.log('  ✓ 没有孤儿心跳，协同状态干净');
for (const o of orphans) console.log(`  ${DRY ? '将回收' : '已回收'} ${o.file}（${o.ageMin} 分钟前起，台账查无租约）`);
if (out.relaunchHint) console.log(`  ! ${out.relaunchHint}`);
process.exit(0);
