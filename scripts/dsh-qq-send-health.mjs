// QQ 收发健康巡检（2026-12-13）
// 只读：扫 qq-activity.log 尾部，统计"来了多少、发出去多少、发失败多少"，写一行 + state/qq-send-health.json。
// 用途：回答"她怎么没回我 / 是不是没发出去"。判据只给事实，不自动告警、不改任何状态。

import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/qq-bridge';
const ACT = path.join(ROOT, 'state', 'qq-activity.log');
const OUT = path.join(ROOT, 'state', 'qq-send-health.json');
const TAIL_LINES = 800;

function tailLines(file, n) {
  try {
    const buf = fs.readFileSync(file, 'utf8');
    const lines = buf.split(/\r?\n/).filter(Boolean);
    return lines.slice(-n);
  } catch {
    return null;
  }
}

const lines = tailLines(ACT, TAIL_LINES);
if (!lines) {
  console.log('【收发现场】qq-activity.log 读不到，跳过');
  process.exit(0);
}

const stamp = /^\[(\d{2}):(\d{2}):(\d{2})\]/;
let inCount = 0, sentOk = 0, sentFail = 0, partial = 0;
let lastIn = null, lastOut = null;

for (const line of lines) {
  const m = stamp.exec(line);
  if (!m) continue;
  const t = `${m[1]}:${m[2]}:${m[3]}`;
  if (line.includes('消息已入未读')) { inCount++; lastIn = t; continue; }
  const s = /工具统一发送：成功\s*(\d+)\/(\d+)\s*条/.exec(line);
  if (s) {
    const ok = Number(s[1]), all = Number(s[2]);
    sentOk += ok;
    if (ok < all) { sentFail += all - ok; partial++; }
    lastOut = t;
    continue;
  }
  if (/发送失败|投递失败/.test(line)) { sentFail++; lastOut = t; }
}

const now = new Date();
const toSec = (t) => { if (!t) return null; const [h, mi, sec] = t.split(':').map(Number); return h * 3600 + mi * 60 + sec; };
const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
const sinceOutMin = lastOut ? Math.round((nowSec - toSec(lastOut)) / 60) : null;
const silence = lastIn && lastOut ? (toSec(lastIn) > toSec(lastOut) ? '最后是来消息、没回' : '最后是发出去') : (lastIn ? '只有来消息' : '无活动');

const status = {
  at: now.toISOString(),
  windowLines: lines.length,
  inCount, sentOk, sentFail, partial,
  lastIn, lastOut,
  sinceOutMin,
  silence,
};
fs.writeFileSync(OUT, JSON.stringify(status, null, 2) + '\n', 'utf8');

const head = sinceOutMin === null ? '还没发过消息' : `上次发出 ${sinceOutMin} 分钟前`;
console.log(`【收发现场】近 ${lines.length} 行：来 ${inCount} 条 / 发成功 ${sentOk} 条 / 失败 ${sentFail} 条｜${head}｜${silence}`);