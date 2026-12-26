#!/usr/bin/env node
/**
 * daily-brief-snapshot.mjs —— 每天主动落一条 credit-snapshots
 *
 * 为什么要有这个脚本（2026-12-26 查实的根因）：
 *   credit-snapshots.json 的写入点只有一个 —— 控制台路由 `GET /api/daily-brief`
 *   （src/console-routes/console-routes-library.js 的 H7，第 260-265 行「当天首次读到就落一份快照」）。
 *   也就是说：**必须有人打开控制台点「每日简报」，当天才会有一条余额快照**。
 *   没人看控制台的日子就没有快照，而 scripts/chain-rotation.mjs 写回前的 preflight
 *   （第 287-289 行）判据是 `requireFreshSnapshot && todayKey !== localToday()` → 整批跳过、不写盘。
 *   结果：模型链轮换从 2026-12-25 起连续 12 次被拒，日志写「余额快照不新鲜（每日检测没跑）」。
 *   「每日检测」其实压根没有一个定时触发点，只有人肉打开网页这一个触发器 —— 这是设计缺口，不是运气问题。
 *
 * 做法：定时打一次本机控制台接口，让生产代码自己去解析日报、落快照。
 *   不在这里重新实现解析逻辑（那会变成两份口径，日报格式一漂就错），只当触发器 + 校验 + 落自己的回执。
 *
 * 幂等：当天快照已存在就早退（父进程每轮都会调，不能每次都去算日报）。
 * 退出码：0 = 今天已有快照（自己落的或别人落的）；1 = 尝试失败（supervisor 会记 fail）。
 * 为什么落 state/daily-brief-snapshot.json：supervisor 起子进程时 stdio 被丢弃，
 *   只看退出码看不到明细，必须落盘（同 scripts/audit-models-live.mjs --state 的理由）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const SNAPSHOT = path.join(STATE, 'credit-snapshots.json');
const OUT = path.join(STATE, 'daily-brief-snapshot.json');
const TOKEN_FILE = path.join(STATE, 'console-token');

const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const writeOut = (obj) => {
  try { fs.mkdirSync(STATE, { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(obj, null, 2)); } catch { /* 落盘失败不影响退出码 */ }
};

const today = localToday();
const before = readJson(SNAPSHOT, {}) || {};

// 幂等早退：今天已经有快照，说明已经有人（或上一轮的我）落过了。
if (before[today]) {
  writeOut({ takenAt: new Date().toISOString(), date: today, ok: true, skipped: 'already-present', accounts: Object.keys(before[today].accounts || {}).length });
  console.log(`[daily-brief-snapshot] ${today} 已有快照，跳过（${Object.keys(before[today].accounts || {}).length} 个账户）`);
  process.exit(0);
}

const cfg = readJson(path.join(ROOT, 'config.json'), {}) || {};
const port = Number(cfg.consolePort) || 3100;
const token = (() => { try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; } })();
if (!token) {
  writeOut({ takenAt: new Date().toISOString(), date: today, ok: false, error: `读不到 ${TOKEN_FILE}` });
  console.error('[daily-brief-snapshot] 读不到 console-token，无法打接口');
  process.exit(1);
}

// 不加 ?refresh=1：接口里 stale（brief.date != 今天）本来就会现场重算；
// 而落快照那段在 stale 判断之后无条件执行，所以只要接口被访问，当天快照就会落。
const url = `http://127.0.0.1:${port}/api/daily-brief`;
let payload = null;
let error = '';
try {
  const res = await fetch(url, { headers: { 'x-console-token': token }, signal: AbortSignal.timeout(90_000) });
  if (!res.ok) error = `HTTP ${res.status}`;
  else payload = await res.json();
} catch (e) {
  error = String(e?.message || e);
}

const after = readJson(SNAPSHOT, {}) || {};
const landed = Boolean(after[today]);
const rows = Array.isArray(payload?.creditTable) ? payload.creditTable.length : 0;

writeOut({
  takenAt: new Date().toISOString(),
  date: today,
  ok: landed,
  endpoint: url,
  briefDate: payload?.brief?.date ?? null,
  rebuilt: payload?.rebuilt ?? null,
  creditRows: rows,
  landed,
  error: error || null,
});

if (landed) {
  console.log(`[daily-brief-snapshot] ${today} 快照已落：${rows} 行积分表（brief.date=${payload?.brief?.date ?? '?'} rebuilt=${payload?.rebuilt ?? '?'}）`);
  process.exit(0);
}
console.error(`[daily-brief-snapshot] ${today} 快照没落成：${error || '接口返回 ok 但 credit-snapshots 里没有今天'}`);
process.exit(1);
