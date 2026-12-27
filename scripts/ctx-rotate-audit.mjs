#!/usr/bin/env node
/**
 * ctx-rotate-audit —— 「压缩规避·换本子」到底有没有让消息漏掉？
 *
 * 为什么要有这个脚本（2026-11-24 23:45，老大选了「不动链先观察」）：
 *   群链主档触发点只有 98K，而群会话首轮注入就逼近 95% 线（93.1K），
 *   于是换本子几乎每小时来一次。老大决定不动链，那么「观察」就必须是
 *   **可重复执行的一行命令**，而不是我嘴上说观察。
 *
 * 判定口径（别改，改了就没法跟历史比）：
 *   换本子本身不丢消息——它只是把当前会话退役、把尾巴抄给新会话。
 *   真正会漏的组合只有一个：
 *     本回合一条都没发出去（零发送）→ 投递纠偏重投 → 紧接着换本子把会话退役
 *     → 「回合作废标记 原因=会话退役/换本子（不兜底转发/不重投）」把救命的重投吞了。
 *   所以对每次换本子只看一件事：**这次换之前/之后，该会话有没有成功投递**。
 *     - 前 ≤120s 内有「工具统一发送 … 成功」 → 已投递后换（安全，只是白抄一次尾巴）
 *     - 之后 ≤180s 内才有          → 换后补投（安全，代价是延迟，用户只是晚几十秒看到）
 *     - 两头都没有                 → 未见投递（需要人工看这一轮是不是本来就不该出声）
 *
 * 用法：node scripts/ctx-rotate-audit.mjs [--tail 小时数]
 * 退出码：0 正常；1 存在「未见投递」事件（值得人看，不等于漏发）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');

const tailArg = (() => {
  const i = process.argv.indexOf('--tail');
  return i > 0 ? Number(process.argv[i + 1]) || 0 : 0;
})();

/** 收集日志分片，按 mtime 从旧到新（bridge.log.1 比 bridge.log 旧）。 */
function logFiles() {
  return fs
    .readdirSync(STATE)
    .filter((f) => /^bridge\.log(\.\d+)?$/.test(f))
    .map((f) => ({ f, p: path.join(STATE, f), m: fs.statSync(path.join(STATE, f)).mtimeMs }))
    .sort((a, b) => a.m - b.m)
    .map((x) => x.p);
}

/** 把 HH:MM:SS 变成单调递增的秒数（跨午夜时自动加一天）。 */
function makeClock() {
  let day = 0;
  let prev = -1;
  return (hhmmss) => {
    const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(hhmmss || '');
    if (!m) return null;
    const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    if (prev >= 0 && s < prev - 12 * 3600) day += 86400;
    prev = s;
    return day + s;
  };
}

const clock = makeClock();
const rows = [];
for (const file of logFiles()) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = clock(line.slice(0, 8));
    if (t === null) continue;
    rows.push({ t, line });
  }
}

if (tailArg > 0 && rows.length) {
  const cut = rows[rows.length - 1].t - tailArg * 3600;
  while (rows.length && rows[0].t < cut) rows.shift();
}

const SEND = /工具统一发送\s+(\S+?):\s*成功\s+(\d+)\/(\d+)/;
// 「跳过自动转发」也是硬证据：它只在模型**已经用工具把话发出去**之后才打，
// 原先只认「工具统一发送」会把它算成没投递（23:07:50 就是这么被误判的）。
const SKIP = /工具已发送消息，跳过自动转发\s*\((\S+?)\)/;
const ROT = /♻️\s*\[压缩规避\]\s+(\S+)\s+上下文\s+(\S+)\s+已到 DSH 触发点\s+(\S+)/;

const sends = [];
const rots = [];
rows.forEach((r, i) => {
  const s = SEND.exec(r.line);
  if (s) sends.push({ i, t: r.t, key: s[1], ok: Number(s[2]) > 0, n: `${s[2]}/${s[3]} 条`, via: '工具发送' });
  else {
    const k = SKIP.exec(r.line);
    if (k) sends.push({ i, t: r.t, key: k[1], ok: true, n: '模型自投', via: '跳过自动转发' });
  }
  const q = ROT.exec(r.line);
  if (q) rots.push({ i, t: r.t, key: q[1], ctx: q[2], trigger: q[3] });
});

const fmt = (t) => `${String(Math.floor((t % 86400) / 3600)).padStart(2, '0')}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;

let risky = 0;
const tally = { 已投递后换: 0, 换后补投: 0, 未见投递: 0 };

console.log(`扫描 ${rows.length} 行日志，换本子 ${rots.length} 次，成功投递 ${sends.filter((s) => s.ok).length} 次\n`);

for (const r of rots) {
  const before = sends.filter((s) => s.key === r.key && s.ok && s.t <= r.t && r.t - s.t <= 180).pop();
  const after = sends.find((s) => s.key === r.key && s.ok && s.t > r.t && s.t - r.t <= 180);
  let verdict;
  let detail;
  if (before) {
    verdict = '已投递后换';
    detail = `${r.t - before.t}s 前已投递（${before.n}，${before.via}）`;
  } else if (after) {
    verdict = '换后补投';
    detail = `换后 ${after.t - r.t}s 才发出（${after.n}，${after.via}）——用户只是晚看到，没漏`;
  } else {
    verdict = '未见投递';
    risky += 1;
    detail = '前后 180s 内该会话没有任何投递证据 —— 人工确认这一轮是不是本来就不该出声';
  }
  tally[verdict] += 1;
  console.log(`${fmt(r.t)}  ${r.key}  上下文 ${r.ctx} / 触发点 ${r.trigger}  →  ${verdict}`);
  console.log(`           ${detail}`);
}

console.log('\n小结：' + Object.entries(tally).map(([k, v]) => `${k} ${v} 次`).join('｜'));
if (risky) console.log('提示：「未见投递」不等于漏发——安静群聊里回合本来就可能不出声。要看就去这一分钟前后翻日志。');
process.exit(risky ? 1 : 0);
