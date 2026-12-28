// T8 资源采样器：采 CPU/电池/前台真实信号 → 用同一份 classifyResource 判定 → 可选落快照。
// 不写审计；降频只影响体验层节拍与重动作排队，审计照常。
// 2026-12-14：前台采集失败 fail-soft（写 {ok:false}，不抛错、不顶替 CPU/电池的 fail-closed）。
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyResource, buildResourceView } from '../src/autonomous/autonomous-resource-lib.js';
import { sampleForeground, classifyDesktop } from '../src/autonomous/autonomous-foreground-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const wantWrite = argv.includes('--write');
const dry = argv.includes('--dry');
const demo = (argv.find((a) => a.startsWith('--demo=')) || '').split('=')[1];

function sampleCpu(ms = 220) {
  const busyOf = (cpus) => cpus.reduce((a, c) => {
    const t = Object.values(c.times).reduce((x, y) => x + y, 0);
    return { idle: a.idle + c.times.idle, total: a.total + t };
  }, { idle: 0, total: 0 });
  const a = busyOf(os.cpus());
  // 用 Atomics.wait 阻塞取样窗口，不用忙等：忙等会把采样器自己算进忙比
  //（单核占满，多核机上约 +12.5%），足以让 15% 阈值在空载机器上被自己顶穿。
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const b = busyOf(os.cpus());
  const total = b.total - a.total;
  const idle = b.idle - a.idle;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 1000) / 10));
}

function sampleBattery() {
  if (process.platform !== 'win32') {
    try {
      const base = '/sys/class/power_supply';
      const names = fs.readdirSync(base).filter((n) => /^BAT/i.test(n));
      if (!names.length) return { onBattery: false, level: 100 };
      const status = fs.readFileSync(path.join(base, names[0], 'status'), 'utf8').trim().toLowerCase();
      const cap = Number(fs.readFileSync(path.join(base, names[0], 'capacity'), 'utf8').trim());
      return { onBattery: status === 'discharging', level: Number.isFinite(cap) ? cap : null };
    } catch { return null; }
  }
  // Win32_Battery: BatteryStatus 1/4/5 = 放电，2/3/6..9 = 接电；查不到视为台式机接市电。
  try {
    const ps = "Get-CimInstance Win32_Battery | Select-Object -First 1 BatteryStatus,EstimatedChargeRemaining | ConvertTo-Json -Compress";
    const out = execFileSync(EXE('powershell'), ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 6000, windowsHide: true }).trim();
    if (!out) return { onBattery: false, level: 100 };
    const j = JSON.parse(out);
    const st = Number(j.BatteryStatus);
    return {
      onBattery: [1, 4, 5].includes(st),
      level: Number.isFinite(Number(j.EstimatedChargeRemaining)) ? Number(j.EstimatedChargeRemaining) : null
    };
  } catch { return null; }
}

function cfg() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); }
  catch { return {}; }
}

let signals;
if (demo) {
  const DEMO = {
    NORMAL: { battery: { onBattery: false, level: 90 }, cpuPct: 8 },
    ON_BATTERY: { battery: { onBattery: true, level: 62 }, cpuPct: 8 },
    HIGH_LOAD: { battery: { onBattery: false, level: 90 }, cpuPct: 42 },
    SIGNAL_MISSING: { battery: null, cpuPct: null },
    FOREGROUND: { battery: { onBattery: false, level: 90 }, cpuPct: 8, foregroundInput: true }
  };
  signals = DEMO[demo];
  if (!signals) { console.error('未知 demo：' + demo); process.exit(2); }
} else if (dry) {
  signals = { battery: { onBattery: false, level: 88 }, cpuPct: 12 };
} else {
  signals = { battery: sampleBattery(), cpuPct: sampleCpu() };
  // 前台采集：成功就分类进快照；失败写 {ok:false}，绝不抛错，
  // 也不因为缺 python 把整机顶替成 SIGNAL_MISSING（fail-closed 只属于 CPU/电池信号）。
  // 2026-12-25：一次采不到就重试一次。scheduler 每 30 分钟才跳一次，
  // 单次 python 冷启动抖一下就整天写成 ok:false，她的「【这台电脑现在】」就退化成
  // 「不知道老大在不在」——失败要自己救一次，不能把偶发抖动留成常驻事实。
  // 2026-12-25 审查建议 521e823：收成「最多两次」的循环。原来写成
  // `let fg = sample(); if (!fg.ok) fg = sample();` —— 重试逻辑没毛病，但第二次的 reason 直接
  // 盖掉第一次，事后分不清「抖一下」还是「python 两次都没起」，而这条快照会被写进
  // resource.json 当成那半小时的常驻事实。现在两次的 reason 都留，失败时拼成一条。
  const fgTries = [];
  let fg = { ok: false, reason: '未采集' };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    fg = sampleForeground();
    if (fg.ok) break;
    fgTries.push(String(fg.reason ?? 'unknown'));
  }
  if (!fg.ok && fgTries.length > 1) {
    fg = { ...fg, reason: `连续 ${fgTries.length} 次采集都失败：${fgTries.join(' / ')}` };
  }
  // 2026-12-14：分类器只管判"这是什么场合"，进程名/空闲毫秒/时间戳得从原始信号带过来——
  // 只写分类结果的话，快照里 process 是 null，提示词就只能说"老大在用电脑"，
  // 说不出"老大在打游戏"，那份分寸感等于丢了。
  signals.foreground = fg.ok
    ? {
      ...classifyDesktop(fg),
      ok: true,
      process: fg.process,
      title: fg.title,
      idleMs: fg.idleMs,
      locked: fg.locked === true,
      fullscreen: fg.fullscreen === true,
      at: fg.at
    }
    : { ok: false, reason: fg.reason, idleMs: fg.idleMs, locked: fg.locked, at: fg.at };
}

const at = Date.now();
const resource = classifyResource({ signals, cfg: cfg(), at });
const view = buildResourceView(resource);

if (wantWrite) {
  // 与 bridge.js 的 STATE_DIR = <root>/state 对齐，readResourceSnapshot 从同一处读。
  const dir = path.join(ROOT, 'state');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'resource.json'), JSON.stringify(resource, null, 2), 'utf8');
}

console.log(JSON.stringify({
  sampled: !demo && !dry,
  demo: demo || null,
  state: view.state,
  label: view.label,
  reason: view.reason,
  paused: view.paused,
  throttle: view.throttle,
  deferHeavy: view.deferHeavy,
  auditEvent: view.auditEvent,
  battery: view.battery,
  cpuPct: view.cpuPct,
  foreground: view.foreground,
  tickMs: view.tickMs,
  consoleRefreshMs: view.consoleRefreshMs,
  enabled: resource.enabled,
  written: wantWrite
}, null, 2));
