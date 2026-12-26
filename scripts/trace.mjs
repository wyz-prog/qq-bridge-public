#!/usr/bin/env node
/**
 * trace.mjs — 给"派活"发一个 traceId，让同一件事在各个会话里的动作能串起来（2026-12-12，N3）
 *
 * 为什么需要（社区依据）：
 *   OTel GenAI 语义约定把「agent 调用 / 工具执行 / 模型调用」都当一等 span，并要求 trace 可跨 agent 串联；
 *   Azure 编排模式要求所有 agent 操作与 handoff 都插桩。
 *   我们现在的事件流是**孤立的行**：能看到"A 占了文件"和"B 改了文件"，
 *   但看不出这两条是不是同一件事。没有 id，事后只能靠时间猜。
 *
 * 本工具只做三件事，都很小：
 *   new       发一个 id，并写进事件流（同时记到 state/.trace-current，后续 task-lease 自动带上）
 *   show      按 id 把事件流里的行捞出来，排成时间线
 *   span      写一条 OTel 形状的 `[otel]` span（N21；工具/agent 动作可被结构化校验）
 *   coverage  对最近的交接单算覆盖率：多少张带了 id、多少张能在事件流里对上
 *
 * 安全边界：只往 events.log 追加 `[trace]` / `[otel]` 行 + 写一个 state/.trace-current 指针，不改任何业务文件。
 * 用法：
 *   node scripts/trace.mjs new "给协同层补 trace"
 *   node scripts/trace.mjs show t-20261212-a1b2c3
 *   node scripts/trace.mjs span --name execute_tool:trace --attr gen_ai.tool.name=trace
 *   node scripts/trace.mjs coverage --days 7 --json
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { emitSpan, otelTraceId, parseSpanLine } from './otel-span.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');
const CURRENT = path.join(ROOT, 'state', '.trace-current');
const HANDOFF_DIR = process.env.HANDOFF_DIR || path.join(ROOT, 'handoff');
const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return { ts: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`, day: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` };
}

/** 追加一行事件。fail-open：事件流写不进去不能挡住业务。 */
function log(text) {
  try {
    fs.mkdirSync(path.dirname(EVENTS), { recursive: true });
    fs.appendFileSync(EVENTS, `${nowStamp().ts} | ${process.env.COORD_WS || 'qq-bridge'} | [trace] ${text}\n`);
  } catch { /* 旁证，不是判据 */ }
}

function readEvents() {
  try { return fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean); } catch { return []; }
}

const cmd = process.argv[2] || 'new';

if (cmd === 'new') {
  const goal = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : argOf('--goal', '-');
  const id = `t-${nowStamp().day}-${crypto.randomBytes(3).toString('hex')}`;
  // 同时记下派生的 32 位 trace_id：OTel span 用它（N21），任何人都能从 id 复算出同一个值。
  log(`open id=${id} otel=${otelTraceId(id)} ws=${process.env.COORD_WS || 'qq-bridge'} goal=${goal}`);
  try {
    fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true });
    fs.writeFileSync(CURRENT, id + '\n');
  } catch { /* 指针写不进去只是少一层自动带上 */ }
  console.log(id);
  process.exit(0);
}

if (cmd === 'handoff') {
  // 交接事件（2026-12-12，N10）：只记"谁把什么交给了谁"。
  // 光有 traceId 只能证明"同一件事串得起来"，回答不了"这一步是谁交给谁的"——
  // A2A 把 Task 的 owner 变更当一等事件，我们也得留这一行。
  const from = argOf('--from', '');
  const to = argOf('--to', '');
  const goal = argOf('--goal', '-');
  if (!from || !to) { console.error('用法：node scripts/trace.mjs handoff --from main --to sub [--goal 说明] [--trace t-xxx]'); process.exit(2); }
  const id = argOf('--trace', '') || process.env.TRACE_ID || (() => { try { return fs.readFileSync(CURRENT, 'utf8').trim(); } catch { return ''; } })();
  log(`handoff trace=${id || '-'} from=${from} to=${to} goal=${goal}`);
  // 交接本身也是一次工具调用（OTel GenAI 要求 handoff 插桩，Azure 编排模式同款要求）。
  emitSpan({
    legacyTrace: id,
    name: 'execute_tool:trace',
    kind: 'INTERNAL',
    status: 'ok',
    attrs: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'trace', 'handoff.from': from, 'handoff.to': to },
  });
  console.log(`已记交接：${from} → ${to}${id ? `（trace=${id}）` : ''}`);
  process.exit(0);
}

if (cmd === 'span') {
  // 手写一条 span：给"一次工具/模型调用"留结构化证据，也能用来复现 lint 判红。
  const name = argOf('--name', '');
  if (!name) {
    console.error('用法：node scripts/trace.mjs span --name execute_tool:x [--kind INTERNAL] [--status ok] [--parent <spanId>] [--attr k=v] [--trace t-xxx] [--json]');
    process.exit(2);
  }
  const attrs = {};
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] === '--attr' && process.argv[i + 1]) {
      const pair = process.argv[i + 1];
      const eq = pair.indexOf('=');
      if (eq > 0) attrs[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  }
  const line = emitSpan({
    name,
    kind: argOf('--kind', 'INTERNAL'),
    status: argOf('--status', 'ok'),
    parentSpanId: argOf('--parent', '-'),
    attrs,
    legacyTrace: argOf('--trace', ''),
  });
  console.log(process.argv.includes('--json') ? JSON.stringify(parseSpanLine(line), null, 2) : line);
  process.exit(0);
}

if (cmd === 'current') {
  try { console.log(fs.readFileSync(CURRENT, 'utf8').trim()); } catch { console.log(''); }
  process.exit(0);
}

if (cmd === 'show') {
  const id = process.argv[3];
  if (!id) { console.error('用法：node scripts/trace.mjs show <traceId>'); process.exit(2); }
  // 同一件事的事件有两套 id：legacy（t-…）与 OTel 的 32 位 trace_id（N21 派生）。
  // 传哪个都能把这条线捞全，否则 span 会从时间线里"消失"。
  const oid = /^[0-9a-f]{32}$/.test(id) ? '' : otelTraceId(id);
  const hits = readEvents().filter((l) => l.includes(id) || (oid && l.includes(oid)));
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ id, count: hits.length, lines: hits }, null, 2));
    process.exit(hits.length ? 0 : 1);
  }
  console.log(`trace ${id}：${hits.length} 条事件`);
  for (const l of hits) console.log('  ' + l);
  process.exit(hits.length ? 0 : 1);
}

if (cmd === 'coverage') {
  const days = Number(argOf('--days', 7)) || 7;
  const cutoff = Date.now() - days * 86400000;
  let files = [];
  try { files = fs.readdirSync(HANDOFF_DIR).filter((f) => f.endsWith('.json')); } catch { /* 没有交接单就报 0 */ }
  const lines = readEvents();
  const cards = files.map((f) => {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.join(HANDOFF_DIR, f), 'utf8')); } catch { return null; }
    let st;
    try { st = fs.statSync(path.join(HANDOFF_DIR, f)); } catch { return null; }
    if (st.mtimeMs < cutoff) return null;
    const id = j.traceId || '';
    const hits = id ? lines.filter((l) => l.includes(id)).length : 0;
    return { taskId: j.taskId || f.replace(/\.json$/, ''), traceId: id, hits, ok: Boolean(id) && hits > 0 };
  }).filter(Boolean);
  const out = {
    ok: cards.length > 0 && cards.every((c) => c.ok),
    days,
    tasks: cards.length,
    withTrace: cards.filter((c) => c.traceId).length,
    matched: cards.filter((c) => c.ok).length,
    cards,
  };
  if (process.argv.includes('--json')) { console.log(JSON.stringify(out, null, 2)); process.exit(out.ok ? 0 : 1); }
  console.log(`trace 覆盖率（最近 ${days} 天）`);
  console.log(`  交接单 ${out.tasks} 张；带 traceId ${out.withTrace} 张；能在事件流对上 ${out.matched} 张`);
  for (const c of cards) console.log(`    ${c.ok ? '✓' : '✗'} ${c.taskId}  ${c.traceId || '(无 id)'}  ${c.hits} 条事件`);
  process.exit(out.ok ? 0 : 1);
}

console.error(`未知子命令：${cmd}（可用 new / current / show / span / coverage）`);
process.exit(2);
