#!/usr/bin/env node
/**
 * C-2 行为判据：at/now 未定义 → 「上一句自我发言归因」被空 catch 静默跳过。
 *
 * 背景（2026-12-10）：bridge.js 的 updateEmotionForMessage 里
 *   const curAt = Number(at) || Number(now) || Date.now();
 * at / now 在该作用域都没有定义。vm 里执行时第一行就抛 ReferenceError，
 * 被紧随其后的空 catch（注释写「归因拿不到就先不判」）吞掉，
 * 于是 selfPrevText / selfPrevAt / selfPrevTone / msgsAfterSelf 永远是初始值。
 * 这不是「容错」，是整段逻辑从未跑过。
 *
 * 做法：不复制逻辑，精确切取 bridge.js 的真实归因块放进 vm 执行；
 * 注入真实依赖的桩，但**故意不注入 at/now**，复现线上作用域。
 * 断言的是行为结果（归因值、detectTone 调用计数），不是「有没有抛错」。
 *
 * 用法：node scripts/test-emotion-at-now.mjs   （失败退出码 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 判据跟着实现走：C-2 外移前归因块在 bridge.js，外移后搬到 emotion-domain.js。
// 两处都找一遍，锚点所在即真实源码，避免「实现搬家」被误报成「判据被改坏」。
const START_MARK = '      try {\n        const stV2 = socialV2.conversations.get(key);';
const END_MARK = '      } catch { /* 归因拿不到就先不判，不影响记账 */ }';
let bridgeSrc = null;
for (const f of ['src/emotion/emotion-domain.js', 'src/bridge.js']) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) continue;
  const t = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  if (t.includes(START_MARK) && t.includes(END_MARK)) { bridgeSrc = t; break; }
}
if (!bridgeSrc) { console.log('  FAIL 找不到归因块真实源码'); process.exit(1); }

let pass = 0;
let fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + (e?.message ?? e)); fail++; }
}
function eq(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: 期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}

// ── 精确切取真实源码（锚点不唯一就当场报错，防止退化成空跑）─────────────
const START = '      try {\n        const stV2 = socialV2.conversations.get(key);';
const END = '      } catch { /* 归因拿不到就先不判，不影响记账 */ }';
function sliceOnce(startMark, endMark, label) {
  const c1 = bridgeSrc.split(startMark).length - 1;
  const c2 = bridgeSrc.split(endMark).length - 1;
  if (c1 !== 1 || c2 !== 1) throw new Error(`${label} 锚点不唯一 start=${c1} end=${c2}`);
  const i = bridgeSrc.indexOf(startMark);
  const j = bridgeSrc.indexOf(endMark, i);
  if (j <= i) throw new Error(label + ' 锚点顺序异常');
  return bridgeSrc.slice(i, j + endMark.length);
}

let cut;
try { cut = sliceOnce(START, END, '上一句自我发言归因块'); }
catch (e) { console.log('  FAIL 切取真实源码 :: ' + e.message); process.exit(1); }

// ── 在 vm 里跑真实归因块，故意不提供 at / now ───────────────────────────
function runAttribution() {
  const t0 = Date.now();
  const msgs = [
    { plain: '前面一句', isSelf: false, time: t0 - 300000 },
    { plain: '上次那句', isSelf: true, time: t0 - 240000 },
    { plain: '插话一', isSelf: false, time: t0 - 180000 },
    { plain: '插话二', isSelf: false, time: t0 - 120000 },
  ];
  const toneCalls = [];
  const ctx = vm.createContext({
    socialV2: { conversations: { get: () => ({ recentMessages: msgs }) } },
    social: { recentMessages: new Map() },
    key: 'private:1',
    detectTone: (t) => { toneCalls.push(String(t)); return { tag: '平静' }; },
    console,
    // at / now 故意不注入——复现线上函数作用域
  });
  const prelude = "var selfPrevText = '', selfPrevAt = 0, selfPrevTone = '', msgsAfterSelf = 0;\n";
  vm.runInContext(prelude + cut, ctx);
  return { ctx, toneCalls };
}

let r = null;
try { r = runAttribution(); }
catch (e) { console.log('  FAIL 归因块可执行 :: ' + (e?.message ?? e)); fail++; }

ok('T1 归因识别上一条自我发言（行为）', () => {
  eq(r.ctx.selfPrevText, '上次那句', 'selfPrevText');
});
ok('T2 上一条自我发言时间戳被记录（行为）', () => {
  if (!Number(r.ctx.selfPrevAt) || Number(r.ctx.selfPrevAt) <= 0) throw new Error('selfPrevAt=' + r.ctx.selfPrevAt);
});
ok('T3 中间插话数 = 2（行为）', () => {
  eq(Number(r.ctx.msgsAfterSelf), 2, 'msgsAfterSelf');
});
ok('T4 读到自我发言后调用 detectTone（行为·证明整段真执行）', () => {
  eq(r.toneCalls.length, 1, 'detectTone 调用次数');
  eq(r.toneCalls[0], '上次那句', 'detectTone 入参');
});
ok('T5 源码里不再有裸 at/now（静态锁死）', () => {
  const bad = cut.match(/const curAt[^\n]*Number\(\s*(?:at|now)\s*\)[^\n]*/g);
  if (bad) throw new Error('裸 at/now 仍在：' + bad.join(' | '));
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
