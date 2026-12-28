// dsh-compaction-evidence.mjs —— 压缩到底跑过没有：直接翻会话本体，不靠探针、不靠日志。
//
// 为什么要有它（2026-12-25）：压缩修了好几轮，一直只有二手证据——
//   ① 自研 fork 写的 state/compaction-probe.log、compaction-events.jsonl（fork 从没加载，文件不存在）；
//   ② 桥接侧 state/compactions.jsonl（只记世界会话，也不存在）。
// 两条都没有时，「没压过」和「没记账」分不开。真凭据一直在会话本体里：每次压缩都会往
// session.v4.jsonl 追加 compaction/start、compaction/summary、compaction/end 事件。
//
// 坑（踩过）：DSH 的会话是**逐次追加写的多帧 zstd**，Node 的 zstdDecompressSync 只解第一帧
// （家会话 14MB 只解出 222 字节，看着像"没有压缩事件"，其实是没解开）。所以这里按魔数
// 28 B5 2F FD 切帧、逐帧解压。没解开的帧会计数，解不开就说解不开，不拿 0 当结论。
//
// 跑法：node scripts/dsh-compaction-evidence.mjs [--json] [--limit=N]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SESSIONS = process.env.DSH_SESSIONS_DIR || '/srv/\agent-data\\.dsh\\sessions';
const OUT = path.join(HERE, '..', 'state', 'compaction-evidence.json');
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const NEEDLES = ['compaction/start', 'compaction/summary', 'compaction/end'];
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const LIMIT = limitArg ? Number(limitArg.split('=')[1]) || 0 : 0;

function walk(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === 'session.v4.jsonl.zstd') out.push(p);
  }
  return out;
}

// 多帧解压：按魔数切帧，逐帧解，解不开就计数跳过（不静默当 0）
function framesOf(file) {
  const buf = fs.readFileSync(file);
  const starts = [];
  let i = buf.indexOf(MAGIC, 0);
  while (i >= 0) { starts.push(i); i = buf.indexOf(MAGIC, i + 4); }
  const counts = Object.fromEntries(NEEDLES.map((n) => [n, 0]));
  let ok = 0, bad = 0, bytes = 0, lastTs = '';
  // 顺带数一件更要紧的事：compaction/end 里有没有 error。
  // start 有 252 次而 summary 只有 47 次时，「压过」不等于「压成功」，得能分开看。
  const errEnd = { total: 0, withError: 0, firstMs: 0, lastMs: 0 };
  for (let k = 0; k < starts.length; k += 1) {
    const from = starts[k];
    const to = k + 1 < starts.length ? starts[k + 1] : buf.length;
    let text = '';
    try {
      text = zlib.zstdDecompressSync(buf.subarray(from, to)).toString('utf8');
      ok += 1;
      bytes += text.length;
    } catch { bad += 1; continue; }
    // 只锚 "type":"compaction/…" 字段，正文/ocrText 里引用事件名字面量不算事件。
    // 先整串预判：本帧不含任一事件 type 就免逐行 split（同下面 errEnd 的预判）。
    if (NEEDLES.some((n) => text.includes(`"type":"${n}"`))) {
      for (const line of text.split('\n')) {
        for (const n of NEEDLES) {
          if (!line.includes(`"type":"${n}"`)) continue;
          counts[n] += 1;
          const ts = /"(?:at|time|timestamp)":"([^"]{10,40})"/.exec(line);
          if (ts) lastTs = ts[1];
        }
      }
    }
    // 审查建议 ed4ceb5：原来这里还顺带统计所有事件类型（types），但结果既没进 rows 也没进
    // summary，纯算不产出——删掉，别为看不见的数字每帧跑一遍全文正则。
    // 审查建议 ed4ceb53：一帧里没有 compaction/end 就不必 split 整个字符串（家会话单帧解出
    // 几十万字符，184 个文件逐个 split 是白烧 CPU）。有才切行。
    if (text.includes('"type":"compaction/end"')) {
      for (const line of text.split('\n')) {
        if (!line.includes('"type":"compaction/end"')) continue;
        errEnd.total += 1;
        if (!line.includes('"error"')) continue;
        errEnd.withError += 1;
        // 失败发生在什么时候，比失败几次更要紧：只报「205 次失败」会把三个月前的历史
        // 说成现在的病。这里记下第一条和最后一条带错 end 的时间，输出时直接给日期区间。
        const t = /"time":(\d+)/.exec(line);
        if (t) {
          const ms = Number(t[1]);
          if (ms > 0) {
            if (!errEnd.firstMs || ms < errEnd.firstMs) errEnd.firstMs = ms;
            if (ms > errEnd.lastMs) errEnd.lastMs = ms;
          }
        }
      }
    }
  }
  return { counts, ok, bad, bytes, lastTs, candidates: starts.length, errEnd };
}

const files = walk(SESSIONS);
if (!files.length) { console.error(`没找到会话文件：${SESSIONS}`); process.exit(2); }
const targets = LIMIT ? files.slice(0, LIMIT) : files;

const rows = [];
const totals = Object.fromEntries(NEEDLES.map((n) => [n, 0]));
let badTotal = 0;
for (const f of targets) {
  let r;
  try { r = framesOf(f); } catch (error) { rows.push({ file: f, error: String(error?.message ?? error) }); continue; }
  badTotal += r.bad;
  for (const n of NEEDLES) totals[n] += r.counts[n];
  if (r.counts['compaction/summary'] || r.counts['compaction/start'] || r.counts['compaction/end']) {
    rows.push({
      session: path.basename(path.dirname(f)),
      repo: path.basename(path.dirname(path.dirname(f))),
      ...r.counts, frames: r.ok, badFrames: r.bad, lastTs: r.lastTs,
      ends: r.errEnd.total, endsWithError: r.errEnd.withError,
      firstErrAt: r.errEnd.firstMs ? new Date(r.errEnd.firstMs).toISOString() : '',
      lastErrAt: r.errEnd.lastMs ? new Date(r.errEnd.lastMs).toISOString() : '',
    });
  }
}

const rowsErr = rows.filter((r) => r.endsWithError > 0);
const errWindow = {
  sessions: rowsErr.length,
  firstAt: rowsErr.map((r) => r.firstErrAt).filter(Boolean).sort()[0] ?? '',
  lastAt: rowsErr.map((r) => r.lastErrAt).filter(Boolean).sort().pop() ?? '',
};

const summary = {
  at: new Date().toISOString(),
  sessionsDir: SESSIONS,
  scanned: targets.length,
  totalFound: files.length,
  badFrames: badTotal,
  sessionsWithCompaction: rows.length,
  totals,
  errWindow,
  rows: rows.sort((a, b) => (b['compaction/summary'] || 0) - (a['compaction/summary'] || 0)).slice(0, 40),
};

try {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(summary, null, 2), 'utf8');
} catch { /* 写不进不影响结论 */ }

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`扫描 ${summary.scanned}/${summary.totalFound} 个会话文件（${SESSIONS}）｜解不开的帧 ${badTotal}`);
  if (badTotal > 0) console.log(`⚠️ 有 ${badTotal} 帧没解开，下面的数字是下界，不是全部`);
  console.log(`压缩事件：start=${totals['compaction/start']} summary=${totals['compaction/summary']} end=${totals['compaction/end']}`);
  // 有坏帧时不能说「所有帧都解开、实测不是推断」：坏帧里可能藏着压缩事件。
  const zeroCompactionNote = badTotal > 0
    ? `已解开的帧里没发现压缩事件；另有 ${badTotal} 帧没解开，坏帧是否含事件未纳入，不能据此断言从没压过`
    : '会话本体里就没有这些事件（所有帧都解开了，这是实测不是推断）';
  console.log(summary.sessionsWithCompaction
    ? `有压缩记录的会话：${summary.sessionsWithCompaction} 个`
    : `有压缩记录的会话：0 个 —— ${zeroCompactionNote}`);
  for (const r of summary.rows.slice(0, 10)) {
    console.log(`  · ${r.repo}/${r.session} start=${r['compaction/start']} summary=${r['compaction/summary']} end=${r['compaction/end']} end带错=${r.endsWithError}/${r.ends}${r.lastTs ? ` 最近 ${r.lastTs}` : ''}`);
  }
  if (errWindow.sessions) {
    console.log(`失败时间窗：${errWindow.firstAt.slice(0, 10)} → ${errWindow.lastAt.slice(0, 10)}（${errWindow.sessions} 个会话有带错 end）`);
    console.log('  ↳ 判断口径：最后一条失败离今天很远 = 历史问题；近几天还有 = 现在的病。别拿总次数当现状。');
  }
  console.log(`明细已写 ${OUT}`);
}
