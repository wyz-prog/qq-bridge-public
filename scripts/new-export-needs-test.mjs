#!/usr/bin/env node
// new-export-needs-test — 前置闸（2026-12-20，第 20 道）。
//
// 为什么要有它：覆盖率棘轮是**事后**判据——搬家切片把并行会话的新功能一起搬进来，
// src 里的导出函数分母变大而分子没动，几十分钟后 CI 才判「跌了」。
// 2026-12-20 的 islands-peel-1（函数 14.29%→13.95%）、bridge-wake-schedule、
// console-routes-library 全是这么被误伤的，每次都要再花一轮去追。
//
// 这道闸把「发现」从 CI 事后 4 分钟提到提交前 3 秒：**你这一笔往 src 里新增了导出函数，
// 但没有任何测试提到它**，就不许提交。
//
// 判据（刻意宽松，只要能真跑起来就行）：
//   新增行里出现 `export function xxx` / `export async function xxx` / `export const xxx = (` /
//   `export const xxx = async`，且 `xxx` 没有出现在任何 scripts/ 下的 test*.mjs 里 → 拦。
//   只查「新增」，改动既有函数不查（那是既有覆盖的事）。
//
// 豁免：scripts/new-export-test-allow.json 里登记 `"src/xxx.js::fnName": "理由"`。
// 适用场景：纯常量/类型导出、只给 CLI 用的转发、或本笔就是先落代码下一笔补测（写明工单）。
//
// 用法：
//   node scripts/new-export-needs-test.mjs            # 查暂存区（pre-commit 用）
//   node scripts/new-export-needs-test.mjs --self-test # 自检判定逻辑（不读仓库）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW_FILE = path.join(ROOT, 'scripts', 'new-export-test-allow.json');

/** 从 unified=0 的 diff 文本里抽出「新增的导出名」→ [{file, name}] */
export function pickNewExports(diffText) {
  const out = [];
  let file = '';
  for (const line of String(diffText || '').split('\n')) {
    const mFile = /^\+\+\+ b\/(.+)$/.exec(line);
    if (mFile) { file = mFile[1]; continue; }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (!/^src\//.test(file) || !/\.(m?js)$/.test(file)) continue;
    const code = line.slice(1);
    const mFn = /^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(code);
    const mConst = /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\b|\([^)]*\)\s*=>|function\b)/.exec(code);
    // 2026-12-20 补：导出的可变注册表（new Set/new Map）也要有测试点名。
    // 起因：这一笔在 src/bridge-chain-resolve.js 加了 `export const BRIDGE_DIRECT_ONLY_PROVIDERS = new Set([...])`，
    // 旧判据只认函数和箭头函数，闸直接放行——可它是**跨模块共享的可变状态**，
    // 谁往里 add/delete 都会改别人行为，恰恰是最该被测试盯住的一类。
    const mReg = /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+(?:Set|Map)\s*\(/.exec(code);
    const name = mFn?.[1] || mConst?.[1] || mReg?.[1];
    if (name) out.push({ file, name });
  }
  return out;
}

/** 返回在测试语料里找不到的那些 */
export function findUntested(newExports, corpus, allow = {}) {
  return newExports.filter(({ file, name }) => {
    if (allow[`${file}::${name}`]) return false;
    return !new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(corpus);
  });
}

/** 把所有测试文件拼成一份语料（只读一次，别在循环里反复读盘） */
function loadTestCorpus() {
  const dirs = [path.join(ROOT, 'scripts')];
  const chunks = [];
  const walk = (dir) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!/^test.*\.mjs$/.test(e.name)) continue;
      try { chunks.push(fs.readFileSync(p, 'utf8')); } catch { /* 读不到就当没有 */ }
    }
  };
  for (const d of dirs) walk(d);
  return chunks.join('\n');
}

function readAllow() {
  try { return JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8')); } catch { return {}; }
}

function selfTest() {
  const diff = [
    'diff --git a/src/x.js b/src/x.js',
    '+++ b/src/x.js',
    '+export function alphaThing(a) { return a; }',
    '+export async function betaThing() {}',
    '+export const gammaThing = (x) => x;',
    '+const notExported = 1;',
    '+export const DELTA_CONST = 42;',
    '+export const EPSILON_REGISTRY = new Set(["a"]);',
    '+export const ZETA_LOOKUP = new Map();',
    'diff --git a/scripts/y.mjs b/scripts/y.mjs',
    '+++ b/scripts/y.mjs',
    '+export function scriptSideThing() {}'
  ].join('\n');
  const picked = pickNewExports(diff);
  const names = picked.map((p) => p.name);

  const assert = (cond, msg) => { if (!cond) { console.error(`✗ self-test: ${msg}`); process.exit(1); } };
  assert(names.includes('alphaThing'), '普通函数导出要被抓到');
  assert(names.includes('betaThing'), 'async function 导出要被抓到');
  assert(names.includes('gammaThing'), '箭头函数常量导出要被抓到');
  assert(!names.includes('notExported'), '非导出不许计入');
  assert(!names.includes('DELTA_CONST'), '纯常量导出不算函数，不该被强求测试');
  assert(names.includes('EPSILON_REGISTRY'), '导出的可变注册表（new Set）要被抓到——它是跨模块共享状态');
  assert(names.includes('ZETA_LOOKUP'), '导出的可变注册表（new Map）要被抓到');
  assert(!names.includes('scriptSideThing'), 'scripts/ 下的导出不归这道闸管（那是工具不是被测代码）');
  assert(picked.length === 5, `只该抓到 5 个（3 个函数 + 2 个可变注册表），实际 ${picked.length}: ${names.join(',')}`);

  const corpus = 'import { alphaThing } from "../src/x.js";\nalphaThing(1);';
  const missing = findUntested(picked, corpus);
  assert(missing.length === 4, `被测试提到的应排除（剩 2 函数 + 2 注册表），实际剩 ${missing.length}`);
  assert(!missing.some((m) => m.name === 'alphaThing'), 'alphaThing 已在测试里，不该报');
  assert(missing.some((m) => m.name === 'betaThing'), 'betaThing 没提到，要报');

  const allowed = findUntested(picked, corpus, { 'src/x.js::betaThing': '本笔先落代码，工单 #123 补测' });
  assert(!allowed.some((m) => m.name === 'betaThing'), '白名单要生效');

  console.log('✓ new-export-needs-test self-test：11 条断言通过');
}

function main() {
  if (process.argv.includes('--self-test')) { selfTest(); return; }

  let diff = '';
  try {
    diff = execFileSync('git', ['diff', '--cached', '--unified=0', '--', 'src/'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  } catch (e) {
    console.error(`[新增导出闸] 读不到暂存区 diff：${e?.message ?? e}`);
    process.exit(2);
  }
  const picked = pickNewExports(diff);
  if (!picked.length) {
    console.log('[新增导出闸] ✓ 这一笔没在 src/ 新增导出函数');
    return;
  }
  const corpus = loadTestCorpus();
  const missing = findUntested(picked, corpus, readAllow());
  if (!missing.length) {
    console.log(`[新增导出闸] ✓ 新增 ${picked.length} 个导出，测试里都有提到`);
    return;
  }
  console.error(`[新增导出闸] ✗ 新增了 ${picked.length} 个导出，其中 ${missing.length} 个没有任何测试提到：`);
  for (const { file, name } of missing) console.error(`    ${file} :: ${name}`);
  console.error('');
  console.error('  为什么拦：这类新增会让覆盖率棘轮的分母变大而分子不动，几十分钟后 CI 才判「跌了」，');
  console.error('  2026-12-20 的 islands-peel-1 / bridge-wake-schedule 就是这么被反复误伤、再花一轮去追的。');
  console.error('  修法：在 scripts/test-*.mjs 里至少提到一次（调用或断言）；');
  console.error('       确属无需直测的（纯常量、只给 CLI 的转发），登记进 scripts/new-export-test-allow.json。');
  process.exit(1);
}

main();