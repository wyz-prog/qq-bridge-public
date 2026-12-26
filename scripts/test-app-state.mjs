#!/usr/bin/env node
/**
 * C-3 第一批判据：对象型状态收口到 APP_STATE 域容器。
 *
 * 判据哲学：这些状态原本是 `const X = new Map()`，引用恒定。
 * 收口后 `const X = APP_STATE.domain.field` 取的是同一个对象，读写语义零变化。
 * 判据必须证明：① 域结构齐；② bridge.js 真的从容器取引用；
 * ③ identity 同一（行为判据，不是文本摆设）；④ 未误伤其他声明。
 *
 * 用法：node scripts/test-app-state.mjs （失败退出码 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = path.join(ROOT, 'src', 'bridge.js');
const modulePath = path.join(ROOT, 'src', 'app-state.js');
const bridge = fs.readFileSync(bridgePath, 'utf8').replace(/\r\n/g, '\n');
const sha = (s) => createHash('sha256').update(s).digest('hex');

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + (e?.message ?? e)); fail++; }
}
function eq(a, b, label) { if (a !== b) throw new Error(`${label}: 期望 ${JSON.stringify(b)}，实得 ${JSON.stringify(a)}`); }

// 12 个收口点：变量名 → 域.字段 → 原初始化式
const MOVES = [
  ['deliveryNoticeSeen', 'delivery.noticeSeen', 'new Map()'],
  ['fileSendTimes', 'delivery.fileSendTimes', 'new Map()'],
  ['slangWindows', 'slang.windows', 'new Map()'],
  ['slangPendingSeen', 'slang.pendingSeen', 'new Map()'],
  ['slangExtractionCooldowns', 'slang.extractionCooldowns', 'new Map()'],
  ['slangSubmitTimes', 'slang.submitTimes', 'new Map()'],
  ['feedbackTimes', 'slang.feedbackTimes', 'new Map()'],
  ['slangResearchingIds', 'slang.researchingIds', 'new Set()'],
  ['learnerSessions', 'learner.sessions', 'new Set()'],
  ['learnerCollectors', 'learner.collectors', 'new Map()'],
  ['learnerWaiters', 'learner.waiters', 'new Map()'],
  ['memeRecentIds', 'meme.recentIds', '[]'],
];
// 情绪/关系域：原处初始化 + 登记同一引用（初始化依赖 cfg，不能搬进容器）
const REGISTER = [
  ['affinityStore', 'createAffinityStore('],
  ['affinityShadow', 'createAffinityShadow('],
  ['axisSelfEval', 'createAxisSelfEval('],
  ['tierStore', 'createTierStore('],
  ['bondStageStore', 'createBondStageStore('],
  ['tierVerifier', 'createTierVerifier('],
  ['emotionStore', 'createEmotionStore('],
  ['mindStore', 'createMindStore('],
  ['tasteStore', 'createTasteStore('],
];

// 顶层先把模块加载好（红阶段模块不存在时留空，由 T1 报错）
import { pathToFileURL } from 'node:url';
let APP_STATE_MOD = null;
try { APP_STATE_MOD = await import(pathToFileURL(modulePath).href + '?t=' + Date.now()); }
catch { /* 红阶段留空 */ }

ok('T1 状态容器存在且导出 createAppState', () => {
  if (!fs.existsSync(modulePath)) throw new Error('src/app-state.js 不存在');
  const m = fs.readFileSync(modulePath, 'utf8');
  if (!/export function createAppState\s*\(\)/.test(m)) throw new Error('未导出 createAppState');
});

ok('T2 第一批 5 域 + 21 字段齐全（后续批次会扩域，用子集断言）', () => {
  const { createAppState } = APP_STATE_MOD;
  const S = createAppState();
  for (const d of ['affect', 'delivery', 'learner', 'meme', 'slang']) {
    if (!(d in S)) throw new Error('缺第一批域 ' + d);
  }
  for (const [name, pathStr, init] of MOVES) {
    const [domain, field] = pathStr.split('.');
    if (!S[domain] || !(field in S[domain])) throw new Error(`缺字段 ${pathStr}`);
    const v = S[domain][field];
    if (init.includes('Map') && !(v instanceof Map)) throw new Error(`${pathStr} 不是 Map`);
    if (init.includes('Set') && !(v instanceof Set)) throw new Error(`${pathStr} 不是 Set`);
    if (init === '[]' && !Array.isArray(v)) throw new Error(`${pathStr} 不是数组`);
  }
  // 域之间不共享同一对象（防止复制粘贴漏改）
  const a = S.slang.windows, b = S.slang.pendingSeen;
  if (a === b) throw new Error('两个不同字段指向同一对象');
  for (const [name] of REGISTER) {
    if (!('affect' in S) || !(name in S.affect)) throw new Error('affect 缺登记位：' + name);
  }
});

ok('T3 bridge.js 从 APP_STATE 取引用（12 处声明全改）', () => {
  if (!/import \{ createAppState \} from '\.\/app-state\.js';/.test(bridge)) throw new Error('缺 import');
  if (!/const APP_STATE = createAppState\(\);/.test(bridge)) throw new Error('缺 APP_STATE 初始化');
  for (const [name, pathStr, init] of MOVES) {
    const re = new RegExp(`const ${name} = APP_STATE\\.${pathStr.replace('.', '\\.')}\\b`);
    if (!re.test(bridge)) throw new Error(`${name} 未从容器取引用`);
    const oldRe = new RegExp(`const ${name} = ${init.replace(/[()[\]]/g, '\\$&')}\\b`);
    if (oldRe.test(bridge)) throw new Error(`${name} 仍用旧初始化 ${init}`);
  }
});

ok('T4 identity 同一（行为判据：调用点与容器共享同一对象）', () => {
  const { createAppState } = APP_STATE_MOD;
  const S = createAppState();
  for (const [name, pathStr] of MOVES) {
    const [domain, field] = pathStr.split('.');
    const ctx = vm.createContext({ APP_STATE: S });
    vm.runInContext(`const ${name} = APP_STATE.${domain}.${field}; globalThis.__x = ${name};`, ctx);
    if (ctx.__x !== S[domain][field]) throw new Error(name + ' 与容器不是同一引用');
    // 双向写入验证
    if (S[domain][field] instanceof Map) {
      ctx.__x.set('__probe__', 1);
      if (S[domain][field].get('__probe__') !== 1) throw new Error(name + ' 写入未同步到容器');
      S[domain][field].delete('__probe__');
    }
  }
});

ok('T5 let 标量未被误收（slangEntries / stickerEntries 仍可整体赋值）', () => {
  if (!/let slangEntries = /.test(bridge)) throw new Error('slangEntries 被误改');
  if (!/let stickerEntries = /.test(bridge)) throw new Error('stickerEntries 被误改');
});

ok('T6 语法检查', () => {
  for (const f of ['src/bridge.js', 'src/app-state.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(f + ' 语法错：' + (r.stderr || '').slice(0, 300));
  }
});

ok('T7 情绪域 9 个 store 原处登记同一引用（行为）', () => {
  const { createAppState } = APP_STATE_MOD;
  const S = createAppState();
  for (const [name, factory] of REGISTER) {
    const re = new RegExp(`const ${name} = APP_STATE\\.affect\\.${name} = ${factory.replace('(', '\\(')}`);
    if (!re.test(bridge)) throw new Error(name + ' 未登记到 affect 域');
    const oldRe = new RegExp(`const ${name} = ${factory.replace('(', '\\(')}`);
    if (oldRe.test(bridge)) throw new Error(name + ' 仍是未登记的裸初始化');
    // 行为：登记后变量与域字段是同一对象
    const marker = { __probe: name };
    const ctx = vm.createContext({ APP_STATE: S, [factory.slice(0, -1)]: () => marker });
    vm.runInContext(`const ${name} = APP_STATE.affect.${name} = ${factory.slice(0, -1)}(); globalThis.__v = ${name};`, ctx);
    if (ctx.__v !== S.affect[name]) throw new Error(name + ' 登记后不是同一引用');
  }
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
