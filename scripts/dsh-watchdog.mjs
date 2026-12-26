// DSH 阻塞 / 崩溃观测 watchdog（M6.1）
// 纯记录，不自动拉起。每 10 秒增量读 boot-timeline.log，
// 命中「主线程阻塞 > 8000ms」或「boot-timeline disposed」就落现场到 logs/watchdog/。
//
// 为什么不用 schtasks 每分钟拉一次：阻塞是秒级事件，60 秒采样会漏。
// 为什么不用它自动重启：第一版先把"真崩"和"用户手动关"分开，看清楚再给自愈。

import { openSync, readSync, closeSync, statSync, existsSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LOG = '/srv/\agent-data\\.dsh\\logs\\boot-timeline.log';
const OUT = '/srv/\agent-data\\.dsh\\logs\\watchdog';
const THRESHOLD_MS = 8000;
const INTERVAL_MS = 10000;
const TAIL_BYTES = 96 * 1024; // 现场：约最后 200 行

if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true });

function pad(n) { return String(n).padStart(2, '0'); }
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function nowStamp() {
  const d = new Date();
  return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

let offset = 0;
try { offset = statSync(LOG).size; } catch { offset = 0; } // 启动时从末尾开始，不回溯历史

function readNew() {
  let st;
  try { st = statSync(LOG); } catch { return ''; }
  if (st.size < offset) offset = 0;               // 日志被轮转/清空
  if (st.size === offset) return '';
  const fd = openSync(LOG, 'r');
  try {
    const len = st.size - offset;
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, offset);
    offset = st.size;
    return buf.toString('utf8');
  } finally { closeSync(fd); }
}

function readTail() {
  try {
    const st = statSync(LOG);
    const start = Math.max(0, st.size - TAIL_BYTES);
    const fd = openSync(LOG, 'r');
    try {
      const buf = Buffer.alloc(st.size - start);
      readSync(fd, buf, 0, buf.length, start);
      // 起始可能切在半行，丢掉第一行
      const txt = buf.toString('utf8');
      return txt.split('\n').slice(1);
    } finally { closeSync(fd); }
  } catch { return []; }
}

function record(kind, detail, extra = {}) {
  const ts = new Date().toISOString();
  const row = { ts, local: nowStamp(), kind, ...detail, ...extra };
  appendFileSync(join(OUT, `${today()}.jsonl`), JSON.stringify(row) + '\n', 'utf8');
  const scene = join(OUT, `${kind}-${Date.now()}.log`);
  writeFileSync(scene, `# ${kind} @ ${row.local}\n# ${JSON.stringify(detail)}\n\n` + readTail().join('\n'), 'utf8');
  console.log(`[watchdog] ${row.local} ${kind} ${JSON.stringify(detail)} -> ${scene}`);
}

// 去重：同一 pid 同一次高峰只记一条（阻塞行会连续刷很多条）
let lastBlockKey = '';

function scan(chunk) {
  for (const line of chunk.split('\n')) {
    if (!line.trim()) continue;

    const block = line.match(/\[\+\s*(\d+)ms\]\[pid (\d+)\].*主线程阻塞 (\d+)ms/);
    if (block) {
      const ms = Number(block[3]);
      if (ms > THRESHOLD_MS) {
        const pid = block[2];
        const key = `${pid}:${Math.floor(Number(block[1]) / 30000)}`; // 30 秒窗口内同 pid 只记一次
        if (key !== lastBlockKey) {
          lastBlockKey = key;
          record('block', { pid, elapsedMs: Number(block[1]), blockMs: ms, raw: line.trim() });
        }
      }
      continue;
    }

    if (/=== boot-timeline disposed/.test(line)) {
      record('disposed', { raw: line.trim() });
      lastName = '';
    }
  }
}

let lastName = '';
console.log(`[watchdog] 启动：${LOG}，阈值 ${THRESHOLD_MS}ms，间隔 ${INTERVAL_MS / 1000}s，输出 ${OUT}`);

setInterval(() => {
  try {
    const chunk = readNew();
    if (chunk) scan(chunk);
  } catch (e) {
    console.error('[watchdog] 读取失败', e.message);
  }
}, INTERVAL_MS);

// 心跳：每小时一条，证明它还活着
setInterval(() => {
  appendFileSync(join(OUT, `${today()}.jsonl`), JSON.stringify({ local: nowStamp(), kind: 'alive' }) + '\n', 'utf8');
}, 3600 * 1000);