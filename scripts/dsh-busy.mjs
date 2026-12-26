// dsh-busy.mjs — 关 DSH 之前先问一句：她手上还有没有在跑的会话？
// 2026-12-14 老大要求：关之前要看有没有在运行中的会话，别把她正说的一半话掐断。
// 判据照 restart-dsh-when-idle.mjs 文件头那三条（少一条就会把「硬独白→标读收尾」误判成空闲）：
//   1. state/bridge.log 的 mtime        —— 桥的一切活动
//   2. 桥会话 session.v4.jsonl.zstd mtime —— 模型正在生成
//   3. 各会话 lastAiReplyAt             —— 她最后一次真正发言
// 用法：
//   node scripts/dsh-busy.mjs                 # 人看：打印结论
//   node scripts/dsh-busy.mjs --json          # 机器读
//   node scripts/dsh-busy.mjs --idle-minutes 3 --exit-code
//   退出码：0=空闲可关，1=有活动（别关），2=参数/读数失败
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const IDLE_MIN = Math.max(0, Number(argOf('--idle-minutes', '3')) || 3);
const AS_JSON = argv.includes('--json');
const EXIT_CODE = argv.includes('--exit-code');
const now = Date.now();
const min = (ms) => Math.round((now - ms) / 6000) / 10;

function mtimeOf(f) {
  try { return fs.statSync(f).mtimeMs; } catch { return 0; }
}

const signals = [];
const bridgeLogAt = mtimeOf(path.join(ROOT, 'state', 'bridge.log'));
signals.push({ name: 'bridge.log', at: bridgeLogAt, minAgo: bridgeLogAt ? min(bridgeLogAt) : null });

// 桥会话文件：真身是 ~/.dsh/sessions/<工作区>/<session-*>/session.v4.jsonl.zstd（嵌套两层）
let sessAt = 0;
const walk = (dir, depth) => {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (/backup|corrupt|\.bak/i.test(e.name)) continue;   // 备份/隔离区里的旧文件不算「正在生成」
      if (depth > 0) walk(p, depth - 1);
    } else if (/session\.v4.*\.zstd$/.test(e.name)) {
      const at = mtimeOf(p);
      if (at > sessAt) sessAt = at;
    }
  }
};
walk(path.join('/home/user', '.dsh', 'sessions'), 3);
signals.push({ name: 'session.v4.zstd', at: sessAt, minAgo: sessAt ? min(sessAt) : null });

// 她最后一次真正发言：各会话状态里的 lastAiReplyAt（字段名随版本，取到就记）
let replyAt = 0;
let sessions = 0;
for (const p of [path.join(ROOT, 'state', 'her-day'), path.join(ROOT, 'state', 'self')]) {
  try {
    for (const e of fs.readdirSync(p)) {
      if (!e.endsWith('.json')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(p, e), 'utf8'));
        const at = Number(j?.lastAiReplyAt || j?.lastReplyAt || 0);
        if (at > 0) { sessions += 1; if (at > replyAt) replyAt = at; }
      } catch { /* 单个坏文件跳过 */ }
    }
  } catch { /* 目录不在就跳过 */ }
}
signals.push({ name: 'lastAiReplyAt', at: replyAt, minAgo: replyAt ? min(replyAt) : null, sessions });

const known = signals.filter((s) => s.at > 0);
if (!known.length) {
  const out = { ok: false, reasons: ['读不到任何活动信号（日志/会话都没有），不敢判空闲'] };
  console.log(AS_JSON ? JSON.stringify(out) : out.reasons[0]);
  process.exit(2);
}
const freshest = known.reduce((a, b) => (b.at > a.at ? b : a));
const idleMinAgo = min(freshest.at);
const busy = idleMinAgo < IDLE_MIN;
const out = {
  ok: !busy,
  busy,
  idleMinutes: idleMinAgo,
  threshold: IDLE_MIN,
  freshest: freshest.name,
  signals
};
if (AS_JSON) console.log(JSON.stringify(out, null, 2));
else {
  console.log(busy
    ? `忙：最近活动 ${idleMinAgo} 分钟前（${freshest.name}），阈值 ${IDLE_MIN} 分钟 —— 现在别关，她可能正说到一半`
    : `空闲：最近活动 ${idleMinAgo} 分钟前（${freshest.name}），超过阈值 ${IDLE_MIN} 分钟 —— 可以关`);
  for (const s of signals) console.log(`  - ${s.name}: ${s.minAgo == null ? '无记录' : s.minAgo + ' 分钟前'}`);
}
if (EXIT_CODE) process.exit(busy ? 1 : 0);