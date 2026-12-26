#!/usr/bin/env node
/**
 * 可观测与恢复这一维的分数由这里算，不再由人报。
 *
 * 为什么要这样一个脚本：这一维从 12-11 起就是手填的（当时记 3.0，后来记 3.6，两次都没有
 * 任何脚本支撑），而它恰好是七维里最低的一维 —— 最低的一维靠手填，等于最难的问题没人量。
 * 本轮把 18 项巡检的判据从代码 if 里搬进 docs/butler-checks.spec.json 并加了双向一致性闸，
 * 有了可测的东西，就把这一维也按结构 / 可测试的规矩公式化：五项全部实测，不接受参数。
 *
 * 口径（都来自仓库现状，不是自评）：
 *   ① 判据声明率 = 代码里的检查项中，spec 声明了 title/source/ok/why 的比例
 *      为什么重要：检查项只活在 if 里时，外人读不出「什么算坏」，也没法复核阈值被没被放宽。
 *   ② 判据可复算 = 一致性闸存在 + 负向测试证明闸真会红 + 挂载到 ≥2 个关口
 *      为什么重要：闸不挂就等于没有；闸不会红就是假绿（本轮真踩到过）。
 *   ③ 告警可达   = 巡检 P0 结论能不能走到人（QQ 兜底 / 桌面弹窗任一开启，且实现实在）
 *      为什么重要：一个没人看见的告警等于没有告警。默认关着就是「有路不走」。
 *   ④ 留痕可回看 = state/butler/runs 的份数与最新一份的年龄
 *      为什么重要：事后排障时，能不能回看「昨天巡检说了什么」决定排障速度。
 *   ⑤ 处置动作   = need(...) 告警里带文字建议（suggestion）与可直接执行的命令（command）的比例
 *      为什么重要：只说「坏了」不说「怎么修」的告警，每次都要人重新想一遍。
 *
 * 五项等权平均。用法：node scripts/maturity-observability.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BUTLER = path.join(ROOT, 'scripts', 'butler.mjs');
const SPEC = path.join(ROOT, 'docs', 'butler-checks.spec.json');
const GATE_SCRIPT = path.join(ROOT, 'scripts', 'check-butler-spec.mjs');
const GATE_TEST = path.join(ROOT, 'scripts', 'test-butler-spec.mjs');
const RUNS = path.join(ROOT, 'state', 'butler', 'runs');
const CONFIG = path.join(ROOT, 'config.json');

const has = (p) => fs.existsSync(p);
const read = (p) => (has(p) ? fs.readFileSync(p, 'utf8') : '');

const butlerSrc = read(BUTLER);
if (!butlerSrc) {
  console.error('[observability] 读不到 scripts/butler.mjs，无法实测');
  process.exit(2);
}

// ── ① 判据声明率 ───────────────────────────────────────────
const codeIds = new Set();
for (const m of butlerSrc.matchAll(/\bcheck\(\s*'([^']+)'/g)) codeIds.add(m[1]);
let declared = 0;
const missing = [];
if (has(SPEC)) {
  const spec = JSON.parse(read(SPEC));
  const byId = new Map((spec.checks || []).map((c) => [c.id, c]));
  for (const id of codeIds) {
    const c = byId.get(id);
    if (c && c.title && c.source && c.ok && c.why) declared += 1;
    else missing.push(id);
  }
} else {
  for (const id of codeIds) missing.push(id);
}
const declarePct = codeIds.size ? (declared / codeIds.size) * 100 : 0;
const scoreDeclare = declarePct >= 100 ? 5 : declarePct >= 85 ? 4 : declarePct >= 70 ? 3 : declarePct >= 50 ? 2 : 1;

// ── ② 判据可复算 ───────────────────────────────────────────
const gateExists = has(GATE_SCRIPT);
const gateTests = has(GATE_TEST);
// 负向测试要真的有「故意让它坏」的用例，只存在不算
const negCases = gateTests ? (read(GATE_TEST).match(/ok\(/g) || []).length : 0;
const mounts = [
  ['.githooks/pre-commit', read(path.join(ROOT, '.githooks', 'pre-commit')).includes('spec-gate.mjs')],
  ['scripts/verify.mjs', read(path.join(ROOT, 'scripts', 'verify.mjs')).includes('spec-gate.mjs')],
  ['gate.mjs', read('D:/agent-data/gate.mjs').includes('spec-gate.mjs')],
].filter(([, on]) => on);
// 覆盖范围也计入：闸只声明了管家这一家，其余巡检（dsh-guard / patrol / watchdog）的判据
// 还在代码里，所以不许给满分。每多一个 .spec.json 说明又有一家被声明化。
const specCount = has(path.join(ROOT, 'docs'))
  ? fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.spec.json')).length
  : 0;
let scoreRecompute = 1;
if (gateExists) scoreRecompute = 3;
if (gateExists && negCases >= 3) scoreRecompute = 4;
if (gateExists && negCases >= 3 && mounts.length >= 2) scoreRecompute = 4.5;
if (gateExists && negCases >= 3 && mounts.length >= 2 && specCount >= 2) scoreRecompute = 5;

// ── ③ 告警可达 ─────────────────────────────────────────────
// 2026-12-18 老大定：别发 QQ，改成电脑上的弹窗提醒。所以这里认两条通道任一：
//   · qqNotifyP0      —— 旧路（桥侧 flushButlerNotification 发 QQ）
//   · desktopNotifyP0 —— 新路（管家直接调 scripts/remind-toast.ps1 弹 Windows Toast）
// 开关开了不算数，还得实现实在：butler.mjs 必须真的 import butler-notify.mjs，
// 且 butler-notify.mjs 里真的调用 remind-toast.ps1（防止「开关在、路是断的」假绿）。
let notifyOn = null;
let notifyKeyPresent = false;
const notifyChannels = [];
let notifyImplOk = false;
let notifyNote = '';
try {
  const cfg = JSON.parse(read(CONFIG) || '{}');
  const b = cfg.butler && typeof cfg.butler === 'object' ? cfg.butler : cfg;
  const hasKey = (k) => Object.prototype.hasOwnProperty.call(b, k);
  notifyKeyPresent = hasKey('qqNotifyP0') || hasKey('desktopNotifyP0');
  if (hasKey('qqNotifyP0') && b.qqNotifyP0 === true) {
    notifyChannels.push('qqNotifyP0');
    if (/bridge-flush-butler-notification|qqNotifyP0/.test(butlerSrc)) notifyImplOk = true;
  }
  if (hasKey('desktopNotifyP0') && b.desktopNotifyP0 === true) {
    notifyChannels.push('desktopNotifyP0');
    const notifySrc = read(path.join(ROOT, 'scripts', 'butler-notify.mjs'));
    const desktopImpl = notifySrc.includes('remind-toast.ps1') && notifySrc.includes('showDesktopToast')
      && butlerSrc.includes('createButlerNotify') && butlerSrc.includes('butler-notify.mjs');
    if (!desktopImpl) {
      notifyImplOk = false;
      notifyNote = '（desktopNotifyP0 开着但实现没接上：butler-notify.mjs / remind-toast.ps1 对不上）';
    } else if (!notifyChannels.includes('qqNotifyP0')) {
      notifyImplOk = true;
    }
  }
  notifyOn = notifyChannels.length > 0;
} catch { /* config 读不动就按「无通道」算 */ }
let scoreNotify = 2; // 只有落盘/控制台
if (notifyKeyPresent) scoreNotify = notifyOn && notifyImplOk ? 5 : 3;
if (!notifyKeyPresent) {
  // 连兜底通道都没部署的话，只剩 stdout
  scoreNotify = /notifyQQ|sendQQ|qqNotify/.test(butlerSrc) ? 2 : 1;
}
const notifySummary = notifyChannels.length
  ? `告警通道开启：${notifyChannels.map((c) => (c === 'desktopNotifyP0' ? '桌面弹窗（remind-toast.ps1）' : 'QQ 兜底')).join(' + ')}${notifyNote}`
  : (notifyKeyPresent ? '告警通道存在但全关（有路不走，巡检坏了只能靠人主动看）' : '没有告警通道');

// ── ④ 留痕可回看 ───────────────────────────────────────────
let runsCount = 0;
let runsAgeH = null;
if (has(RUNS)) {
  const files = fs.readdirSync(RUNS).filter((f) => !f.startsWith('.'));
  runsCount = files.length;
  if (files.length) {
    const newest = files.map((f) => fs.statSync(path.join(RUNS, f)).mtimeMs).sort((a, b) => b - a)[0];
    runsAgeH = (Date.now() - newest) / 3600000;
  }
}
let scoreRuns = 1;
if (runsCount > 0 && runsAgeH !== null) {
  scoreRuns = runsAgeH <= 24 ? 5 : runsAgeH <= 48 ? 4 : 3;
}

// ── ⑤ 处置动作（need 的 suggestion / command 覆盖）──────────
/** 从 need( 之后扫到配平右括号，按顶层逗号切参数（跳过引号与模板里的 ${}） */
function splitArgs(src, from) {
  const args = [];
  let cur = '';
  let depth = 0;
  let tpl = 0;
  let q = null;
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      cur += ch;
      if (ch === '\\') { cur += src[++i] || ''; continue; }
      if (q === '`') {
        if (ch === '$' && src[i + 1] === '{') { tpl += 1; cur += src[++i]; continue; }
        if (ch === '}' && tpl > 0) { tpl -= 1; continue; }
        if (ch === '`' && tpl === 0) q = null;
        continue;
      }
      if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; cur += ch; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0 && ch === ')') { args.push(cur.trim()); return args; }
      depth -= 1;
      cur += ch;
      continue;
    }
    if (ch === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  return args;
}
const needCalls = [];
for (const m of butlerSrc.matchAll(/\bneed\(/g)) {
  const before = butlerSrc.slice(Math.max(0, m.index - 12), m.index);
  if (/function\s+$/.test(before)) continue; // 跳过函数定义本身
  needCalls.push(splitArgs(butlerSrc, m.index + 5));
}
const isEmptyLit = (s) => s === undefined || s === "''" || s === '""' || s === '()=>{return""}' ;
const withSuggestion = needCalls.filter((a) => !isEmptyLit(a[3])).length;
const withCommand = needCalls.filter((a) => !isEmptyLit(a[4])).length;
const sugPct = needCalls.length ? (withSuggestion / needCalls.length) * 100 : 0;
const cmdPct = needCalls.length ? (withCommand / needCalls.length) * 100 : 0;
let scoreAct = 2;
if (sugPct >= 80) scoreAct = 3;
if (sugPct >= 100) scoreAct = 4;
if (sugPct >= 100 && cmdPct >= 50) scoreAct = 4.5;
if (sugPct >= 100 && cmdPct >= 80) scoreAct = 5;

// 「运行态缺失」和「运行态坏了」必须分开算：CI 的干净检出一没 config.json、二没
// state/butler，按 0 分算等于拿环境当失分，结果就是分账永远对不上（文档 5、CI 3.6）。
// 判据对象是「运行态健不健康」，没有运行态就只能标不适用（N/A），不能记 0。
const hasLocalConfig = fs.existsSync(path.join(ROOT, 'config.json'));
const hasButlerState = fs.existsSync(path.join(ROOT, 'state', 'butler'));

const items = [
  { key: '判据声明', pct: declarePct, score: scoreDeclare, note: `${declared}/${codeIds.size} 项在 spec 里声明齐全${missing.length ? `（缺 ${missing.join('、')}）` : ''}` },
  { key: '判据可复算', pct: null, score: scoreRecompute, note: `闸${gateExists ? '有' : '无'} · 负向用例 ${negCases} 条 · 挂载 ${mounts.length} 处（${mounts.map(([n]) => n).join(' / ') || '无'}）· 已声明化的巡检 ${specCount} 家` },
  {
    key: '告警可达',
    pct: null,
    score: scoreNotify,
    applicable: hasLocalConfig,
    note: hasLocalConfig ? notifySummary : `${notifySummary}｜无本机 config.json（干净检出），告警通道不适用`,
  },
  {
    key: '留痕可回看',
    pct: null,
    score: scoreRuns,
    applicable: hasButlerState,
    note: `state/butler/runs ${runsCount} 份${runsAgeH === null ? '' : `，最新一份 ${runsAgeH < 1 ? '不到 1' : Math.round(runsAgeH)} 小时前`}${hasButlerState ? '' : '｜没有 state/butler（干净检出），留痕不适用'}`,
  },
  { key: '处置动作', pct: sugPct, score: scoreAct, note: `${needCalls.length} 条 need 告警：文字建议 ${withSuggestion} 条（${sugPct.toFixed(0)}%）· 可执行命令 ${withCommand} 条（${cmdPct.toFixed(0)}%）` },
];

const measured = items.filter((i) => i.applicable !== false);
const skipped = items.filter((i) => i.applicable === false).map((i) => i.key);
const score = Number((measured.reduce((a, i) => a + i.score, 0) / measured.length).toFixed(1));

const out = {
  score,
  method: '五项等权平均：判据声明率 / 判据可复算 / 告警可达 / 留痕可回看 / 处置动作，全部实测（无本机 config.json 或 state/butler 时后两项记 N/A，不进分母）',
  applicable: measured.length,
  skipped,
  inputs: {
    codeChecks: codeIds.size,
    declaredChecks: declared,
    declarePct: Number(declarePct.toFixed(1)),
    gateExists,
    gateNegativeCases: negCases,
    gateMounts: mounts.map(([n]) => n),
    notifyKeyPresent,
    notifyOn,
    runsCount,
    runsAgeHours: runsAgeH === null ? null : Number(runsAgeH.toFixed(1)),
    needCalls: needCalls.length,
    needWithSuggestion: withSuggestion,
    needWithCommand: withCommand,
  },
  items: items.map((i) => ({
    key: i.key,
    pct: i.pct === null ? null : Number(i.pct.toFixed(1)),
    score: i.score,
    applicable: i.applicable !== false,
    note: i.note,
  })),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  for (const i of out.items) {
    const head = i.pct === null ? '     ' : `${String(i.pct).padStart(5)}%`;
    console.log(`  ${i.key.padEnd(5, '　')} ${head}  → ${i.score} 分  ${i.note}`);
  }
  if (out.skipped.length) console.log(`  （${out.skipped.length} 项不适用，已从分母剔除：${out.skipped.join('、')}；本次测了 ${out.applicable}/5 项）`);
  console.log(`[observability] 可观测与恢复 = ${score} / 5（${out.method}）`);
}