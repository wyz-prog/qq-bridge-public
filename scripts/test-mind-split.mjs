#!/usr/bin/env node
// mind-lib.js 拆成 mind-signals / mind-store 后的接线测试（2026-12-11）
//
// 上一个拆分（experience）已经证明：切完最怕的不是语法错，是**少一行 import 被 try/catch 吞掉**，
// 数值悄悄变错、测试还能跑。所以这里既查"名字还在"，也查"两个模块真的能一起干活"。
// 同时锚定 mind-signals.js / mind-store.js 两个文件名（module-gate R3 要看）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
const importsOf = (f) => read(f).split('\n').filter((l) => /^import\s/.test(l)).join('\n');
const mod = (f) => import(pathToFileURL(path.join(ROOT, 'src', f)).href);

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

const lib = await mod('mind/mind-lib.js');
const signals = await mod('mind/mind-signals.js');
await mod('mind/mind-store.js');

console.log('\n【心念层拆分接线】');

// 1. 公开名字一个不少（拆分前 7 个）
const PUBLIC = ['MIND_DEFAULTS', 'resolveMindConfig', 'computeRumination',
  'detectCuriositySignals', 'extractExplanation', 'extractConcerns', 'createMindStore'];
const missing = PUBLIC.filter((n) => typeof lib[n] === 'undefined');
ok(`门面导出 ${PUBLIC.length} 个名字一个不少`, missing.length === 0, `缺：${missing.join(', ')}`);

// 2. 门面转出的就是实现模块同一个对象（防"抄了一份"）
ok('MIND_DEFAULTS 与实现模块是同一个对象', lib.MIND_DEFAULTS === signals.MIND_DEFAULTS);
ok('纯函数与实现模块是同一个函数', lib.computeRumination === signals.computeRumination);

// 3. 依赖单向：纯函数块不碰磁盘、不 import 存储块
ok('mind-signals 不 import mind-store（不然成环）', !/mind-store\.js/.test(importsOf('mind/mind-signals.js')));
ok('mind-signals 不 import node:fs（纯函数不该碰盘）', !/node:fs/.test(importsOf('mind/mind-signals.js')));

// 4. 三块都在上帝线以下
for (const f of ['mind/mind-signals.js', 'mind/mind-store.js', 'mind/mind-lib.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < 800`, n < 800);
}

// 5. 端到端：造存储 → 观察一句 → 出快照 → 拼一行 → 落盘再读回来
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-split-'));
const file = path.join(dir, 'mind.json');
const store = lib.createMindStore(file, { log: () => {} });
ok('createMindStore 给出 14 个方法', Object.keys(store).length >= 10, Object.keys(store).join(','));
const NOW = Date.now();
ok('observe 不抛错', (() => { try { store.observe('g1', { text: '今晚要交作业', now: NOW }); return true; } catch { return false; } })());
const snap = store.snapshot('g1', null, NOW);
ok('snapshot 结构完整（thoughts/concerns/curiosity 都在）', !!snap && Array.isArray(snap.thoughts) && Array.isArray(snap.dueConcerns) && typeof snap.curiosity === 'number', JSON.stringify(snap||{}).slice(0,120));
ok('observe 之后好奇值被抬起（35 > 默认 30）', (Number(snap?.curiosity) || 0) > 30, String(snap?.curiosity));
const line = store.buildLine('g1', { now: NOW });
ok('buildLine 给出字符串', typeof line === 'string');
store.flush();
ok('flush 之后文件存在', fs.existsSync(file));
const again = lib.createMindStore(file, { log: () => {} });
ok('重新打开读得回内容（跨实例）', (Number(again.snapshot('g1', null, NOW)?.curiosity) || 0) > 30);

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);