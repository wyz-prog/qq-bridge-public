#!/usr/bin/env node
/**
 * dsh-guard-deadman.mjs — 采集与家指针的「死人开关」（2026-12-14）
 *
 * 为什么要有它：体积日志、家指针、看门狗都在各自跑，但**没人检查它们有没有在跑**。
 * 三种情况现在会静默：supervisor 挂了采集就停；09:00 那条没出现也没人发现；
 * life.json 的 homeSessionId 指到一个已经被删/被搬走的目录（12-11 白屏就是这么来的）。
 *
 * 只读检查四件事：
 *   1. supervisor 心跳是否还新            → 超过 --max-sup-min（默认 90 分钟）算断
 *   2. 体积日志最后一行是否还新          → 超过 --max-guard-hours（默认 26 小时）算断
 *   3. 家指针是否指向一个真实存在的会话目录（不在 sessions、只在归档、或彻底没有）
 *   4. workspace.json 里是否登记了不存在的会话（点了打不开的那种死条目）
 * 另外核对 session-pin.json 里每个被保护的会话是否还在。
 *
 * 用法：
 *   node scripts/dsh-guard-deadman.mjs            # 人读
 *   node scripts/dsh-guard-deadman.mjs --json     # 机器读
 *   node scripts/dsh-guard-deadman.mjs --quiet    # 只在非 ok 时输出
 *   node scripts/dsh-guard-deadman.mjs --no-toast # 不弹通知（测试时用）
 * 退出码：0 ok / 1 warn / 2 critical
 */
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DSH_HOME = process.env.DSH_HOME || '/srv/\agent-data\\.dsh';
const SESSIONS = path.join(DSH_HOME, 'sessions');
const LIFE = path.join(DSH_HOME, 'worlds', 'default', 'life.json');
const WORKSPACE = path.join(DSH_HOME, 'storages', 'workspace.json');
const SUP_STATUS = path.join(ROOT, 'state', 'unified-supervisor-status.json');
const GUARD_LOG = path.join(ROOT, 'logs', 'dsh-session-size-guard.log');
const PIN_FILE = path.join(ROOT, 'state', 'session-pin.json');
const LOG = path.join(ROOT, 'logs', 'dsh-guard-deadman.log');
const STATE = path.join(ROOT, 'state', 'dsh-guard-deadman.json');
const TOAST = path.join(ROOT, 'scripts', 'notify-toast.ps1');

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const inline = process.argv.find(a => a.startsWith(name + '='));
  return inline ? inline.slice(name.length + 1) : dflt;
};
const MAX_SUP_MIN = Number(argOf('--max-sup-min', 90)) || 90;
const MAX_GUARD_HOURS = Number(argOf('--max-guard-hours', 26)) || 26;
const JSON_OUT = process.argv.includes('--json');
const QUIET = process.argv.includes('--quiet');
const NO_TOAST = process.argv.includes('--no-toast');
// 什么级别才弹通知：默认只弹 critical（家指针坏了、采集真断了）。warn 只写日志，免得每 4 小时刷一次脸。
const TOAST_MIN = argOf('--toast-min', 'critical') === 'warn' ? 'warn' : 'critical';

const FILE = 'session.v4.jsonl.zstd';
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const lastLine = (p) => {
  try {
    const lines = fs.readFileSync(p, 'utf8').trimEnd().split('\n');
    return lines[lines.length - 1] || null;
  } catch { return null; }
};
const hoursAgo = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? (Date.now() - t) / 3600e3 : null;
};
const minsAgo = (ms) => (Number.isFinite(ms) ? (Date.now() - ms) / 60e3 : null);

/** 一次扫描把「会话目录名 → 路径」建成索引（最多 3 层），后面所有查找都走它，避免逐个 id 全盘重扫 */
function buildIndex(root) {
  const map = new Map();
  const walk = (dir, depth) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (!it.isDirectory()) continue;
      const full = path.join(dir, it.name);
      try { if (fs.existsSync(path.join(full, FILE))) { if (!map.has(it.name)) map.set(it.name, full); continue; } } catch { /* ignore */ }
      if (depth < 3) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return map;
}
function archiveIndex() {
  const map = new Map();
  try {
    for (const n of fs.readdirSync(DSH_HOME)) {
      if (!/^(?:_archive-sessions|sessions-archive)/.test(n)) continue;
      for (const [k, v] of buildIndex(path.join(DSH_HOME, n))) if (!map.has(k)) map.set(k, v);
    }
  } catch { /* ignore */ }
  return map;
}
const LIVE = buildIndex(SESSIONS);

const problems = [];
const push = (level, code, msg) => problems.push({ level, code, msg });

// 1) supervisor 心跳
const sup = readJson(SUP_STATUS);
// supervisor 只在心跳那一拍才写 heartbeat，平时 writeStatus 只有 updatedAt —— 两者取到哪个用哪个，别误报「没有心跳」
const supBeat = sup ? (Number.isFinite(sup.heartbeat) ? sup.heartbeat : sup.updatedAt) : null;
const supAge = Number.isFinite(supBeat) ? minsAgo(supBeat) : null;
if (!sup) push('warn', 'sup-status-missing', 'state/unified-supervisor-status.json 不存在或读不了，看门狗状态未知');
else if (supAge === null) push('warn', 'sup-heartbeat-missing', '状态文件里既没有 heartbeat 也没有 updatedAt');
else if (supAge > MAX_SUP_MIN) push('critical', 'sup-heartbeat-stale', `supervisor 心跳 ${Math.round(supAge)} 分钟没更新（线 ${MAX_SUP_MIN}）——采集与 09:00 定点都会停`);

// 2) 体积日志新鲜度
const guardLine = lastLine(GUARD_LOG);
const guardAgeH = guardLine ? hoursAgo(guardLine.slice(0, 24)) : null;
if (!guardLine) push('critical', 'guard-log-empty', '体积日志一行都没有，采集从没跑过');
else if (guardAgeH === null) push('warn', 'guard-log-unparsable', `体积日志最后一行无法解析时间：${guardLine.slice(0, 60)}`);
else if (guardAgeH > MAX_GUARD_HOURS) push('critical', 'guard-sample-stale', `体积日志 ${guardAgeH.toFixed(1)} 小时没有新行（线 ${MAX_GUARD_HOURS}h）——今天那条采样大概率没跑`);

// 3) 家指针
const life = readJson(LIFE);
const homeId = typeof life?.homeSessionId === 'string' ? life.homeSessionId : null;
const ARCH = homeId && !LIVE.has(homeId) ? archiveIndex() : new Map();
let homeWhere = null;
if (!homeId) push('warn', 'home-unset', 'life.json 没有 homeSessionId，她下次唤醒会自己新建一个家');
else if (LIVE.has(homeId)) homeWhere = 'sessions';
else if (ARCH.has(homeId)) {
  homeWhere = 'archive';
  push('critical', 'home-archived', `家会话被搬进了归档：${ARCH.get(homeId)} —— 启动会重建家，旧对话从侧边栏消失`);
} else {
  homeWhere = 'missing';
  push('critical', 'home-missing', `homeSessionId=${homeId} 在 sessions 和归档里都找不到 —— 下次启动会重建家（12-11 白屏同款）`);
}

// 4) 登记死条目
// 只认真正的 DSH 会话 id：`session-<uuid>` 或不带前缀的 `<uuid>`。
// 桥接/IM 那条（形如 im:weixin_xxx:dm:xxx）不是 DSH 会话目录，不该被当死条目 —— 2026-12-14 修过一次误报。
const looksLikeSessionId = (id) => /^session-[0-9a-f]{8}-/i.test(id) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id);
const ws = readJson(WORKSPACE);
let deadEntries = 0;
let foreignEntries = 0;
const deadSample = [];
if (ws?.tables?.workspaces) {
  for (const [wsId, w] of Object.entries(ws.tables.workspaces)) {
    for (const id of (w?.sessionIds || [])) {
      if (!looksLikeSessionId(id)) { foreignEntries++; continue; }
      if (!LIVE.has(id)) {
        deadEntries++;
        if (deadSample.length < 5) deadSample.push(`${w?.title || wsId}:${id}`);
      }
    }
  }
  if (deadEntries) push('warn', 'registry-dead', `workspace.json 里 ${deadEntries} 个登记指向不存在的会话目录（${deadSample.join(', ')}）——侧边栏点了会打不开`);
}

// 5) 被保护的会话还在不在
const pins = readJson(PIN_FILE)?.pinned || [];
const pinMissing = [];
for (const id of pins) {
  if (LIVE.has(id)) continue;
  const arch = ARCH.size ? ARCH : archiveIndex();
  if (!arch.has(id)) pinMissing.push(id);
}
if (pinMissing.length) push('warn', 'pin-missing', `保护名单里 ${pinMissing.length} 个会话已经不存在了：${pinMissing.join(', ')}`);

// 汇总
const level = problems.some(p => p.level === 'critical') ? 'critical'
  : problems.length ? 'warn' : 'ok';
const verdict = level === 'ok'
  ? '采集在跑、家指针有效、登记没有死条目。'
  : problems.map(p => p.msg).join('；');

const report = {
  at: new Date().toISOString(),
  level,
  supervisorHeartbeatMinutes: supAge === null ? null : +supAge.toFixed(1),
  maxSupervisorMinutes: MAX_SUP_MIN,
  guardLastLineHours: guardAgeH === null ? null : +guardAgeH.toFixed(1),
  maxGuardHours: MAX_GUARD_HOURS,
  homeSessionId: homeId,
  homeFoundIn: homeWhere,
  deadRegistryEntries: deadEntries,
  foreignRegistryEntries: foreignEntries,
  pinnedCount: pins.length,
  pinnedMissing: pinMissing,
  problems,
  verdict,
};

try {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, `${report.at} ${level} sup=${report.supervisorHeartbeatMinutes ?? '-'}min guard=${report.guardLastLineHours ?? '-'}h home=${homeWhere ?? '-'} dead=${deadEntries} :: ${verdict}\n`, 'utf8');
  fs.writeFileSync(STATE, JSON.stringify(report, null, 2), 'utf8');
} catch { /* 写日志失败不影响结论 */ }

if (JSON_OUT) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
else if (!QUIET || level !== 'ok') {
  console.log(`采集死人开关  ${report.at}`);
  console.log(`  supervisor 心跳：${report.supervisorHeartbeatMinutes ?? '-'} 分钟前（线 ${MAX_SUP_MIN}）`);
  console.log(`  体积采样：${report.guardLastLineHours ?? '-'} 小时前（线 ${MAX_GUARD_HOURS}h）`);
  console.log(`  家会话：${homeId ?? '未设置'} → ${homeWhere ?? '缺失'}`);
  console.log(`  登记死条目：${deadEntries} 个；保护名单 ${pins.length} 个，缺失 ${pinMissing.length} 个`);
  console.log(`  结论：${verdict}`);
}

// 非 ok 时弹一次通知（同一结论 6 小时内不重复弹，避免每小时刷脸）
if (level !== 'ok' && !NO_TOAST && (level === 'critical' || TOAST_MIN === 'warn')) {
  let last = null;
  try { last = JSON.parse(fs.readFileSync(STATE.replace('dsh-guard-deadman.json', 'dsh-guard-deadman-last-toast.json'), 'utf8')); } catch { /* 首次 */ }
  const sameKey = last && last.key === level + verdict;
  const within = last && (Date.now() - Date.parse(last.at)) < 6 * 3600e3;
  if (!sameKey || !within) {
    try {
      const p = spawn(EXE('powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', TOAST, '-Title', `DSH 采集自查 ${level}`, '-Text', verdict], { detached: true, stdio: 'ignore', windowsHide: true });
      p.unref();
      fs.writeFileSync(STATE.replace('dsh-guard-deadman.json', 'dsh-guard-deadman-last-toast.json'), JSON.stringify({ at: new Date().toISOString(), key: level + verdict }), 'utf8');
    } catch { /* 弹窗失败不影响退出码 */ }
  }
}

process.exit(level === 'ok' ? 0 : level === 'warn' ? 1 : 2);
