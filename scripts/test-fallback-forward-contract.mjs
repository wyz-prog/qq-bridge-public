#!/usr/bin/env node
// test-fallback-forward-contract.mjs — reserved2 兜底转发契约的行为级回归。
//
// 为什么要有它：2026-11-10 追本溯源发现，21:03 群聊泄露 / 私聊收尾又回一次 /
// 任务堆积是同一条误判链。静态断言（A30a–A30f）只能保证「源码里有这道闸」，
// 保证不了「现场变量代进去时闸真的关上」。这里从 src/bridge.js **精确切取**
// 真实条件表达式，用现场变量求值 —— 不复制条件、不重写逻辑、锚点漂移立即 fail。
//
// 纯本地、零副作用：不连桥、不发消息、不写任何 state。
// 用法: node scripts/test-fallback-forward-contract.mjs [--json]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';
// 2026-12-21：兜底条件里新引用 isOnlyTextToolCalls（「正文只剩工具调用外壳就不能当人话发」），
// 表达式求值时缺它就 ReferenceError。这里直接用真实现，不手搓假函数——假函数会和源码分叉。
import { isOnlyTextToolCalls } from '../src/text/text-tool-call-salvage.js';

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = bridgeSource();
const JSON_OUT = process.argv.includes('--json');

function sliceExpr(startMark, endMark) {
  const i = src.indexOf(startMark);
  if (i < 0) throw new Error(`源码锚点缺失（条件被改名/挪走）：${startMark}`);
  const j = src.indexOf(endMark, i);
  if (j < 0) throw new Error(`源码锚点缺失（终点）：${endMark}`);
  return src.slice(i, j + endMark.length).replace(/;\s*$/, '');
}

// 兜底转发准入：起点是条件第一行，终点是零未读闸的闭括号。
const FB = sliceExpr(
  "currentMode === 'reserved2' && !sendToolSucceeded && !nonReplyInfo.nonReply",
  'stTurnPre.unread.length > 0)'
);
// emptyTurn 纠偏重投准入：整条 let 赋值表达式。
// 2026-11-16 修锚点：末项已从 `&& !turnClosedByTool` 改成
// `&& (!turnClosedByTool || turnOnlyLooked)`（11-15 治「只 mark_read、答案写在正文里」的漏发），
// 旧终点串现在只匹配到后面 groupNoSend 那一行，切出来的表达式带着整段代码 → 求值必炸。
const ET = sliceExpr('let emptyTurn = ', '&& (!turnClosedByTool || turnOnlyLooked)')
  .replace(/^let emptyTurn =\s*/, '');

function evaluate(expr, vars) {
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(vars), `return (${expr});`)(...Object.values(vars));
}

// 现场公共变量（11-09 21:03:50 群聊回合 / 20:48 私聊回合）
const base = {
  currentMode: 'reserved2',
  sendToolSucceeded: false,
  nonReplyInfo: { nonReply: false },
  replyVerdict: { ok: true, reason: '' },
  salvageLong: false,
  isFarewell: false,
  isSilentMarker: () => false,
  isOnlyTextToolCalls,
  rawTurnText: '看了一圈，没啥非回不可的，刚才 @我那张图没显示出来…',
  drafting: false,
  turnVoided: false,
  turnAnyTool: true,
  turnClosedByTool: true,
  // 2026-11-15 起 emptyTurn 准入门多了这一项（「只调 mark_read、话写在正文里」必须救回来），
  // 表达式里会引用它，缺了 new Function 直接 ReferenceError。
  turnOnlyLooked: false,
  stTurnPre: { unread: new Array(20).fill({}) },
  deliveredTurn: false,
  key: 'private:<qq-id>',
  turnDeliveredSeqs: { has: () => true },
};

const checks = [
  {
    name: '21:03 现场：模型已调 QQ 工具收尾 → 桥不代发正文（防场景复盘外泄）',
    expr: FB,
    vars: { ...base },
    want: false,
  },
  {
    name: '真·零工具回合、有未读、正文像人话 → 仍允许兜底（不误伤漏回补救）',
    expr: FB,
    vars: { ...base, turnAnyTool: false, turnClosedByTool: false },
    want: true,
  },
  {
    name: '工具面掉线 / 会话退役的作废回合 → 不兜底',
    expr: FB,
    vars: { ...base, turnAnyTool: false, turnVoided: true },
    want: false,
  },
  {
    name: '20:48 现场：模型已显式收尾 → 不纠偏重投（防重复回）',
    expr: ET,
    vars: { ...base },
    want: false,
  },
  {
    name: '真漏回（没调收尾工具）→ 仍纠偏重投（不吞掉补救）',
    expr: ET,
    vars: { ...base, turnAnyTool: false, turnClosedByTool: false },
    want: true,
  },
  {
    name: '作废回合 → 不纠偏重投',
    expr: ET,
    vars: { ...base, turnClosedByTool: false, turnVoided: true },
    want: false,
  },
];

let pass = 0;
const results = [];
for (const c of checks) {
  let got;
  try {
    got = evaluate(c.expr, c.vars);
  } catch (error) {
    results.push({ name: c.name, ok: false, detail: `表达式求值失败：${error.message}` });
    continue;
  }
  const ok = got === c.want;
  if (ok) pass += 1;
  results.push({ name: c.name, ok, detail: `期望 ${c.want} / 实得 ${got}` });
}

if (JSON_OUT) {
  console.log(JSON.stringify({ pass, fail: results.length - pass, results }, null, 2));
} else {
  console.log(`兜底转发契约回放 · ${pass}/${results.length}`);
  for (const r of results) console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.name} — ${r.detail}`);
}
process.exitCode = pass === results.length ? 0 : 1;
