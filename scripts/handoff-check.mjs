#!/usr/bin/env node
/**
 * handoff-check.mjs — 交接单体检（2026-12-12，A4）
 *
 * 为什么要有它：
 *   `HANDOFF.md` 已经长到 110 KB，新会话读不完也读不准——它现在是"年鉴"，不是交接。
 *   社区做法（A2A 的 Task / LangGraph 的 handoff）一致要求交接有 schema、有状态、有验收：
 *   短交互走 Message，长任务走 Task，Task 必须有生命周期（SUBMITTED → WORKING → 终态）。
 *   本脚本只做一件事：**检查最近的交接单有没有写全**，不替你写、不改你的文件。
 *
 * 判据口径（照 A2A 的字段裁到最小可用集）：
 *   taskId      必填，且必须等于文件名（去掉 .json）——否则索引指不过来
 *   goal        必填，≥6 字，写"这次要达成什么"，不是"处理一下"
 *   status      必填，六选一：submitted / working / completed / failed / canceled / rejected
 *   verify      必填，非空数组——"怎么算做完"必须写出来，否则完成与否全靠嘴
 *   updatedAt   必填，能被 Date.parse 认出来
 *   from / to   必填，谁交给谁，只认 config/roles.json 里的角色名（自由文本等于没写）
 *   files/done/todo/constraints  选填数组，但类型必须是数组（写成字符串等于没写）
 *
 * 安全边界：不改任何交接单；唯一的写操作是 `state/handoff-status.json` 里记 taskId→状态
 *   （状态机要判"终态有没有被改"，单文件没有历史，只能靠这份小账本）。账本不含业务内容。
 * 用法：
 *   node scripts/handoff-check.mjs              # 查最近 7 天
 *   node scripts/handoff-check.mjs --days 30
 *   node scripts/handoff-check.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.HANDOFF_DIR || path.join(ROOT, 'handoff');
const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return dflt;
};
const DAYS = Math.max(1, Number(argOf('--days', 7)) || 7);
const JSON_OUT = process.argv.includes('--json');
const STATUSES = new Set(['submitted', 'working', 'completed', 'failed', 'canceled', 'rejected']);
const ARRAY_FIELDS = ['files', 'done', 'todo', 'constraints', 'verify'];
// 角色清单只作白名单：没配 roles.json 就不校验（不制造假红），配了就只认里面的名字。
const ROLES = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'roles.json'), 'utf8'));
    return new Set(Object.keys(j.roles || {}));
  } catch { return new Set(); }
})();

const problems = [];
const cards = [];

// 状态机（A2A 的 Task 生命周期裁到最小可用集）：
//   submitted → working / completed / failed / canceled / rejected
//   working   → completed / failed / canceled
//   终态（completed / failed / canceled / rejected）不可再改
// 单文件没有历史，所以用一份小账本记"上次看到的状态"。
// 账本只存 {taskId: {status, seenAt}}，不含业务内容，也不进 git。
const TERMINAL = new Set(['completed', 'failed', 'canceled', 'rejected']);
const ALLOWED = {
  submitted: new Set(['working', 'completed', 'failed', 'canceled', 'rejected']),
  working: new Set(['completed', 'failed', 'canceled']),
};
const STATE_FILE = path.join(ROOT, 'state', 'handoff-status.json');
let ledger = {};
try { ledger = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch { ledger = {}; }

function readDir() {
  try { return fs.readdirSync(DIR, { withFileTypes: true }); } catch { return []; }
}

const cutoff = Date.now() - DAYS * 86400000;
for (const e of readDir()) {
  if (!e.isFile() || !e.name.endsWith('.json')) continue;
  const full = path.join(DIR, e.name);
  let st;
  try { st = fs.statSync(full); } catch { continue; }
  if (st.mtimeMs < cutoff) continue;                 // 只看最近 N 天，老单子不追溯
  const rel = path.relative(ROOT, full);
  let j;
  try { j = JSON.parse(fs.readFileSync(full, 'utf8')); }
  catch { problems.push({ file: rel, why: 'JSON 解析失败' }); continue; }

  const id = path.basename(e.name, '.json');
  const bad = [];
  if (!j.taskId || String(j.taskId) !== id) bad.push(`taskId 缺失或与文件名不一致（应为 ${id}）`);
  if (!j.goal || String(j.goal).trim().length < 6) bad.push('goal 缺失或少于 6 字');
  if (!STATUSES.has(String(j.status))) bad.push(`status 非法（只能是 ${[...STATUSES].join(' / ')}）`);
  if (!Array.isArray(j.verify) || !j.verify.length) bad.push('verify 必须是非空数组（怎么算做完）');
  if (!j.updatedAt || !Number.isFinite(Date.parse(j.updatedAt))) bad.push('updatedAt 缺失或无法解析');
  // from/to（2026-12-12，N10）：光有 traceId 只能证明"同一件事串得起来"，
  // 回答不了"这一步是谁交给谁的"。写成自由文本等于没写，所以只认 roles.json 里的角色名。
  for (const f of ['from', 'to']) {
    const v = String(j[f] || '').trim();
    if (!v) bad.push(`${f} 必填（谁交给谁，用 roles.json 里的角色名）`);
    else if (ROLES.size && !ROLES.has(v)) bad.push(`${f}=${v} 不是已知角色（可用：${[...ROLES].join(' / ')}）`);
  }
  // traceId 选填，但写了就必须是 trace.mjs 发的格式（否则事件流里对不上，等于占位说谎）
  if (j.traceId !== undefined && !/^t-\d{8}-[0-9a-f]{6}$/.test(String(j.traceId))) {
    bad.push('traceId 格式不对（应形如 t-20261212-a1b2c3，用 node scripts/trace.mjs new 生成）');
  }
  for (const f of ARRAY_FIELDS) {
    if (j[f] !== undefined && !Array.isArray(j[f])) bad.push(`${f} 必须是数组（写成字符串等于没写）`);
  }
  // 状态流转：终态不可改；非终态只走白名单
  const cur = String(j.status);
  const prev = ledger[id] && ledger[id].status;
  if (prev && STATUSES.has(cur) && cur !== prev) {
    if (TERMINAL.has(prev)) bad.push(`终态不可再改（原 ${prev}，现 ${cur}）—— 已完成的任务要重开，请新建一张单`);
    else if (!(ALLOWED[prev] && ALLOWED[prev].has(cur))) bad.push(`非法状态流转 ${prev} → ${cur}（允许：${[...(ALLOWED[prev] || [])].join(' / ') || '无'}）`);
  }
  if (STATUSES.has(cur)) ledger[id] = { status: cur, seenAt: new Date().toISOString() };
  cards.push({ id, status: j.status || '-', traceId: j.traceId || '', goal: String(j.goal || '').slice(0, 40), ok: !bad.length });
  if (bad.length) problems.push({ file: rel, why: bad.join('；') });
}

// 落账本（只记 taskId→状态，供下次判断"终态有没有被改"）
try {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(ledger, null, 2));
} catch { /* 写不进账本就少一层保护，不影响本次结论 */ }

const report = {
  ok: !problems.length,
  dir: path.relative(ROOT, DIR) || DIR,
  days: DAYS,
  count: cards.length,
  withTrace: cards.filter((c) => c.traceId).length,
  cards,
  problems,
};

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

console.log(`交接单体检 — ${report.dir}（最近 ${DAYS} 天）`);
console.log(`  有效单 ${cards.length} 张${problems.length ? `，有 ${problems.length} 处问题` : '，全部合规'}`);
for (const c of cards) console.log(`    ${c.ok ? '✓' : '✗'} ${c.id}  [${c.status}]  ${c.goal}`);
for (const p of problems) console.log(`  ✗ ${p.file}：${p.why}`);
if (!cards.length) console.log('  （最近没有交接单。长任务收尾应写 handoff/<taskId>.json，见 docs/交接单规范-20261212.md）');
process.exit(report.ok ? 0 : 1);
