// 小吉自主生活 S1 判据只读复算（2026-12-14）
//
// 这是 S1 判据的唯一复算口径。判据原文引自
// docs/自主生活-成熟度-20261214.md 第 3 节「分步走」表 S1 行：
//   「连读 3 天 audit：她主动用到的动作种类 ≥ 3，且出现"上一条失败后换动作"」
// （S1 能力进记忆：把 7~8 个动作写成能力记忆条目，工具成功/失败时更新；
//   回滚开关 capabilityMemory.enabled。）
//
// 本脚本只做只读复算：不写盘、不联网、不改 config、不重启桥接。
// 输入：state/audit.jsonl（哈希链，一行一条 JSON）。坏行跳过，不抛错。
// 相关事件：EXECUTE=做成(ok) / EXEC_FAILED=做了但失败(failed) / DENY=被闸门拦下(denied)；
// 其它事件（DECIDE/REST/FREEZE_BLOCK/RESOURCE_PAUSE 等）不参与计数。
//
// 口径细节（便于老大复算）：
//   · 日期按 Asia/Shanghai（本机时区）归组；ts 为 UTC ISO。
//   · 「动作种类」只数能力池内动作：write_playground / list_windows / read_file /
//     draw / sing / screenshot / web_read / open_app；池外动作（如 group_message
//     外发）照常在表里列出并标注〔外〕，不计入种类数，也不参与 S1 判定。
//   · 「换招」：按时间顺序，第 i 次不是 ok（failed/denied），第 i+1 次在同一本地
//     天、间隔 ≤ 2 小时、动作名不同，记一次；间隔超过 2 小时不算紧接着换招。
//   · S1 窗口：今天往前推 3 个自然日（含今天）；今天还没动作则顺延到最近 3 个
//     有记录的日子。要求窗口内每天池内动作种类 ≥ 3，且窗口内换招 ≥ 1。
//
// 用法：
//   node scripts/capability-audit.mjs                  # 人读表格，默认最近 7 天
//   node scripts/capability-audit.mjs --days 3        # 表格窗口改为最近 3 天
//   node scripts/capability-audit.mjs --json           # 机器可读 JSON
//   node scripts/capability-audit.mjs --file <路径>    # 自定义审计文件（默认 state/audit.jsonl）
//   文件不存在时打印「审计文件不存在」并以退出码 2 退出，不崩栈。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- CLI 参数 ----------
const argv = process.argv.slice(2);
const getArg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : def;
};
const daysN = parseInt(getArg('days', '7'), 10) || 7;
const asJson = argv.includes('--json');
const fileArg = getArg('file', null);
const FILE = fileArg ? path.resolve(fileArg) : path.join(ROOT, 'state', 'audit.jsonl');

if (!fs.existsSync(FILE)) {
  console.error(`审计文件不存在：${FILE}`);
  process.exit(2);
}

// 能力池（S1 要写进能力记忆的动作）；池外动作只展示、不参与判定。
const POOL_ACTIONS = ['write_playground', 'list_windows', 'read_file', 'draw', 'sing', 'screenshot', 'web_read', 'open_app'];

// ---------- 本地时间（Asia/Shanghai） ----------
const fmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const partsOf = (t) => {
  const g = {};
  for (const p of fmt.formatToParts(new Date(t))) g[p.type] = p.value;
  return g;
};
const localDay = (t) => { const g = partsOf(t); return `${g.year}-${g.month}-${g.day}`; };
const localHM = (t) => { const g = partsOf(t); return `${g.hour}:${g.minute}`; };
// 自然日平移（按 +08:00 日历，避免 UTC 漂移）
const shiftDay = (dayStr, delta) => {
  const d = new Date(`${dayStr}T00:00:00+08:00`);
  d.setUTCDate(d.getUTCDate() + delta);
  const g = partsOf(d.getTime());
  return `${g.year}-${g.month}-${g.day}`;
};

// ---------- 解析 audit.jsonl（坏行跳过） ----------
let raw;
try {
  raw = fs.readFileSync(FILE, 'utf8');
} catch (e) {
  console.error(`审计文件读取失败：${e.message}`);
  process.exit(2);
}

const rows = [];
for (const line of raw.split(/\r?\n/)) {
  if (!line.trim()) continue;
  let o;
  try { o = JSON.parse(line); } catch { continue; }
  if (!['EXECUTE', 'EXEC_FAILED', 'DENY'].includes(o.event)) continue;
  const ts = Date.parse(o.ts);
  if (Number.isNaN(ts)) continue;
  const action = o.detail && o.detail.action;
  if (!action) continue;
  const outcome = o.event === 'EXECUTE' ? 'ok' : o.event === 'EXEC_FAILED' ? 'failed' : 'denied';
  const reason = outcome === 'ok'
    ? (o.detail.reason || '')
    : (o.detail.error || o.detail.reason || '');
  rows.push({ ts, action, outcome, reason, seq: o.seq ?? null });
}
rows.sort((a, b) => a.ts - b.ts);

// ---------- 按本地日期分组 ----------
const byDay = new Map();
for (const r of rows) {
  const d = localDay(r.ts);
  if (!byDay.has(d)) byDay.set(d, []);
  byDay.get(d).push(r);
}

// ---------- 最近 N 天表格数据（含无动作的空白天） ----------
const today = localDay(Date.now());
const dayEntries = [];
for (let i = daysN - 1; i >= 0; i--) {
  const d = shiftDay(today, -i);
  const g = byDay.get(d) || [];
  const counts = {};
  let failed = 0, denied = 0;
  for (const r of g) {
    counts[r.action] = (counts[r.action] || 0) + 1;
    if (r.outcome === 'failed') failed++;
    else if (r.outcome === 'denied') denied++;
  }
  const poolTypes = [...new Set(g.filter((r) => POOL_ACTIONS.includes(r.action)).map((r) => r.action))].sort();
  dayEntries.push({ date: d, total: g.length, poolTypes, counts, failed, denied });
}

// ---------- 换招统计（全量序列，窗口判定另取子集） ----------
const switches = [];
for (let i = 0; i < rows.length - 1; i++) {
  const a = rows[i], b = rows[i + 1];
  if (a.outcome === 'ok') continue;
  if (localDay(a.ts) !== localDay(b.ts)) continue;            // 同一天内
  const gapMin = (b.ts - a.ts) / 60000;
  if (gapMin > 120) continue;                                 // 间隔 ≤ 2 小时
  if (a.action === b.action) continue;                         // 动作名不同
  switches.push({
    day: localDay(a.ts),
    time: localHM(a.ts),
    failedOutcome: a.outcome,
    failedAction: a.action,
    reason: a.reason || '(无原因记录)',
    toAction: b.action,
    gapMin: Math.round(gapMin),
  });
}

// ---------- S1 窗口：今天往前 3 个自然日；今天没动作则顺延最近 3 个有记录日 ----------
const recordedDays = [...byDay.keys()].sort();
let windowDays;
let todayEmptyNote = null;
if (byDay.has(today)) {
  windowDays = [shiftDay(today, -2), shiftDay(today, -1), today];
} else {
  todayEmptyNote = '今天还没动作，顺延到最近 3 个有记录的日子';
  windowDays = recordedDays.slice(-3);
}

// ---------- S1 判定 ----------
const reasons = [];
let pass = true;
const dayVerdict = [];
for (const d of windowDays) {
  const g = byDay.get(d) || [];
  const poolTypes = [...new Set(g.filter((r) => POOL_ACTIONS.includes(r.action)).map((r) => r.action))].sort();
  const ok = poolTypes.length >= 3;
  if (!ok) {
    pass = false;
    reasons.push(`${d}：池内动作种类仅 ${poolTypes.length}（${poolTypes.length ? poolTypes.join('、') : '无'}），要求 ≥ 3`);
  }
  dayVerdict.push({ date: d, poolTypeCount: poolTypes.length, poolTypes, ok });
}
const winSwitches = switches.filter((s) => windowDays.includes(s.day));
if (winSwitches.length < 1) {
  pass = false;
  reasons.push(`S1 窗口内换招 0 次，要求 ≥ 1`);
}
if (reasons.length === 0) {
  reasons.push('窗口内每天池内动作种类 ≥ 3，且出现失败后换动作');
}

// ---------- 当前能力分布（全量累计） ----------
const cap = {};
for (const a of POOL_ACTIONS) cap[a] = { ok: 0, failed: 0, denied: 0, lastTs: null, inPool: true };
const extraCap = {};
for (const r of rows) {
  const bag = POOL_ACTIONS.includes(r.action)
    ? cap[r.action]
    : (extraCap[r.action] = extraCap[r.action] || { ok: 0, failed: 0, denied: 0, lastTs: null, inPool: false });
  bag[r.outcome]++;
  bag.lastTs = r.ts;
}
const neverOk = POOL_ACTIONS.filter((a) => cap[a].ok === 0);

// ---------- 输出 ----------
const widthOf = (s) => [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - widthOf(s)));

if (asJson) {
  const actionOut = (bag) => ({
    ok: bag.ok, failed: bag.failed, denied: bag.denied,
    last: bag.lastTs ? localHM(bag.lastTs) : null,
  });
  const out = {
    source: FILE,
    days: dayEntries.map((e) => ({
      date: e.date, total: e.total, poolTypeCount: e.poolTypes.length,
      actions: e.counts, failed: e.failed, denied: e.denied,
    })),
    switches: { count: switches.length, items: switches },
    verdict: {
      pass,
      window: windowDays,
      todayEmptyNote,
      reasons,
      dayVerdict,
      windowSwitchCount: winSwitches.length,
    },
    capability: {
      pool: Object.fromEntries(Object.entries(cap).map(([a, b]) => [a, actionOut(b)])),
      extra: Object.fromEntries(Object.entries(extraCap).map(([a, b]) => [a, actionOut(b)])),
      neverOk,
    },
  };
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log('小吉自主生活 S1 判据复算（只读；口径见本脚本头部注释）');
  console.log(`审计文件：${FILE}　样本：${rows.length} 条动作记录（EXECUTE/EXEC_FAILED/DENY）`);
  console.log('');

  // 最近 N 天表格
  console.log(`—— 最近 ${daysN} 天动作（按 Asia/Shanghai 日期） ——`);
  const head = ['日期', '池内种类', '各动作次数（失败/被拒）'];
  const rowsText = dayEntries.map((e) => {
    const parts = Object.entries(e.counts)
      .sort((x, y) => y[1] - x[1])
      .map(([a, n]) => `${POOL_ACTIONS.includes(a) ? a : `${a}〔外〕`}×${n}`);
    const failPart = e.failed + e.denied > 0 ? `　失败${e.failed}/被拒${e.denied}` : '';
    return [e.date, String(e.poolTypes.length), (parts.join('，') || '—') + failPart];
  });
  const w1 = Math.max(widthOf(head[0]), ...rowsText.map((r) => widthOf(r[0])));
  const w2 = Math.max(widthOf(head[1]), ...rowsText.map((r) => widthOf(r[1])));
  console.log(`${pad(head[0], w1)}  ${pad(head[1], w2)}  ${head[2]}`);
  for (const r of rowsText) console.log(`${pad(r[0], w1)}  ${pad(r[1], w2)}  ${r[2]}`);
  console.log('');

  // 换招明细
  console.log(`—— 失败后换动作（同天、间隔 ≤2h、动作不同；全量 ${switches.length} 次） ——`);
  if (switches.length === 0) {
    console.log('（无）');
  } else {
    for (const s of switches) {
      const reason = String(s.reason).replace(/\s+/g, ' ').slice(0, 70);
      console.log(`${s.day} ${s.time}　${s.failedAction}（${s.failedOutcome}）→ ${s.toAction}　间隔${s.gapMin}min　原因：${reason}`);
    }
  }
  console.log('');

  // S1 判定
  console.log('—— S1 判定（连续 3 天池内动作种类 ≥3 且窗口内换招 ≥1） ——');
  if (todayEmptyNote) console.log(`注：${todayEmptyNote}。`);
  console.log(`窗口：${windowDays.join(' ~ ')}　窗口内换招：${winSwitches.length} 次`);
  for (const d of dayVerdict) {
    console.log(`${d.date}：种类 ${d.poolTypeCount}/3 ${d.ok ? '✓' : '✗'}（${d.poolTypes.length ? d.poolTypes.join('、') : '无池内动作'}）`);
  }
  console.log(`判定：${pass ? 'PASS' : 'FAIL'}`);
  for (const r of reasons) console.log(`　· ${r}`);
  console.log('');

  // 能力分布
  console.log('—— 当前能力分布（审计全量累计 ok/failed/denied；最后一次为本地 HH:MM） ——');
  for (const [a, b] of Object.entries(cap)) {
    const last = b.lastTs ? localHM(b.lastTs) : '—';
    console.log(`${pad(a, 16)} ok ${String(b.ok).padStart(3)}　failed ${String(b.failed).padStart(2)}　denied ${String(b.denied).padStart(2)}　最后 ${last}`);
  }
  for (const [a, b] of Object.entries(extraCap)) {
    const last = b.lastTs ? localHM(b.lastTs) : '—';
    console.log(`${pad(a + '〔外〕', 16)} ok ${String(b.ok).padStart(3)}　failed ${String(b.failed).padStart(2)}　denied ${String(b.denied).padStart(2)}　最后 ${last}（池外，不计入 S1）`);
  }
  console.log(`从没成功过（ok=0）的池内动作：${neverOk.length ? neverOk.join('、') : '无'}`);
}
