#!/usr/bin/env node
// daemon-host.mjs —— 一个宿主进程，托管多个"各自管各自"的守护（worker 线程形态）
//
// 设计意图：
//   原来每个守护是一个独立 node 进程，各付一份进程底座与 conhost。
//   这里用 1 个宿主 + N 个 worker：每个守护仍是独立文件、独立堆、独立故障，
//   崩了只重启它自己，宿主不受影响。
//
// 两条"自动并入"通道（2026-12-14 加）：
//   1) 注册表 /srv/qq-bridge\daemons.json —— 明确列出 script 路径，适合脚本在别处的（如 kb 目录）
//   2) 投放目录 /srv/qq-bridge\daemons\*.mjs —— 只要把脚本丢进来，宿主 10 秒内自动接管
//      · 想传参数：脚本前 3 行写注释 `// @args: --interval 60000`
//      · 想临时停用：文件名前加 `_`，或改成 .mjs.disabled
//   两条通道都是热生效：改注册表 / 增删文件 / touch state/daemon-host.reload，宿主下一轮自动对齐。
//
// 用法：
//   node scripts/daemon-host.mjs             常驻
//   node scripts/daemon-host.mjs --list      看"应托管"清单（注册表 + 投放目录）
//   node scripts/daemon-host.mjs --status    看运行状态
//   node scripts/daemon-host.mjs --selftest  纯函数自检
//
// 约定：worker 退出码 9 = 已有实例在跑（锁冲突），不重拉（与本仓守护家族一致）。
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const STATE = path.join(ROOT, 'state');
const LOGS = path.join(ROOT, 'logs');
const SHIM = path.join(HERE, 'daemon-worker-shim.mjs');
const LOCK = path.join(STATE, 'daemon-host.lock');
const STATUS = path.join(STATE, 'daemon-host-status.json');
const LOG = path.join(LOGS, 'daemon-host.log');
const REGISTRY = path.join(ROOT, 'daemons.json');
const AUTO_DIR = path.join(ROOT, 'daemons');
const RELOAD_STAMP = path.join(STATE, 'daemon-host.reload');

const BACKOFF_MIN_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;
const STATUS_EVERY_MS = 10_000;
const RECONCILE_EVERY_MS = 10_000;
const GAVEUP_RETRY_MS = 5 * 60_000;

/* ── 纯函数（可自检） ─────────────────────────────────────────────── */
export function nextBackoff(cur, code) {
  if (code === 9) return 0;
  const base = cur > 0 ? cur * 2 : BACKOFF_MIN_MS;
  return Math.min(base, BACKOFF_MAX_MS);
}

export function exitDisposition(code) {
  return code === 9 ? 'stop' : 'restart';
}

export function specKey(script, args = []) {
  return `${script}\u0000${args.join('\u0000')}`;
}

export function parseArgsHint(head) {
  const m = /@args:\s*([^\r\n*]+)/.exec(head || '');
  if (!m) return [];
  return m[1].trim().split(/\s+/).filter(Boolean);
}

/* ── 基础设施 ────────────────────────────────────────────────────── */
function ts() { return new Date().toISOString().replace('T', ' ').slice(0, 19); }
function log(line) {
  try { fs.appendFileSync(LOG, `[${ts()}] ${line}\n`, 'utf8'); } catch {}
}
function ensureDirs() {
  for (const d of [STATE, LOGS, AUTO_DIR]) { try { fs.mkdirSync(d, { recursive: true }); } catch {} }
}
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

function acquireLock() {
  try {
    const raw = fs.readFileSync(LOCK, 'utf8').trim();
    const pid = Number(raw.split(/\s+/)[0]);
    if (pid && pid !== process.pid && pidAlive(pid)) return { ok: false, pid };
    log(`陈旧锁（pid=${pid || '?'} 已死），清理后重抢`);
  } catch {}
  fs.writeFileSync(LOCK, `${process.pid} ${new Date().toISOString()}`, 'utf8');
  return { ok: true };
}
function releaseLock() {
  try {
    const raw = fs.readFileSync(LOCK, 'utf8').trim();
    if (Number(raw.split(/\s+/)[0]) === process.pid) fs.unlinkSync(LOCK);
  } catch {}
}

/* ── 应托管清单：注册表 + 投放目录 ────────────────────────────────── */
function loadFromRegistry() {
  const out = [];
  let raw = '';
  try { raw = fs.readFileSync(REGISTRY, 'utf8'); } catch { return out; }
  let j;
  try { j = JSON.parse(raw); } catch (e) { log(`注册表 JSON 解析失败：${e.message}`); return out; }
  const list = Array.isArray(j) ? j : (Array.isArray(j && j.daemons) ? j.daemons : []);
  for (const d of list) {
    if (!d || !d.name || !d.script) continue;
    if (d.enabled === false) continue;
    out.push({ name: String(d.name), script: String(d.script), args: Array.isArray(d.args) ? d.args.map(String) : [], source: 'registry' });
  }
  return out;
}

function loadFromAutoDir() {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(AUTO_DIR); } catch { return out; }
  for (const f of files) {
    if (!f.endsWith('.mjs')) continue;
    if (f.startsWith('_')) continue;
    const full = path.join(AUTO_DIR, f);
    const name = f.slice(0, -4);
    let head = '';
    try { head = fs.readFileSync(full, 'utf8').slice(0, 1024); } catch { continue; }
    out.push({ name, script: full, args: parseArgsHint(head), source: 'auto-dir' });
  }
  return out;
}

function loadDesired() {
  const map = new Map();
  for (const d of [...loadFromRegistry(), ...loadFromAutoDir()]) {
    if (map.has(d.name)) { log(`清单重名，忽略后者：${d.name}（保留 ${map.get(d.name).source}）`); continue; }
    d.key = specKey(d.script, d.args);
    map.set(d.name, d);
  }
  return map;
}

/* ── 托管表 ──────────────────────────────────────────────────────── */
const table = new Map();
let stopping = false;
const globalStartedAt = new Date().toISOString();

function writeStatus() {
  const out = {
    hostPid: process.pid,
    startedAt: globalStartedAt,
    updatedAt: new Date().toISOString(),
    rssMB: +(process.memoryUsage().rss / 1048576).toFixed(1),
    workers: {},
  };
  for (const [name, r] of table) {
    out.workers[name] = {
      source: r.source, state: r.state, starts: r.starts, restarts: r.restarts,
      lastStartAt: r.lastStartAt || '', lastExitCode: r.lastExitCode ?? null,
      lastExitAt: r.lastExitAt || '', backoffMs: r.backoffMs, lastError: r.lastError || '',
    };
  }
  try { fs.writeFileSync(STATUS, JSON.stringify(out, null, 2), 'utf8'); } catch {}
}

function startWorker(rec) {
  if (stopping || rec.removed) return;
  rec.state = 'starting';
  rec.starts++;
  rec.lastStartAt = new Date().toISOString();
  rec.gaveUpAt = 0;
  if (rec.restartTimer) { clearTimeout(rec.restartTimer); rec.restartTimer = null; }

  let w;
  try {
    w = new Worker(pathToFileURL(SHIM), {
      workerData: { name: rec.name, script: rec.script, args: rec.args, logDir: LOGS },
    });
  } catch (e) {
    rec.state = 'failed';
    rec.lastError = String((e && e.message) || e);
    log(`[${rec.name}] 起 worker 失败：${rec.lastError}`);
    scheduleRestart(rec);
    return;
  }
  rec.worker = w;
  rec.state = 'running';
  log(`[${rec.name}] 启动 worker（第 ${rec.starts} 次，来源 ${rec.source}）`);

  w.on('error', (e) => {
    rec.lastError = String((e && e.message) || e);
    log(`[${rec.name}] worker 报错：${rec.lastError}`);
  });

  w.on('exit', (code) => {
    rec.lastExitCode = code;
    rec.lastExitAt = new Date().toISOString();
    rec.worker = null;
    if (rec.removed) { rec.state = 'removed'; table.delete(rec.name); writeStatus(); return; }
    if (stopping) { rec.state = 'stopped'; writeStatus(); return; }
    if (exitDisposition(code) === 'stop') {
      rec.state = 'gave-up(exit9)';
      rec.gaveUpAt = Date.now();
      log(`[${rec.name}] exit ${code} = 已有实例在跑，不再重拉（5 分钟后重试一次）`);
      writeStatus();
      return;
    }
    rec.state = 'exited';
    log(`[${rec.name}] 退出 code=${code}，准备重拉`);
    scheduleRestart(rec);
  });

  writeStatus();
}

function scheduleRestart(rec) {
  if (stopping || rec.removed) return;
  rec.backoffMs = nextBackoff(rec.backoffMs, rec.lastExitCode);
  if (rec.backoffMs === 0) { rec.state = 'stopped(exit9)'; writeStatus(); return; }
  rec.restarts++;
  rec.state = 'waiting-restart';
  if (rec.restartTimer) clearTimeout(rec.restartTimer);
  rec.restartTimer = setTimeout(() => { if (!stopping) startWorker(rec); }, rec.backoffMs);
  writeStatus();
}

function stopWorker(rec, why) {
  rec.removed = true;
  if (rec.restartTimer) { clearTimeout(rec.restartTimer); rec.restartTimer = null; }
  log(`[${rec.name}] 停止（${why}）`);
  try { rec.worker && rec.worker.terminate(); } catch {}
  if (!rec.worker) { table.delete(rec.name); }
  writeStatus();
}

/* ── 对齐：让运行态 = 清单 ───────────────────────────────────────── */
function reconcile(initial = false) {
  const desired = loadDesired();

  for (const [name, d] of desired) {
    const rec = table.get(name);
    if (!rec) {
      const rec2 = {
        name, script: d.script, args: d.args, source: d.source, key: d.key,
        state: 'pending', starts: 0, restarts: 0, backoffMs: 0,
        lastExitCode: null, lastStartAt: '', lastExitAt: '', lastError: '',
        worker: null, restartTimer: null, removed: false, gaveUpAt: 0,
      };
      table.set(name, rec2);
      log(`[${name}] 新纳入托管（来源 ${d.source}）`);
      startWorker(rec2);
      continue;
    }
    if (rec.key !== d.key) {
      log(`[${name}] 配置变了，重启：${rec.key.replace(/\u0000/g, ' ')} -> ${d.key.replace(/\u0000/g, ' ')}`);
      rec.removed = true;
      if (rec.restartTimer) { clearTimeout(rec.restartTimer); rec.restartTimer = null; }
      try { rec.worker && rec.worker.terminate(); } catch {}
      table.delete(name);
      const fresh = {
        name, script: d.script, args: d.args, source: d.source, key: d.key,
        state: 'pending', starts: 0, restarts: 0, backoffMs: 0,
        lastExitCode: null, lastStartAt: '', lastExitAt: '', lastError: '',
        worker: null, restartTimer: null, removed: false, gaveUpAt: 0,
      };
      table.set(name, fresh);
      setTimeout(() => startWorker(fresh), 800);
      continue;
    }
    // 因锁冲突放弃过：每 5 分钟给一次机会
    if (rec.state === 'gave-up(exit9)' && rec.gaveUpAt && Date.now() - rec.gaveUpAt > GAVEUP_RETRY_MS) {
      log(`[${rec.name}] 锁冲突已过 5 分钟，重试一次`);
      rec.gaveUpAt = 0;
      startWorker(rec);
    }
  }

  for (const [name, rec] of [...table]) {
    if (!desired.has(name) && !rec.removed) stopWorker(rec, '已从清单移除');
  }

  if (initial) log(`对齐完成：清单 ${desired.size} 个，运行 ${[...table.values()].filter((r) => r.state === 'running').length} 个`);
}

function stopAll() {
  stopping = true;
  for (const rec of table.values()) {
    if (rec.restartTimer) clearTimeout(rec.restartTimer);
    try { rec.worker && rec.worker.terminate(); } catch {}
  }
  log('宿主退出，已停止全部 worker');
  writeStatus();
  releaseLock();
}

/* ── CLI ────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);

if (argv.includes('--selftest')) {
  const cases = [[0, 1, 2000], [2000, 1, 4000], [40000, 1, 60000], [60000, 1, 60000], [5000, 9, 0]];
  let pass = 0;
  for (const [cur, code, want] of cases) {
    const got = nextBackoff(cur, code);
    const ok = got === want;
    if (ok) pass++;
    console.log(`${ok ? 'PASS' : 'FAIL'} nextBackoff(${cur},${code}) = ${got} (want ${want})`);
  }
  const d1 = exitDisposition(9), d2 = exitDisposition(1);
  console.log(`${d1 === 'stop' ? 'PASS' : 'FAIL'} exit9 -> ${d1}`);
  console.log(`${d2 === 'restart' ? 'PASS' : 'FAIL'} exit1 -> ${d2}`);
  pass += (d1 === 'stop') + (d2 === 'restart');
  const same = specKey('a.mjs', ['x']) === specKey('a.mjs', ['x']);
  const diff = specKey('a.mjs', ['x']) !== specKey('a.mjs', ['y']);
  console.log(`${same && diff ? 'PASS' : 'FAIL'} specKey 变更检测`);
  pass += same && diff ? 1 : 0;
  const h1 = parseArgsHint('// @args: --interval 60000 --quiet\n').join(' ');
  const h2 = parseArgsHint('no hint here').length;
  console.log(`${h1 === '--interval 60000 --quiet' && h2 === 0 ? 'PASS' : 'FAIL'} parseArgsHint`);
  pass += h1 === '--interval 60000 --quiet' && h2 === 0 ? 1 : 0;
  const total = cases.length + 4;
  console.log(`selftest ${pass}/${total}`);
  process.exit(pass === total ? 0 : 1);
}

if (argv.includes('--list')) {
  const d = loadDesired();
  console.log(JSON.stringify([...d.values()].map((x) => ({ name: x.name, script: x.script, args: x.args, source: x.source })), null, 2));
  process.exit(0);
}

if (argv.includes('--status')) {
  try { console.log(fs.readFileSync(STATUS, 'utf8')); } catch { console.log('{"error":"还没有状态文件"}'); }
  process.exit(0);
}

/* ── 主流程 ──────────────────────────────────────────────────────── */
ensureDirs();
try {
  const raw = fs.readFileSync(LOG, 'utf8');
  if (raw.length > 2 * 1024 * 1024) fs.renameSync(LOG, LOG.replace(/\.log$/, '.1.log'));
} catch {}

const lock = acquireLock();
if (!lock.ok) {
  console.log(`已有 daemon-host 实例在跑（pid=${lock.pid}），本实例退出`);
  process.exit(9);
}

log(`daemon-host 启动 pid=${process.pid}；清单来源：${REGISTRY} + ${AUTO_DIR}\\*.mjs`);
try { process.chdir(ROOT); } catch {}

reconcile(true);

// 清单热生效：每 10s 对齐一次（注册表内容、投放目录、reload 戳任一变化都会体现在结果里）
let lastStamp = '';
try { lastStamp = String(fs.statSync(RELOAD_STAMP).mtimeMs); } catch {}
setInterval(() => {
  let stamp = '';
  try { stamp = String(fs.statSync(RELOAD_STAMP).mtimeMs); } catch {}
  const forced = stamp && stamp !== lastStamp;
  if (forced) { lastStamp = stamp; log('收到 reload 戳，立即对齐'); }
  reconcile(forced);
}, RECONCILE_EVERY_MS).unref?.();

setInterval(writeStatus, STATUS_EVERY_MS).unref?.();
process.on('SIGINT', () => { stopAll(); process.exit(0); });
process.on('SIGTERM', () => { stopAll(); process.exit(0); });
process.on('exit', () => { try { releaseLock(); } catch {} });
