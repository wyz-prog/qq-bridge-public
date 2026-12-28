// C-1 判据：8 组逐字节真重复工具收口到 shared-utils.js，调用点保持原样
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = 'D:/qq-bridge';
const SRC = path.join(ROOT, 'src');
// P1 后 autonomous-* 族在 src/autonomous/、memory-* 族在 src/memory/ 子目录，其余仍在 src 根
const SUBDIR = { 'memory-tiers.js': 'memory', 'emotion-lib.js': 'emotion', 'experience-lib.js': 'experience', 'experience-metabolism.js': 'experience' };
const srcPath = (file) => file.startsWith('autonomous-')
  ? path.join(SRC, 'autonomous', file)
  : SUBDIR[file] ? path.join(SRC, SUBDIR[file], file) : path.join(SRC, file);
const BAK = '/home/user/WorkBuddy/2026-12-09-15-39-21/backup-c1/src';
const SU = path.join(SRC, 'shared-utils.js');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// 源文件 → [[导出名, 本地别名], ...]
const MAP = {
  'autonomous-arc-lib.js': [['clampIntFloor', 'clampInt']],
  'autonomous-plan-lib.js': [['clampIntFloor', 'clampInt'], ['absPathJoin', 'absPath']],
  'autonomous-will-lib.js': [['clampIntFloor', 'clampInt'], ['absPathJoin', 'absPath']],
  'history-catchup.js': [['clampIntRound', 'clampInt']],
  'memory-tiers.js': [['clampIntRound', 'clampInt']],
  'emotion-lib.js': [['numClamped', 'num']],
  'mind/mind-lib.js': [['numClamped', 'num']],
  'expression-guard.js': [['numOrDefault', 'num']],
  'organic-lib.js': [['numOrDefault', 'num']],
  'autonomous-clock-lib.js': [['clampNumLoose', 'clampNum'], ['absPathJoin', 'absPath']],
  'autonomous-needs-lib.js': [['clampNumLoose', 'clampNum'], ['absPathJoin', 'absPath']],
  'autonomous-social-lib.js': [['clampNumLoose', 'clampNum'], ['absPathJoin', 'absPath']],
  'autonomous-mood-lib.js': [['clampNumStrict', 'clampNum']],
  'autonomous-recall-lib.js': [['clampNumStrict', 'clampNum']],
  'experience-lib.js': [['atomicWriteText', 'atomicWrite']],
  'learning-lib.js': [['atomicWriteText', 'atomicWrite']],
  'ocr.mjs': [['withTimeoutUnref', 'withTimeout']],
  'person-detect.mjs': [['withTimeoutUnref', 'withTimeout']],
};

// 原函数体（逐字节，来自改前备份）——用于证明实现保真
const ORIG = {
  clampIntFloor: { name: 'clampInt', text: [
    'function clampInt(v, def, min, max) {',
    '  const n = Number(v);',
    '  if (!Number.isFinite(n)) return def;',
    '  return Math.min(max, Math.max(min, Math.floor(n)));',
    '}',
  ].join('\n') },
  clampIntRound: { name: 'clampInt', text: [
    'function clampInt(value, fallback, min, max) {',
    '  const n = Number(value);',
    '  if (!Number.isFinite(n)) return fallback;',
    '  return Math.min(max, Math.max(min, Math.round(n)));',
    '}',
  ].join('\n') },
  numClamped: { name: 'num', text: [
    'function num(v, fallback, min, max) {',
    '  const n = Number(v);',
    '  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;',
    '}',
  ].join('\n') },
  numOrDefault: { name: 'num', text: [
    'function num(v, dflt = 0) {',
    '  const n = Number(v);',
    '  return Number.isFinite(n) ? n : dflt;',
    '}',
  ].join('\n') },
  clampNumLoose: { name: 'clampNum', text: [
    'function clampNum(v, def, min, max) {',
    '  const n = Number(v);',
    '  if (!Number.isFinite(n)) return def;',
    '  return Math.min(max, Math.max(min, n));',
    '}',
  ].join('\n') },
  clampNumStrict: { name: 'clampNum', text: [
    'function clampNum(v, lo, hi) {',
    '  const n = Number(v);',
    '  if (!Number.isFinite(n)) return null;',
    '  return Math.min(hi, Math.max(lo, n));',
    '}',
  ].join('\n') },
  absPathJoin: { name: 'absPath', text: [
    'function absPath(root, file) {',
    '  return path.isAbsolute(file) ? file : path.join(root || \'\', file);',
    '}',
  ].join('\n') },
  atomicWriteText: { name: 'atomicWrite', text: [
    'function atomicWrite(file, text) {',
    '  fs.mkdirSync(path.dirname(file), { recursive: true });',
    '  const tmp = `${file}.tmp`;',
    '  fs.writeFileSync(tmp, text, \'utf8\');',
    '  fs.renameSync(tmp, file);',
    '}',
  ].join('\n') },
  withTimeoutUnref: { name: 'withTimeout', text: [
    'function withTimeout(promise, ms, label) {',
    '  return Promise.race([',
    '    promise,',
    '    new Promise((_, reject) => {',
    '      const timer = setTimeout(() => reject(new Error(`${label} 超时 ${ms}ms`)), ms);',
    '      timer.unref?.();',
    '    })',
    '  ]);',
    '}',
  ].join('\n') },
};

let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

ok('T1 共享模块存在且 9 个具名导出齐备', () => {
  assert.equal(fs.existsSync(SU), true, 'shared-utils.js 缺失');
  const s = fs.readFileSync(SU, 'utf8');
  for (const k of Object.keys(ORIG)) assert.match(s, new RegExp(`export function ${k}\\s*\\(`), '缺导出 ' + k);
});

let api = null;
try {
  api = await import(pathToFileURL(SU).href + '?t=' + Date.now());
  let n = 0;
  for (const k of Object.keys(ORIG)) { assert.equal(typeof api[k], 'function', k + ' 不可调用'); n++; }
  const wt = await Promise.race([
    api.withTimeoutUnref(Promise.resolve('done'), 1000, 't'),
    new Promise((_, rej) => setTimeout(() => rej(new Error('withTimeout 未 resolve')), 1500)),
  ]);
  assert.equal(wt, 'done');
  console.log('  PASS T2 模块可加载且 ' + n + ' 个函数可调用（withTimeout 实跑通过）'); pass++;
} catch (e) {
  console.log('  FAIL T2 模块可加载且 9 个函数可调用 :: ' + e.message); fail++;
}

ok('T3 行为黄金值（含边界）', () => {
  assert.equal(api.clampIntFloor(1.9, 0, 0, 10), 1);
  assert.equal(api.clampIntFloor('x', 5, 0, 10), 5);
  assert.equal(api.clampIntFloor(99, 0, 0, 10), 10);
  assert.equal(api.clampIntRound(1.6, 0, 0, 10), 2);
  assert.equal(api.clampIntRound('x', 5, 0, 10), 5);
  assert.equal(api.numClamped(1.5, 7, 0, 10), 1.5);
  assert.equal(api.numClamped('x', 7, 0, 10), 7);
  assert.equal(api.numOrDefault('x', 9), 9);
  assert.equal(api.numOrDefault(undefined), 0);
  assert.equal(api.clampNumLoose('x', 7, 0, 10), 7);
  assert.equal(api.clampNumStrict('x', 0, 10), null);
  assert.equal(api.clampNumStrict(5, 0, 10), 5);
  // Windows 上 path.join 产出反斜杠，期望值跟平台走，判的是「与原实现同语义」而非硬编码字面量
  assert.equal(api.absPathJoin('/a', 'b'), path.join('/a', 'b'));
  assert.equal(api.absPathJoin('/a', '/b'), '/b');
});

ok('T4 实现逐字节保真（还原函数名后 SHA256 与改前一致）', () => {
  const s = fs.readFileSync(SU, 'utf8');
  for (const [exp, o] of Object.entries(ORIG)) {
    const m = new RegExp(`export function ${exp}\\s*\\([\\s\\S]*?\\n\\}`).exec(s);
    assert(m, '找不到实现 ' + exp);
    const restored = m[0].replace(/^export /, '').replace(new RegExp(`^function ${exp}\\(`), `function ${o.name}(`);
    assert.equal(sha(restored), sha(o.text), exp + ' 实现被改动');
  }
});

ok('T5 全部源文件的原函数定义已移除', () => {
  for (const [file, pairs] of Object.entries(MAP)) {
    const s = fs.readFileSync(srcPath(file), 'utf8');
    for (const [, alias] of pairs) {
      assert.equal(new RegExp(`function\\s+${alias}\\s*\\(`).test(s), false, `${file} 仍留 ${alias} 定义`);
    }
  }
});

ok('T6 全部源文件带正确的 import 别名', () => {
  for (const [file, pairs] of Object.entries(MAP)) {
    const s = fs.readFileSync(srcPath(file), 'utf8');
    const names = pairs.map(([e, a]) => `${e} as ${a}`);
    assert.match(s, new RegExp(`import\\s*\\{[^}]*\\b${names[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[^}]*\\}\\s*from\\s*['"](?:\\./|\\.\\./)shared-utils\\.js['"]`), `${file} 缺 ${names[0]}`);
    for (let i = 1; i < names.length; i++) {
      const p = names[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(s, new RegExp(`\\b${p}\\b`), `${file} 缺 ${names[i]}`);
    }
  }
});

// C-4 后经验库把 atomicWrite 的 1 处调用随组6外移到 experience-metabolism.js；
// 调用点守恒要按「原文件 + 外移目标模块」跨文件统计，否则单文件数会假报漂移。
const MOVED_OUT = { 'experience-lib.js': { atomicWrite: ['experience-metabolism.js'] } };
ok('T7 调用点数量保持原样（跨文件当前 = 改前 − 1 处定义）', () => {
  for (const [file, pairs] of Object.entries(MAP)) {
    let cur = fs.readFileSync(srcPath(file), 'utf8');
    const bak = fs.readFileSync(path.join(BAK, file), 'utf8');
    for (const extra of (MOVED_OUT[file]?.atomicWrite || [])) {
      try { cur += '\n' + fs.readFileSync(srcPath(extra), 'utf8'); } catch { /* 模块未建则跳过 */ }
    }
    for (const [, alias] of pairs) {
      const re = new RegExp(`\\b${alias}\\s*\\(`, 'g');
      const a = (bak.match(re) || []).length;
      const b = (cur.match(re) || []).length;
      assert.equal(b, a - 1, `${file} ${alias} 调用点漂移 ${a}→${b}`);
    }
  }
});

ok('T8 全部源文件语法检查通过', () => {
  for (const file of Object.keys(MAP)) {
    const r = spawnSync(process.execPath, ['--check', srcPath(file)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${file}: ${String(r.stderr).slice(0, 180)}`);
  }
});

ok('T9 无孤立 export 残行（export function 删除后不留空壳）', () => {
  for (const file of Object.keys(MAP)) {
    const s = fs.readFileSync(srcPath(file), 'utf8');
    assert.equal(/^export\s*$/m.test(s), false, `${file} 有孤立 export`);
  }
});

console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
