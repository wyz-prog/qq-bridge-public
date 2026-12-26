// 群聊堆积只读诊断（2026-11-20）
//
// 老大反馈群聊仍有堆积（截图：DSH 队列「深度求索中 13 分」+「插话发送全部排队消息」）。
// 本脚本只做「先量后改」的第一步：从 bridge.log* 读真实事件，回答三个问题——
//   Q1 投递过多还是模型慢？  → 看暂存唤醒原因分布（turnAlive=回合占用/模型侧；pendingWakeKey=投递侧）
//   Q2 积压有多重？          → 看按会话/按小时的暂存事件数、单次「共暂存 N 条」分布
//   Q3 旧消息在不在被回？    → 看「折叠补发时丢弃 N 条陈旧唤醒」= 现有 stale 机制真的在拦
//
// 严格只读：不写任何 state、不发请求、不碰在途桥接，可反复跑、可并跑。
//
// ⚠️ 重要边界（别拿它当耗时测量）：bridge.log 只有 HH:MM:SS、没有日期，也没有
//    queueMs / computeMs 这类显式耗时字段。所以本脚本**不编造任何"排队 X 秒/计算 Y 秒"**，
//    只用可观测的事件计数与原因码做代理指标。要拿到真实 queue/compute 分位，得在
//    bridge.js 里插桩（那是下一步、需老大拍板+重启），不是本脚本的职责。
//
// 两条硬纪律（经验 2026-11-18 第 8 条「观测脚本也会过期，而且坏得无声」）：
//   ① 元断言：每个统计用的关键词，启动时必须在 src/bridge.js 里能找到；找不到 → FAIL 退出，
//      绝不静默返回 0（生产者改文案、消费者没跟上，是本项目最高频的静默 bug）。
//   ② 哨兵自检 --selftest：喂一段已知的构造日志，断言每个计数器都等于预期值、且哨兵能变红。
//
// 用法：
//   node scripts/diagnose-group-backlog.mjs              # 人读报告
//   node scripts/diagnose-group-backlog.mjs --json       # 结构化（给控制台/落盘）
//   node scripts/diagnose-group-backlog.mjs --hours=6    # 只看最近 N 小时（按当前时钟 HH:MM:SS 推）
//   node scripts/diagnose-group-backlog.mjs --selftest   # 哨兵自检
//   node scripts/diagnose-group-backlog.mjs --verify-templates  # 只跑元断言

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = path.join(ROOT, 'state');
const BRIDGE_SRC = path.join(ROOT, 'src', 'bridge.js');

// ── 统计模板：文案 + 正则。每个 marker 都必须能在 bridge.js 找到（元断言）─────────
// key 用「源码里那段不变的中文片段」，value 是解析日志用的正则。
const TEMPLATES = {
  busyStash: {
    marker: '会话繁忙，暂存唤醒原因',
    re: /会话繁忙，暂存唤醒原因\s+(\S+?)（(\S+?)@seq(\d+)，原因=([a-zA-Z]+)）/,
    fields: ['会话', '唤醒类型', 'seq', '原因码'],
  },
  busyFoldCount: {
    marker: '会话繁忙，期间共暂存',
    re: /会话繁忙，期间共暂存\s+(\d+)\s+条唤醒原因\s+(\S+)/,
    fields: ['条数', '会话'],
  },
  foldDiscard: {
    marker: '折叠补发时丢弃',
    re: /(\S+?)\s+折叠补发时丢弃\s+(\d+)\s+条陈旧唤醒/,
    fields: ['会话', '条数'],
  },
  foldRefire: {
    marker: '折叠补发',
    re: /(\S+?)\s+折叠补发\s+(\d+)\s+条积压/,
    fields: ['会话', '条数'],
  },
  backlogExpired: {
    marker: '积压唤醒全部过期',
    re: /积压唤醒全部过期\/已处理，不再补发/,
    fields: [],
  },
  wake: {
    marker: '[reserved2] 唤醒',
    re: /\[reserved2\]\s+唤醒\s+(\S+?)（([^）]+)）/,
    fields: ['会话', '唤醒类型'],
  },
};

function loadBridgeSource() {
  try { return fs.readFileSync(BRIDGE_SRC, 'utf8'); } catch { return ''; }
}

/** 元断言：返回 {ok, missing[]}。任何模板 marker 在源码找不到就判失败。 */
export function verifyTemplates(source = loadBridgeSource()) {
  const missing = [];
  for (const [name, t] of Object.entries(TEMPLATES)) {
    if (!source.includes(t.marker)) missing.push(`${name}: "${t.marker}"`);
  }
  return { ok: missing.length === 0, missing, checked: Object.keys(TEMPLATES).length };
}

function parseClock(line) {
  const m = /^(\d{2}):(\d{2}):(\d{2})/.exec(line);
  return m ? (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 : null;
}

function listLogs() {
  let names = [];
  try { names = fs.readdirSync(LOG_DIR); } catch { return []; }
  return names
    .filter((n) => /^bridge\.log(\.\d+)?$/.test(n))
    .sort((a, b) => {
      const ia = a === 'bridge.log' ? 0 : Number(a.split('.').pop()) || 999;
      const ib = b === 'bridge.log' ? 0 : Number(b.split('.').pop()) || 999;
      return ia - ib;
    })
    .map((n) => path.join(LOG_DIR, n));
}

function newBucket() {
  return {
    busyStash: 0, busyFoldCount: 0, foldDiscard: 0, foldRefire: 0, backlogExpired: 0, wake: 0,
    bySession: {}, byReason: {}, byHour: {}, stashBatchSizes: [], discardSizes: [],
    wakeTypes: {}, firstTs: null, lastTs: null,
  };
}

function bump(obj, key, n = 1) { obj[key] = (obj[key] || 0) + n; }

/** 解析若干日志文本行 → 统计桶。纯函数，便于哨兵自检喂构造样本。 */
export function analyzeLines(lines) {
  const out = newBucket();
  for (const line of lines) {
    const ts = parseClock(line);
    if (ts !== null) {
      if (out.firstTs === null || ts < out.firstTs) out.firstTs = ts;
      if (out.lastTs === null || ts > out.lastTs) out.lastTs = ts;
    }
    const hh = /^(\d{2}):/.exec(line)?.[1];
    if (hh) bump(out.byHour, hh);

    let m;
    if ((m = TEMPLATES.busyStash.re.exec(line))) {
      out.busyStash++;
      bump(out.bySession, m[1]);
      bump(out.byReason, m[4]);
      continue;
    }
    if ((m = TEMPLATES.busyFoldCount.re.exec(line))) {
      out.busyFoldCount++;
      out.stashBatchSizes.push(Number(m[1]));
      continue;
    }
    if ((m = TEMPLATES.foldDiscard.re.exec(line))) {
      out.foldDiscard++;
      out.discardSizes.push(Number(m[2]));
      continue;
    }
    if ((m = TEMPLATES.foldRefire.re.exec(line))) {
      out.foldRefire++;
      continue;
    }
    if (TEMPLATES.backlogExpired.re.test(line)) { out.backlogExpired++; continue; }
    if ((m = TEMPLATES.wake.re.exec(line))) {
      out.wake++;
      bump(out.wakeTypes, m[2]);
      continue;
    }
  }
  return out;
}

function pct(part, total) { return total ? Math.round((part / total) * 1000) / 10 : null; }
function mean(arr) { return arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null; }

/** 按 --hours 过滤：只保留时钟落在 [now-hours, now] 的行；跨午夜的按 24h 环绕处理。 */
function filterByHours(lines, hours) {
  if (!hours) return lines;
  const now = parseClock(new Date().toTimeString().slice(0, 8)) ?? 0;
  const span = hours * 3600000;
  return lines.filter((ln) => {
    const t = parseClock(ln);
    if (t === null) return false;
    let d = now - t;
    if (d < 0) d += 24 * 3600000; // 跨午夜环绕（日志无日期，只能近似）
    return d <= span;
  });
}

export function buildReport({ hours = 0, logs = listLogs() } = {}) {
  const meta = verifyTemplates();
  const files = [];
  const allLines = [];
  for (const f of logs) {
    try {
      const text = fs.readFileSync(f, 'utf8');
      const lines = text.split(/\r?\n/);
      files.push({ file: path.basename(f), lines: lines.length });
      allLines.push(...lines);
    } catch { /* 轮转文件可能正被写，跳过 */ }
  }
  const scoped = filterByHours(allLines, hours);
  const b = analyzeLines(scoped);
  const turnAlive = b.byReason.turnAlive || 0;
  const pendingWakeKey = b.byReason.pendingWakeKey || 0;
  const reasonTotal = turnAlive + pendingWakeKey;
  // 判读：turnAlive 高 = 回合被占用（模型还在跑/等，投递侧没错，是下游慢）；
  //       pendingWakeKey 高 = 投递链路自己在暂存（投递侧节流/去重造成堆积）。
  const verdict = !reasonTotal
    ? '证据不足：窗口内没有暂存事件（可能正好空闲，或日志被轮转/关键词漂移）'
    : turnAlive / reasonTotal >= 0.6
      ? '偏「回合占用」：多数暂存因 turnAlive（她那回合还在跑）→ 优先查下游回合时长/超时，不是投递太猛'
      : pendingWakeKey / reasonTotal >= 0.6
        ? '偏「投递侧」：多数暂存因 pendingWakeKey → 优先查唤醒节流/折叠补发，别急着动模型'
        : '混合型：两类原因都显著 → 先减投递压力，同时量回合时长';

  return {
    ok: meta.ok,
    generatedAt: new Date().toISOString(),
    window: hours ? `最近 ${hours} 小时（按 HH:MM:SS 环绕近似，日志无日期）` : '全部 bridge.log*',
    meta,
    files,
    linesScoped: scoped.length,
    raw: b,
    derived: {
      reasonTotal,
      turnAlivePct: pct(turnAlive, reasonTotal),
      pendingWakeKeyPct: pct(pendingWakeKey, reasonTotal),
      avgStashBatch: mean(b.stashBatchSizes),
      maxStashBatch: b.stashBatchSizes.length ? Math.max(...b.stashBatchSizes) : null,
      avgDiscardBatch: mean(b.discardSizes),
      totalDiscarded: b.discardSizes.reduce((a, c) => a + c, 0),
      verdict,
    },
    caveat: '本脚本只读事件计数，不含 queueMs/computeMs 显式耗时；"偏好"是代理判读，不是耗时分位。真实分位需在 bridge.js 插桩后另测。',
  };
}

function selftest() {
  const sample = [
    '18:00:00 [bridge] [reserved2] 唤醒 group:1（atMention）prompt 100 字',
    '18:00:05 [bridge] [reserved2] 会话繁忙，暂存唤醒原因 group:1（private@seq10，原因=turnAlive）',
    '18:00:06 [bridge] [reserved2] 会话繁忙，暂存唤醒原因 group:1（atMention@seq11，原因=pendingWakeKey）',
    '18:00:07 [bridge] [reserved2] 会话繁忙，期间共暂存 3 条唤醒原因 group:1（private）',
    '18:00:08 [bridge] [reserved2] group:1 折叠补发 2 条积压 → 只唤醒一次：private@seq11（优先级 100）',
    '18:00:09 [bridge] [reserved2] group:1 折叠补发时丢弃 1 条陈旧唤醒：private@seq10(已处理)',
    '18:00:10 [bridge] [reserved2] 积压唤醒全部过期/已处理，不再补发',
  ];
  const b = analyzeLines(sample);
  const checks = [
    ['唤醒计数=1', b.wake === 1],
    ['暂存计数=2', b.busyStash === 2],
    ['原因码 turnAlive=1', b.byReason.turnAlive === 1],
    ['原因码 pendingWakeKey=1', b.byReason.pendingWakeKey === 1],
    ['会话计数 group:1=2', b.bySession['group:1'] === 2],
    ['批量暂存 3 条被记录', b.stashBatchSizes.join() === '3'],
    ['折叠补发=1', b.foldRefire === 1],
    ['丢弃陈旧=1', b.foldDiscard === 1],
    ['丢弃条数=1', b.discardSizes.join() === '1'],
    ['积压过期=1', b.backlogExpired === 1],
    ['小时桶 18=7', b.byHour['18'] === 7],
  ];
  let fail = 0;
  for (const [name, pass] of checks) { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`); if (!pass) fail++; }
  // 哨兵必须能变红：故意喂一条不匹配行，确认计数不增加（证明不是恒返回真）
  const b2 = analyzeLines(['18:00:11 [bridge] [reserved2] 完全无关的一行']);
  const sentinel = b2.busyStash === 0 && b2.wake === 0;
  console.log(`${sentinel ? 'PASS' : 'FAIL'}  哨兵：无关行不进任何计数（检查器能变红）`);
  if (!sentinel) fail++;
  const meta = verifyTemplates();
  console.log(`${meta.ok ? 'PASS' : 'FAIL'}  元断言：${meta.checked} 个模板 marker 全在 bridge.js${meta.ok ? '' : ' 缺失:' + meta.missing.join(',')}`);
  if (!meta.ok) fail++;
  process.exitCode = fail ? 1 : 0;
  return fail;
}

function printReport(r) {
  console.log(`群聊堆积只读诊断 | ${r.window} | 生成 ${r.generatedAt}`);
  if (!r.ok) { console.log(`FAIL 元断言未通过，缺失模板: ${r.missing?.join(', ')}`); return; }
  console.log(`扫描日志: ${r.files.map((f) => f.file + '(' + f.lines + '行)').join(', ') || '无'} | 窗口内 ${r.linesScoped} 行\n`);
  const b = r.raw, d = r.derived;
  console.log('── Q2 积压压力 ──');
  console.log(`  暂存唤醒事件: ${b.busyStash}  |  批量暂存行: ${b.busyFoldCount}  |  平均单批 ${d.avgStashBatch} 条, 最大 ${d.maxStashBatch} 条`);
  console.log(`  唤醒事件: ${b.wake}  |  按会话暂存: ${Object.entries(b.bySession).map(([k, v]) => k + '=' + v).join(', ') || '无'}`);
  console.log('── Q1 投递过多 vs 模型慢（原因码代理）──');
  console.log(`  turnAlive(回合占用)=${b.byReason.turnAlive || 0} (${d.turnAlivePct}%)  |  pendingWakeKey(投递侧)=${b.byReason.pendingWakeKey || 0} (${d.pendingWakeKeyPct}%)`);
  console.log(`  判读: ${d.verdict}`);
  console.log('── Q3 旧消息 stale 门现状 ──');
  console.log(`  折叠补发: ${b.foldRefire}  |  丢弃陈旧唤醒事件: ${b.foldDiscard} 次 / 共 ${d.totalDiscarded} 条 (平均 ${d.avgDiscardBatch} 条/次)  |  积压全过期行: ${b.backlogExpired}`);
  console.log(`\n⚠ ${r.caveat}`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) { selftest(); return; }
  const hoursArg = args.find((a) => a.startsWith('--hours='));
  const hours = hoursArg ? Number(hoursArg.split('=')[1]) || 0 : 0;
  const r = buildReport({ hours });
  if (args.includes('--json') || args.includes('--verify-templates')) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    printReport(r);
  }
  if (!r.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
