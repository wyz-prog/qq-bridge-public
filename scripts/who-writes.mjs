#!/usr/bin/env node
/**
 * who-writes.mjs —— 「这个脏文件是谁在写」：一次命令给证据，不靠 mtime / M 状态猜并行线。
 *
 * 背景（2026-12-18）：曾把 12-17 15:52 遗留的切分注释清理（3 个阶段文件，0 增 61 删）
 * 误判成「并行线在改」，只因为 git status 里它们是 M。查实：没有活跃租约、diff 全是注释。
 * 根修 = 把「是不是有人在写」变成可判定的事实，三份证据摆在一起：
 *   ① coord 活跃租约（真有人认领——最硬的证据）
 *   ② mtime 距现在多久（刚被写过 → 疑似在写；老 → 残留）
 *   ③ state/lease-sessions/*.json 里最后登记触达该文件的会话
 * 四档判定：clean 干净 / leased 有活跃租约 / recent 刚被写过·无租约 / orphan 无主残留。
 *
 * 用法：
 *   node scripts/who-writes.mjs <file...>     查指定文件（相对仓库或绝对路径）
 *   node scripts/who-writes.mjs               总览：把全部脏文件分四档
 *   --json 机器可读；--active-min N 刚写窗口（默认 15）；--all 总览时列全
 * 退出码：0 量到了；2 量不到（git / coord 失败，不报绿）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const COORD = process.env.COORD_BIN || path.join(os.homedir(), '.workbuddy', 'coord', 'coord.js');

/** 路径归一：反斜杠 → 斜杠、盘符小写；相对路径按仓库根补全。用于跨来源比对（git / coord / 会话登记） */
export function normKey(p) {
  let s = String(p).replace(/\\/g, '/');
  if (!path.isAbsolute(s)) s = path.resolve(ROOT, s).replace(/\\/g, '/');
  return s.replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase() + ':');
}

/** 四档判定（纯函数，便于自测） */
export function classify({ dirty, hasLease, ageMin, activeMin = 15 }) {
  if (!dirty) return 'clean';
  if (hasLease) return 'leased';
  if (Number.isFinite(ageMin) && ageMin <= activeMin) return 'recent';
  return 'orphan';
}

export const TAGS = {
  clean: '✓ 干净',
  leased: '● 有活跃租约',
  recent: '⚠ 刚被写过·无租约',
  orphan: '· 无主残留',
};

export const ADVICE = {
  clean: '没有未提交改动，可以直接动',
  leased: '有会话认领了它 —— 别动，找租约持有者协调',
  recent: '刚被写过但没人租 → 可能有人正在写：先等几分钟再跑一次，或问清再动',
  orphan: '没人租、也不是刚写的 → 不是并行线，是残留：看 diff 判断是注释残留还是真改，可接手',
};

/** 解析 `git status --porcelain` 输出 → Map<normKey, 两字码> */
export function parsePorcelain(out) {
  const map = new Map();
  for (const line of String(out).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2).trim() || '??';
    let rel = line.slice(3);
    const arrow = rel.indexOf(' -> ');
    if (arrow >= 0) rel = rel.slice(arrow + 4);
    map.set(normKey(rel), code);
  }
  return map;
}

function resolveGit() {
  for (const bin of [process.env.GIT_BIN, 'git', 'D:/Tools/Git2/cmd/git.exe', 'C:/Program Files/Git/cmd/git.exe']) {
    if (bin && spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0) return bin;
  }
  return null;
}

function loadGitStatus() {
  const git = resolveGit();
  if (!git) return { ok: false, err: 'git 不可用' };
  const r = spawnSync(git, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return { ok: false, err: `git status 失败：${(r.stderr || '').trim().slice(0, 200)}` };
  return { ok: true, map: parsePorcelain(r.stdout) };
}

function loadCoord() {
  const r = spawnSync(process.execPath, [COORD, 'status', '--json'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return { ok: false, err: `coord 不可用：${(r.stderr || r.stdout || '').trim().slice(0, 200)}` };
  try {
    const j = JSON.parse(r.stdout);
    return { ok: true, leases: j.leases || [], sessions: j.sessions || [], staleLeases: j.staleLeases || 0 };
  } catch (e) { return { ok: false, err: `coord status --json 解析失败：${e.message}` }; }
}

function loadTouches() {
  const dir = path.join(ROOT, 'state', 'lease-sessions');
  const rows = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return rows; }
  for (const n of names) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (Array.isArray(j.files) && j.files.length) rows.push({ sid: j.sid || n.replace(/\.json$/, ''), updatedAt: j.updatedAt || '', files: new Set(j.files.map(normKey)) });
    } catch { /* 单条坏了不挡总账 */ }
  }
  return rows;
}

function ageMinutes(abs) {
  try { return Math.max(0, (Date.now() - fs.statSync(abs).mtimeMs) / 60000); } catch { return null; }
}

function fmtAge(min) {
  if (min == null) return '不存在';
  if (min < 1) return '不到 1 分钟前';
  if (min < 60) return `${Math.round(min)} 分钟前`;
  if (min < 1440) return `${(min / 60).toFixed(1)} 小时前`;
  return `${(min / 1440).toFixed(1)} 天前`;
}

export function evaluate(files, env) {
  const { gitMap, coord, touches, activeMin } = env;
  return files.map((abs) => {
    const key = normKey(abs);
    const code = gitMap.get(key) || '';
    const dirty = Boolean(code);
    const lease = coord.leases.find((l) => (l.files || []).some((f) => normKey(f) === key)) || null;
    const ageMin = ageMinutes(abs);
    const verdict = classify({ dirty, hasLease: Boolean(lease), ageMin, activeMin });
    const hits = touches.filter((t) => t.files.has(key)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const lastTouch = hits[0] ? { sid: hits[0].sid, updatedAt: hits[0].updatedAt } : null;
    return {
      file: abs, rel: path.relative(ROOT, abs).replace(/\\/g, '/'), code, verdict, ageMin,
      lease: lease ? { sid: lease.sid, desc: lease.desc, ttlMin: lease.ttlMin, heartbeatAt: lease.heartbeatAt } : null,
      lastTouch,
    };
  });
}

function renderDetail(it) {
  const lines = [];
  lines.push(`${TAGS[it.verdict]}  ${it.rel}`);
  if (it.verdict === 'clean') { lines.push(`  ${ADVICE.clean}`); return lines.join('\n'); }
  const parts = [`git: ${it.code}`, `写入: ${fmtAge(it.ageMin)}`, `租约: ${it.lease ? `有（${it.lease.sid}｜${it.lease.desc}）` : '无'}`];
  lines.push(`  ${parts.join('　')}`);
  lines.push(`  判定：${ADVICE[it.verdict]}`);
  lines.push(`  最后登记触达：${it.lastTouch ? `${it.lastTouch.sid}（${String(it.lastTouch.updatedAt).slice(0, 16).replace('T', ' ')}Z）` : '无（租约会话登记里没人登记过它）'}`);
  return lines.join('\n');
}

function renderSummary(items, coord, stamp, all) {
  const by = { leased: [], recent: [], orphan: [], clean: [] };
  for (const it of items) by[it.verdict].push(it);
  const dirtyCount = items.filter((i) => i.verdict !== 'clean').length;
  const lines = [`══ 「谁在写」判定 ${stamp}（脏文件 ${dirtyCount}｜活跃租约 ${coord.leases.length}｜过期租约 ${coord.staleLeases}）══`];
  // 在线会话是「有没有别的线」的另一半证据：租约 0 + 会话里也没人在改这批文件 → 没有并行线
  const sess = coord.sessions || [];
  if (!sess.length) lines.push('在线会话（0）');
  else {
    lines.push(`在线会话（${sess.length}）：`);
    for (const s of sess) {
      const age = s.lastSeen ? Math.round((Date.now() - Date.parse(s.lastSeen)) / 60000) : null;
      lines.push(`  ${s.ws}｜${s.task || '（无任务名）'}｜${age == null ? '' : `最后心跳 ${fmtAge(age)}`}`);
    }
  }
  for (const k of ['leased', 'recent', 'orphan']) {
    const arr = by[k];
    if (!arr.length) { lines.push(`${TAGS[k]}（0）`); continue; }
    const show = k === 'orphan' && !all ? arr.slice(0, 15) : arr;
    const rest = arr.length - show.length;
    lines.push(`${TAGS[k]}（${arr.length}）`);
    for (const it of show) {
      const extra = k === 'leased' ? ` [${it.lease.sid}｜${it.lease.desc}]` : `（${fmtAge(it.ageMin)}）`;
      lines.push(`  ${it.rel}${extra}`);
    }
    if (rest > 0) lines.push(`  …另有 ${rest} 个（--all 列全）`);
  }
  return lines.join('\n');
}

function main(argv) {
  const flags = { json: false, all: false, activeMin: 15 };
  const fileArgs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--all') flags.all = true;
    else if (a === '--active-min') flags.activeMin = Number(argv[++i]) || 15;
    else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n/, '').replace(/^\/\*\*?/, '').trim()); return 0; }
    else fileArgs.push(a);
  }
  const git = loadGitStatus();
  if (!git.ok) { console.error(`[who-writes] ✗ ${git.err}`); return 2; }
  const coord = loadCoord();
  if (!coord.ok) { console.error(`[who-writes] ✗ ${coord.err}（租约台账读不到就不能判「有没有人租」，退出，不报绿）`); return 2; }
  const touches = loadTouches();
  const env = { gitMap: git.map, coord, touches, activeMin: flags.activeMin };

  // 总览：取全部脏文件；查询：按用户给的路径
  let abs;
  if (!fileArgs.length) {
    abs = [...git.map.keys()].map((k) => path.resolve(k));
  } else {
    abs = fileArgs.map((f) => {
      const a = path.resolve(process.cwd(), f);
      if (fs.existsSync(a)) return a;
      const b = path.resolve(ROOT, f);
      return fs.existsSync(b) ? b : a;
    });
  }
  const items = evaluate(abs, env);
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });

  if (flags.json) {
    const counts = {};
    for (const it of items) counts[it.verdict] = (counts[it.verdict] || 0) + 1;
    console.log(JSON.stringify({ time: new Date().toISOString(), activeMin: flags.activeMin, counts, items }, null, 2));
    return 0;
  }
  if (!fileArgs.length) {
    console.log(renderSummary(items, coord, stamp, flags.all));
  } else {
    console.log(items.map(renderDetail).join('\n'));
  }
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
