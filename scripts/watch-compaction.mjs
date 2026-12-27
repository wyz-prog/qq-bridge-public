// watch-compaction.mjs — 夜间盯压缩：会话体积快照 + 掉体积就解压取证
// 由 Windows 计划任务每 15 分钟跑一次（DSH-Compaction-Watch），明早汇总后删任务。
// 输出：state/compaction-watch/{snapshot.json, ticks.jsonl, events.jsonl}
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SESSIONS = '/srv/\agent-data\\.dsh\\sessions';
const STATE_DIR = '/srv/\qq-bridge\\state\\compaction-watch';
const SNAP = path.join(STATE_DIR, 'snapshot.json');
const TICKS = path.join(STATE_DIR, 'ticks.jsonl');
const EVENTS = path.join(STATE_DIR, 'events.jsonl');
const SEVENZIP = 'C:\\Program Files\\7-Zip\\7z.exe';
const DROP_RATIO = 0.8; // 体积掉到原来的 80% 以下 → 视为压缩候选
const MIN_KB = 150;     // 太小的会话不参与判定

function ts() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function scan() {
  const out = {};
  if (!fs.existsSync(SESSIONS)) return out;
  for (const ws of fs.readdirSync(SESSIONS)) {
    const wsDir = path.join(SESSIONS, ws);
    let ent;
    try { ent = fs.readdirSync(wsDir); } catch { continue; }
    for (const s of ent) {
      if (!s.startsWith('session-')) continue;
      const f = path.join(wsDir, s, 'session.v4.jsonl.zstd');
      try {
        const st = fs.statSync(f);
        out[`${ws}/${s}`] = { kb: Math.round(st.size / 1024), mtime: st.mtime.toISOString(), file: f };
      } catch { /* 文件不存在就跳过 */ }
    }
  }
  return out;
}

// 解到临时目录，找压缩痕迹；多帧 zstd 只有 7z 能整段解（node zlib 只解第一帧）
function forensics(file) {
  const tmp = path.join(STATE_DIR, `tmp-${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });
  const zst = path.join(tmp, 'payload.zst');
  let text = '';
  try {
    fs.copyFileSync(file, zst);
    execFileSync(SEVENZIP, ['x', '-y', `-o${tmp}`, zst], { stdio: 'ignore', timeout: 120000 });
    const name = fs.readdirSync(tmp).find(n => n.endsWith('.jsonl'));
    if (name) text = fs.readFileSync(path.join(tmp, name), 'utf8');
  } catch { /* 解压失败就只留体积证据 */ }
  const lines = text.split(/\r?\n/).filter(l =>
    l.includes('compaction') || l.includes('compact-checkpoint') || l.includes('CompactBoundary'));
  const pick = (arr, n, fromEnd) => (fromEnd ? arr.slice(-n) : arr.slice(0, n)).map(l => l.slice(0, 500));
  const result = {
    matched: lines.length,
    decompressedChars: text.length,
    head: pick(lines, 4, false),
    tail: pick(lines, 3, true),
  };
  fs.rmSync(tmp, { recursive: true, force: true });
  return result;
}

function dshAlive() {
  try {
    const out = execFileSync(EXE('tasklist'), ['/FI', 'IMAGENAME eq DeepSeek Harness.exe'], { encoding: 'utf8', windowsHide: true });
    return out.includes('DeepSeek Harness.exe');
  } catch { return false; }
}

const snap = scan();
const prev = fs.existsSync(SNAP) ? JSON.parse(fs.readFileSync(SNAP, 'utf8')) : null;
const events = [];
if (prev) {
  for (const [key, cur] of Object.entries(snap)) {
    const old = prev[key];
    if (!old || old.kb < MIN_KB) continue;
    if (cur.kb <= old.kb * DROP_RATIO) {
      events.push({ t: ts(), kind: 'size-drop', session: key, beforeKB: old.kb, afterKB: cur.kb, ...forensics(cur.file) });
    }
  }
}

fs.mkdirSync(STATE_DIR, { recursive: true });
const alive = dshAlive();
const totalKB = Object.values(snap).reduce((a, v) => a + v.kb, 0);
fs.appendFileSync(TICKS, JSON.stringify({ t: ts(), sessions: Object.keys(snap).length, totalKB, dshAlive: alive, events: events.length }) + '\n');
for (const e of events) fs.appendFileSync(EVENTS, JSON.stringify(e) + '\n');
fs.writeFileSync(SNAP, JSON.stringify(snap, null, 1));

const head = `[watch-compaction] ${ts()} sessions=${Object.keys(snap).length} totalKB=${totalKB} dsh=${alive ? 'alive' : 'DOWN'}`;
if (!events.length) {
  console.log(`${head} 无压缩迹象${prev ? '' : '（本次是基线快照）'}`);
} else {
  for (const e of events) {
    console.log(`${head} ❗压缩候选 ${e.session} ${e.beforeKB}KB→${e.afterKB}KB 命中${e.matched}条 解压${e.decompressedChars}字`);
  }
}