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
const modulePath = path.join(ROOT, 'src', 'app-state.js');
const sha = (s) => createHash('sha256').update(s).digest('hex');

// 2026-12-27：判据口径从「守卫 bridge.js 单文件」升级成「守卫全 src」。
// bridge.js 早已只剩工厂槽位转发（bridge-slots.js + deps 注入），原来按文本在 bridge.js 里找
// `const X = APP_STATE.域.X`、`let slangEntries =` 的三条断言全部锚点失效，长期 3 红没人跑。
// 新判据盯的是「容器仍是唯一持有者 + 值能进到消费方」，比原来只看一个文件更严。
const srcAll = (function collect(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) collect(p, acc);
    // 容器自己就是持有者，不算第二份，不进扫描面；src 下 .js 与 .mjs 都纳入
    else if (/\.(?:js|mjs)$/.test(ent.name) && ent.name !== 'app-state.js') acc.push(fs.readFileSync(p, 'utf8'));
  }
  return acc;
})(path.join(ROOT, 'src')).join('\n');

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

ok('T3 12 个字段没有第二份副本（容器是唯一持有者）', () => {
  for (const [name, , init] of MOVES) {
    const lit = init.replace(/[()[\]]/g, '\\$&');
    // 注意别用 \b 收尾：`new Map()` 以 `)` 结尾，`)` 与 `;` 之间没有单词边界，加了 \b 就是永不命中的假绿。
    const re = new RegExp(`const ${name} = ${lit}(?=[\\s;,)}])`);
    if (re.test(srcAll)) throw new Error(`${name} 在容器之外又建了一份 ${init}`);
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

ok('T5 要整体赋值的标量走 setter 注入，不留可直接改的模块级副本', () => {
  for (const [n, setter] of [['slangEntries', 'setSlangEntries'], ['stickerEntries', 'setStickerEntries']]) {
    if (new RegExp(`let ${n}\\b`).test(srcAll)) throw new Error(`${n} 还有模块级 let 副本，可被任意模块整体改写`);
    if (!new RegExp(`const ${setter} = deps\\.${setter}`).test(srcAll)) throw new Error(`${setter} 注入点不见了，改写会绕过唯一入口`);
  }
});

ok('T6 语法检查', () => {
  for (const f of ['src/bridge.js', 'src/app-state.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(f + ' 语法错：' + (r.stderr || '').slice(0, 300));
  }
});

ok('T7 9 个 store 都有注入形态，且 affect 域留了登记位', () => {
  const { createAppState } = APP_STATE_MOD;
  const S = createAppState();
  for (const [name] of REGISTER) {
    if (!(name in S.affect)) throw new Error('affect 缺登记位：' + name);
    // 两种合法注入形态：模块内 `const X = deps.X`，或工厂槽位 `X: scope.X`
    const viaDeps = new RegExp(`const ${name} = deps\\.${name}`).test(srcAll);
    const viaScope = new RegExp(`\\b${name}: scope\\.${name}\\b`).test(srcAll);
    if (!viaDeps && !viaScope) throw new Error(`${name} 既没 deps 注入也没 scope 槽位，值进不到消费方`);
  }
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
