#!/usr/bin/env node
/**
 * health-watch.mjs — 独立健康哨兵（2026-11-24 新增，不改任何现有守护）
 *
 * 解决两个问题：
 *   1) 9 个守护、日志散在 state/*.log，坏了只能等「消息不回了」才发现；
 *   2) 静默故障：进程还在但卡死，或端口没人听，没有任何告警。
 *
 * 做法（全部增量、可回滚）：
 *   - 不侵入现有守护：靠外部观测（进程命令行 / 端口 / 日志 mtime）判断；
 *   - 告警进控制台「杂项管家 · 守护健康」（2026-11-27 起不再弹 Windows 通知）：
 *     只写 state/health/latest.json，控制台轮询展示；自愈后 level 回 OK，条目自动消失；
 *   - 事件落 state/health/events.jsonl，人看 state/health/ALERTS.md，
 *     故障现场把对应日志尾部 60 行存进 state/health/incidents/；
 *   - 自带单实例锁，可与 boot-all 一起开机拉起，不会重复。
 *
 * 用法：
 *   node scripts/health-watch.mjs              # 单次体检（默认），退出码 0=全好 1=有问题
 *   node scripts/health-watch.mjs --json       # 机读
 *   node scripts/health-watch.mjs --serve      # 常驻，每 60s 一轮
 *   node scripts/health-watch.mjs --detach     # 隐藏后台拉起 --serve 后立即退出
 *   node scripts/health-watch.mjs --logs [名]  # 日志索引 + 各日志尾部
 *
 * 级别：
 *   CRIT=进程不在 / 端口不听              → 进控制台体检面板（同目标 30 分钟记一次 ALERTS.md）
 *   WARN=日志超过 staleMin 没更新          → 进控制台体检面板（自愈自动消失）
 *   CRIT=日志超过 2×staleMin 没更新（卡死）→ 进控制台体检面板
 */
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEALTH = path.join(ROOT, 'state', 'health');
const EVENTS = path.join(HEALTH, 'events.jsonl');
const ALERTS = path.join(HEALTH, 'ALERTS.md');
const WATCH_LOG = path.join(HEALTH, 'watch.log');
const LOCK = path.join(HEALTH, 'watch.lock');
const CONFIG = process.env.HEALTH_WATCH_CONFIG || path.join(HEALTH, 'watch-config.json');
const INCIDENTS = path.join(HEALTH, 'incidents');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argOf = (f) => { const a = argv.find((x) => x.startsWith(f + '=')); return a ? a.slice(f.length + 1) : null; };

/* 默认监护目标：只列「应当常驻」的；DSH 本身按用户要求不纳入（可能被人为关闭） */
const DEFAULTS = {
  _note: '改这里即可增删监护项；staleMin 只对配了 log 的目标生效，log 路径相对 /srv/\qq-bridge',
  intervalSec: 60,
  targets: [
    { name: 'bridge',            process: 'src\\bridge.js',            port: 3100, log: 'state/bridge-stdout.log',  staleMin: 20 },
    { name: 'snowluma',          process: 'snowluma\\index.mjs',       port: 3001, log: 'state/snowluma-child.log', staleMin: 60 },
    { name: 'cdp-guard',         process: 'cdp-guard.js',              port: 9222, log: null, staleMin: 0 },
    { name: 'dsh-guard',         process: 'dsh-guard.mjs',             port: 0,    log: 'state/dsh-guard.log',     staleMin: 30 },
    { name: 'wake-guard',        process: 'wake-guard.mjs',            port: 0,    log: 'state/wake-guard.log',    staleMin: 30 },
    { name: 'config-guard',      process: 'config-guard.mjs',          port: 0,    log: 'state/config-guard.log',  staleMin: 0 },
    { name: 'port-watchdog',     process: 'dsh-port-watchdog.mjs',     port: 0,    log: 'state/watchdog.log',      staleMin: 30 },
    { name: 'edge-watchdog',     process: 'edge-watchdog.js',          port: 0,    log: null, staleMin: 0 },
    { name: 'rules-watch',       process: 'rules-watch.mjs',           port: 0,    log: null, staleMin: 0 },
    { name: 'gptsovits-watchdog',process: 'gptsovits-watchdog.mjs',    port: 0,    log: null, staleMin: 0 },
  ],
};

function ensureDirs() {
  for (const d of [HEALTH, INCIDENTS]) fs.mkdirSync(d, { recursive: true });
}
function nowLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function logLine(msg) {
  try { fs.appendFileSync(WATCH_LOG, `[${nowLocal()}] ${msg}\n`); } catch {}
}
function loadConfig() {
  if (!fs.existsSync(CONFIG)) {
    fs.writeFileSync(CONFIG, JSON.stringify(DEFAULTS, null, 2), 'utf8');
    return DEFAULTS;
  }
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    if (!Array.isArray(c.targets) || !c.targets.length) return DEFAULTS;
    return { intervalSec: c.intervalSec || 60, targets: c.targets };
  } catch (e) {
    logLine(`watch-config.json 解析失败，用内置默认：${e.message}`);
    return DEFAULTS;
  }
}

/* ── 观测 ───────────────────────────────────────────── */
function psNodeProcesses() {
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | "
    + "Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
  const enc = Buffer.from(ps, 'utf16le').toString('base64');
  const r = spawnSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], {
    windowsHide: true, encoding: 'utf8', timeout: 20000,
  });
  if (r.status !== 0 || !r.stdout) return [];
  try {
    const j = JSON.parse(r.stdout.trim());
    return Array.isArray(j) ? j : [j];
  } catch { return []; }
}
function checkPort(port, timeout = 800) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (ok) => { clearTimeout(t); s.destroy(); resolve(ok); };
    const t = setTimeout(() => done(false), timeout);
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
function fileAgeSec(p) {
  try { return Math.round((Date.now() - fs.statSync(p).mtimeMs) / 1000); } catch { return null; }
}
function tailLines(p, n = 60) {
  try {
    const st = fs.statSync(p);
    const len = Math.min(st.size, 64 * 1024);
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return buf.toString('utf8').split(/\r?\n/).slice(-n).join('\n');
  } catch { return ''; }
}

/* ── 告警渠道：控制台体检面板（2026-11-27 起停用 Windows 系统通知）──────
 * 面板读 state/health/latest.json（接口 /api/console/health-alerts），
 * 自愈后 level 回 OK，条目自动消失；这里不再调用任何系统弹窗。 */
function alertMarkdown(level, name, reason, detail) {
  const entry = `\n## ${nowLocal()} · ${level} · ${name}\n- 原因：${reason}\n- 现场：${detail}\n`;
  try { fs.appendFileSync(ALERTS, entry); } catch {}
}
function event(obj) {
  try { fs.appendFileSync(EVENTS, JSON.stringify({ ts: nowLocal(), ...obj }) + '\n'); } catch {}
}
function incidentSnapshot(name, logAbs) {
  if (!logAbs) return null;
  const body = tailLines(logAbs, 60);
  if (!body) return null;
  const stamp = nowLocal().replace(/[-: ]/g, '').slice(0, 14);
  const out = path.join(INCIDENTS, `${stamp}-${name}.log`);
  try { fs.writeFileSync(out, body, 'utf8'); return out; } catch { return null; }
}

/* ── 主检查 ─────────────────────────────────────────── */
async function checkOnce(cfg) {
  const procs = psNodeProcesses();
  const results = [];
  for (const t of cfg.targets) {
    const r = { name: t.name, level: 'OK', reasons: [], pid: null, port: t.port || null, logAgeSec: null, logAbs: null };
    const hit = t.process ? procs.find((p) => (p.CommandLine || '').includes(t.process)) : null;
    if (t.process && !hit) {
      r.level = 'CRIT';
      r.reasons.push(`进程不在（匹配 ${t.process}）`);
    } else if (hit) {
      r.pid = hit.ProcessId;
    }
    if (t.port) {
      const up = await checkPort(t.port);
      if (!up) { r.level = 'CRIT'; r.reasons.push(`端口 ${t.port} 无人监听`); }
    }
    if (t.log) {
      const abs = path.join(ROOT, t.log);
      r.logAbs = abs;
      r.logAgeSec = fileAgeSec(abs);
      if (r.logAgeSec === null) {
        r.reasons.push(`日志不存在：${t.log}`);
      } else if (t.staleMin > 0) {
        const mins = Math.round(r.logAgeSec / 60);
        if (r.logAgeSec > t.staleMin * 60 * 2) {
          r.level = 'CRIT';
          r.reasons.push(`日志 ${mins} 分钟无更新（疑似卡死）`);
        } else if (r.logAgeSec > t.staleMin * 60) {
          if (r.level === 'OK') r.level = 'WARN';
          r.reasons.push(`日志 ${mins} 分钟无更新`);
        }
      }
    }
    results.push(r);
  }
  return results;
}

function printTable(results) {
  const icon = { OK: '✅', WARN: '⚠️ ', CRIT: '❌' };
  const rows = results.map((r) => {
    const age = r.logAgeSec === null ? '—' : `${Math.round(r.logAgeSec / 60)}m`;
    return `${icon[r.level]} ${r.name.padEnd(18)} pid=${String(r.pid ?? '—').padEnd(7)} port=${String(r.port || '—').padEnd(5)} logAge=${age.padEnd(4)} ${r.reasons.join('；')}`;
  });
  console.log(rows.join('\n'));
}

/* ── 告警状态机 ─────────────────────────────────────── */
const statePath = path.join(HEALTH, 'latest.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return { targets: {} }; }
}
function saveState(s) {
  try { fs.writeFileSync(statePath, JSON.stringify({ ...s, savedAt: Date.now() }, null, 2), 'utf8'); } catch {}
}
async function serve(cfg) {
  ensureDirs();
  const s = loadState();
  let first = true;
  const tick = async () => {
    let results;
    try { results = await checkOnce(cfg); } catch (e) { logLine(`check 失败：${e.message}`); return; }
    for (const r of results) {
      const prev = s.targets[r.name] || { level: 'OK', lastAlertAt: 0 };
      const now = Date.now();
      const changed = prev.level !== r.level;
      const detail = `pid=${r.pid ?? '—'} port=${r.port ?? '—'} logAge=${r.logAgeSec === null ? '—' : Math.round(r.logAgeSec / 60) + 'm'}`;
      if (r.level === 'CRIT') {
        const cool = now - (prev.lastAlertAt || 0) > 30 * 60 * 1000;
        if (changed || cool) {
          const inc = incidentSnapshot(r.name, r.logAbs);
          alertMarkdown('CRIT', r.name, r.reasons.join('；'), detail + (inc ? `；日志尾部=${inc}` : ''));
          event({ target: r.name, level: 'CRIT', reasons: r.reasons, detail, incident: inc });
          logLine(`alert CRIT: ${r.name} | ${r.reasons.join('；')} | ${detail}`);
          prev.lastAlertAt = now;
        }
      } else if (changed && prev.level === 'CRIT') {
        alertMarkdown('OK', r.name, '已恢复', detail);
        event({ target: r.name, level: 'OK', reasons: ['恢复'], detail });
        logLine(`recovered: ${r.name} | ${detail}`);
      } else if (r.level === 'WARN' && changed) {
        alertMarkdown('WARN', r.name, r.reasons.join('；'), detail);
        event({ target: r.name, level: 'WARN', reasons: r.reasons, detail });
      }
      // since=当前级别从什么时候开始：控制台用它显示「自 xx 起」，自愈后 level 回 OK 即从面板消失
      s.targets[r.name] = {
        level: r.level,
        reasons: r.reasons,
        lastAlertAt: prev.lastAlertAt || 0,
        since: changed ? nowLocal() : (prev.since || nowLocal()),
        at: nowLocal(),
        detail,
      };
    }
    saveState(s);
    if (first) { logLine('health-watch 启动'); printTable(results); first = false; }
  };
  // 单 setTimeout 串联（不用 setInterval）：上一轮 checkOnce 跑完再排下一轮。
  // checkOnce 要探多个 target、单次可达 20s，原本 setInterval 在 tick 未结束时会重叠堆积。
  // 2026-12-13：与 config-guard / dsh-port-watchdog 的循环口径统一（社区"干完再排下一次"模式）。
  const loop = async () => {
    await tick();
    setTimeout(loop, (cfg.intervalSec || 60) * 1000);
  };
  await loop();
}

/* ── 单实例锁 ───────────────────────────────────────── */
function alreadyRunning() {
  try {
    const j = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    if (!j.pid) return false;
    process.kill(j.pid, 0);
    return true;
  } catch { return false; }
}
function writeLock() {
  try { fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: nowLocal() }), 'utf8'); } catch {}
}

/* ── 日志索引 ───────────────────────────────────────── */
function logsCommand(cfg) {
  const filter = argOf('--logs');
  for (const t of cfg.targets) {
    if (!t.log) continue;
    if (filter && t.name !== filter) continue;
    const abs = path.join(ROOT, t.log);
    const age = fileAgeSec(abs);
    console.log(`\n===== ${t.name}  ${t.log}  ${age === null ? '（不存在）' : Math.round(age / 60) + ' 分钟前更新'} =====`);
    if (age !== null) console.log(tailLines(abs, 8));
  }
}

/* ── 入口 ───────────────────────────────────────────── */
ensureDirs();
const cfg = loadConfig();

if (has('--logs') || argOf('--logs')) {
  logsCommand(cfg);
  process.exit(0);
}
if (has('--test-alert')) {
  // 2026-11-27：通道从 Windows 通知改成控制台体检面板，自检只验证落盘链路
  alertMarkdown('TEST', 'health-watch', '自检', '控制台体检面板通道');
  event({ target: 'health-watch', level: 'TEST', reasons: ['自检'], detail: 'console-panel' });
  console.log('CONSOLE_ALERT_OK');
  process.exit(0);
}
if (has('--detach')) {
  if (alreadyRunning()) { console.log('health-watch 已在运行，跳过'); process.exit(0); }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve'], {
    detached: true, windowsHide: true, stdio: 'ignore', cwd: ROOT,
  });
  child.unref();
  console.log(`已隐藏拉起 health-watch（pid ${child.pid}）`);
  process.exit(0);
}
if (has('--serve')) {
  if (alreadyRunning()) { console.log('health-watch 已在运行，跳过'); process.exit(9); }
  writeLock();
  await serve(cfg);
} else {
  const results = await checkOnce(cfg);
  if (has('--alert')) {
    for (const r of results) {
      if (r.level !== 'CRIT') continue;
      const detail = `pid=${r.pid ?? '—'} port=${r.port ?? '—'} logAge=${r.logAgeSec === null ? '—' : Math.round(r.logAgeSec / 60) + 'm'}`;
      const inc = incidentSnapshot(r.name, r.logAbs);
      alertMarkdown('CRIT', r.name, r.reasons.join('；'), detail + (inc ? `；日志尾部=${inc}` : ''));
      event({ target: r.name, level: 'CRIT', reasons: r.reasons, detail, incident: inc });
      logLine(`alert CRIT: ${r.name} | ${r.reasons.join('；')} | ${detail}`);
    }
  }
  if (has('--json')) console.log(JSON.stringify(results, null, 2));
  else printTable(results);
  process.exit(results.some((r) => r.level !== 'OK') ? 1 : 0);
}
