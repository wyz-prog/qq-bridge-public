// 桌面用量采样（2026-12-14）：一次一条 state/pc-usage.jsonl，长期看老大把时间花在
// 哪些进程、哪些钟点；--summary 出人能直接读的周报。只采集进程名/空闲/CPU，不读窗口内容。
// 用法：
//   node scripts/pc-usage-sample.mjs                 # 采一条追加
//   node scripts/pc-usage-sample.mjs --loop --interval=300   # 每 300s 采一条
//   node scripts/pc-usage-sample.mjs --summary       # 近 7 天 Top10 + 按小时分布
//   node scripts/pc-usage-sample.mjs --write-summary # 把摘要落成 state/pc-usage-summary.json（给提示词读）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleForeground, classifyDesktop } from '../src/autonomous/autonomous-foreground-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STATE_DIR = path.join(ROOT, 'state');
const FILE = path.join(STATE_DIR, 'pc-usage.jsonl');
const ROTATED = FILE + '.1';
const MAX_BYTES = 20 * 1024 * 1024; // 20MB 自动滚一份 .1
const SUMMARY_DAYS = 7;

const argv = process.argv.slice(2);
const wantLoop = argv.includes('--loop');
const wantSummary = argv.includes('--summary');
const wantWriteSummary = argv.includes('--write-summary');
const intervalArg = (argv.find((a) => a.startsWith('--interval=')) || '').split('=')[1];
const intervalMs = Math.max(15_000, Number(intervalArg) || 300_000);

function baseName(p) {
  return String(p || '').toLowerCase().split(/[\\/]/).pop().replace(/\.exe$/, '');
}

// 与 autonomous-resource.mjs 同一套两次差采样；Atomics.wait 阻塞窗口，不忙等。
function sampleCpu(ms = 220) {
  const busyOf = (cpus) => cpus.reduce((a, c) => {
    const t = Object.values(c.times).reduce((x, y) => x + y, 0);
    return { idle: a.idle + c.times.idle, total: a.total + t };
  }, { idle: 0, total: 0 });
  const a = busyOf(os.cpus());
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const b = busyOf(os.cpus());
  const total = b.total - a.total;
  const idle = b.idle - a.idle;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 1000) / 10));
}

function ensureRotated() {
  try {
    const st = fs.statSync(FILE);
    if (st.size > MAX_BYTES) {
      try { fs.unlinkSync(ROTATED); } catch { /* 旧滚动件不存在 */ }
      fs.renameSync(FILE, ROTATED);
    }
  } catch { /* 文件不存在，直接新建 */ }
}

function appendLine(obj) {
  ensureRotated();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.appendFileSync(FILE, JSON.stringify(obj) + '\n', 'utf8');
}

function oneSample(now = Date.now()) {
  const cpuPct = sampleCpu();
  const fg = sampleForeground();
  const cls = fg.ok ? classifyDesktop(fg) : { class: 'unknown', idleMs: null };
  return {
    ts: now,
    process: fg.ok ? baseName(fg.process) : '',
    class: cls.class,
    idleMs: fg.ok ? fg.idleMs : null,
    cpuPct
  };
}

function readLines() {
  try {
    return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
  } catch { return []; }
}

function summarize(now = Date.now()) {
  const cutoff = now - SUMMARY_DAYS * 24 * 3600 * 1000;
  const rows = [];
  for (const line of readLines()) {
    try {
      const r = JSON.parse(line);
      if (Number.isFinite(Number(r.ts)) && r.ts >= cutoff) rows.push(r);
    } catch { /* 坏行跳过 */ }
  }
  if (!rows.length) {
    console.log(`近 ${SUMMARY_DAYS} 天没有 pc-usage 样本（${path.relative(ROOT, FILE)} 为空或不存在）。`);
    return;
  }
  // 相邻样本中位间隔 → 把“条数”折算成“活跃分钟”，不假设固定 interval。
  const ts = rows.map((r) => r.ts).sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < ts.length; i++) gaps.push(ts[i] - ts[i - 1]);
  gaps.sort((a, b) => a - b);
  const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : intervalMs;
  const minutesPerSample = medianGap / 60000;

  const byProc = new Map();
  const byHour = new Array(24).fill(0);
  const byHourActive = new Array(24).fill(0);
  for (const r of rows) {
    const key = r.process || '(无窗口)';
    const e = byProc.get(key) || { samples: 0, minutes: 0, classes: new Set() };
    e.samples += 1;
    e.minutes += minutesPerSample;
    if (r.class) e.classes.add(r.class);
    byProc.set(key, e);
    const h = new Date(r.ts).getHours();
    byHour[h] += 1;
    // 活跃 = 空闲低于 2 分钟（人还在用，不是屏幕亮着没人）。
    if (Number.isFinite(Number(r.idleMs)) && Number(r.idleMs) < 120000) byHourActive[h] += 1;
  }

  const top = [...byProc.entries()]
    .sort((a, b) => b[1].minutes - a[1].minutes)
    .slice(0, 10);

  const spanHrs = ((ts[ts.length - 1] - ts[0]) / 3600000).toFixed(1);
  console.log(`桌面用量近 ${SUMMARY_DAYS} 天：${rows.length} 条样本，覆盖约 ${spanHrs} 小时（按中位间隔 ${(medianGap / 1000).toFixed(0)}s 折算）`);
  console.log('');
  console.log('■ 进程 Top10（活跃分钟）');
  top.forEach(([name, e], i) => {
    const cls = [...e.classes].join('/') || '-';
    console.log(`  ${String(i + 1).padStart(2)}. ${name.padEnd(28)} ${e.minutes.toFixed(1)} 分钟（${e.samples} 条，${cls}）`);
  });
  console.log('');
  console.log('■ 按小时分布（0-23 点，样本条数）');
  const max = Math.max(...byHour, 1);
  for (let h = 0; h < 24; h++) {
    const n = byHour[h];
    const bar = '█'.repeat(Math.round((n / max) * 20));
    console.log(`  ${String(h).padStart(2, '0')}时 ${bar} ${n}`);
  }

  // 落一份机器可读的摘要：她的提示词要按"这个点他在不在"说话，
  // 只能读这份 JSON，不能读上面那堆给人看的 stdout。
  const hours = {};
  for (let h = 0; h < 24; h++) hours[String(h)] = { samples: byHour[h], active: byHourActive[h] };
  return {
    at: now,
    days: SUMMARY_DAYS,
    samples: rows.length,
    medianGapSec: Math.round(medianGap / 1000),
    spanHrs: Number(spanHrs),
    top: top.map(([name, e]) => ({ process: name, minutes: Number(e.minutes.toFixed(1)), samples: e.samples })),
    hours
  };
}

if (wantSummary) {
  summarize();
} else if (wantWriteSummary) {
  const out = summarize();
  if (out) {
    const finalPath = path.join(ROOT, 'state', 'pc-usage-summary.json');
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    fs.writeFileSync(finalPath, JSON.stringify(out, null, 2), 'utf8');
    console.log(`摘要已落盘：${path.relative(ROOT, finalPath)}`);
  }
} else if (wantLoop) {
  console.log(`pc-usage 采样循环启动，间隔 ${Math.round(intervalMs / 1000)}s，Ctrl+C 停止`);
  const tick = () => {
    try { appendLine(oneSample()); } catch (e) { console.error('采样失败（下一轮继续）：' + String(e?.message || e)); }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  const stop = () => { clearInterval(timer); console.log('pc-usage 采样已停止'); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else {
  const row = oneSample();
  appendLine(row);
  console.log(JSON.stringify(row, null, 2));
}
