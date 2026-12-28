#!/usr/bin/env node
// src-change-needs-test — 前置闸（2026-12-20，第 23 道）。
//
// 为什么要有它：覆盖率棘轮是事后判据。并行会话改 src 既有函数体/分支后不带测试，
// 几十秒后 CI 才报「bridge-fns-ledger 行覆盖率跌了 0.18%」「dsh-outage 60.29%→57.75%」。
// 第 20 道（new-export-needs-test）只查「新增导出」，改既有函数体是它的盲区——
// 2026-12-20 那批跌项（bridge-fns-ledger / bridge-stage-10 / dsh-outage /
// outbound-flush-queue）全部落在这个盲区里，每跌一项都要再花一轮去追。
//
// 判据（只拦「被覆盖率盯着的文件」）：
//   1) 暂存区里有 src/*.js|mjs 的逻辑改动（排除纯注释、纯空白行）；
//   2) 该文件的 basename 出现在 scripts/coverage-baseline.json 的 floors 里（= 棘轮盯着它）；
//   3) 同一笔里没有任何 scripts/test-*.mjs 改动；
//   4) 也没给理由。
//   → 拦。
//
// 放行口（二选一，都写清为什么）：
//   - 环境变量 COMMIT_NO_TEST='理由'（≥6 字），与既有的 COMMIT_BATCH 同风格；
//   - scripts/src-change-test-allow.json 里登记 `"src/xxx.js": "理由"`（长期豁免，需定期清）。
//
// 用法：
//   node scripts/src-change-needs-test.mjs             # 查暂存区（pre-commit 用）
//   node scripts/src-change-needs-test.mjs --self-test # 自检判定逻辑，不读仓库
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// --root 只为在临时仓库里真跑判据（自检之外的端到端验证），默认就是本仓库。
const rootArgIdx = process.argv.indexOf('--root');
const ROOT = rootArgIdx > 0 && process.argv[rootArgIdx + 1] ? path.resolve(process.argv[rootArgIdx + 1]) : DEFAULT_ROOT;
const MIN_REASON = 6;

// 纯注释/纯空白的新增行不算逻辑改动（格式化、注释补写不该逼人补测）
function isNoiseLine(raw) {
  const t = raw.replace(/^\+/, '').trim();
  if (!t) return true;
  if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*/') || t.startsWith('*')) return true;
  if (t.startsWith('<!--') || t.startsWith('-->')) return true;
  return false;
}

// 纯判定：给定「暂存文件名列表 + floors 键集合 + 每文件逻辑行数 + 测试是否改 + 理由」
export function judge({ files, floors, logicalByFile, hasTestChange, reason, allow }) {
  const hit = [];
  for (const f of files) {
    if (!/^src\/.*\.(m?js)$/.test(f)) continue;
    if ((logicalByFile[f] || 0) < 1) continue;
    const base = path.basename(f);
    if (!floors.has(base)) continue; // 没被棘轮盯着的新文件交给第 20 道
    if (allow && allow[f]) continue;
    hit.push(f);
  }
  if (hit.length === 0) return { ok: true, hit };
  if (hasTestChange) return { ok: true, hit, via: 'test' };
  if (reason && reason.trim().length >= MIN_REASON) return { ok: true, hit, via: 'reason' };
  return { ok: false, hit };
}

function stageList() {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).filter(Boolean);
}

function logicalCount(file) {
  const d = execFileSync('git', ['diff', '--cached', '-U0', '--', file], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  let n = 0;
  for (const line of d.split(/\r?\n/)) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (isNoiseLine(line)) continue;
    n++;
  }
  return n;
}

function selfTest() {
  const floors = new Set(['a.js', 'b.js']);
  const cases = [
    { name: '改被盯着的文件、没带测试、没理由 → 拦', args: { files: ['src/a.js'], floors, logicalByFile: { 'src/a.js': 3 }, hasTestChange: false }, want: false },
    { name: '带测试 → 放', args: { files: ['src/a.js'], floors, logicalByFile: { 'src/a.js': 3 }, hasTestChange: true }, want: true },
    { name: '带理由 → 放', args: { files: ['src/a.js'], floors, logicalByFile: { 'src/a.js': 3 }, hasTestChange: false, reason: '搬家切片只改 import' }, want: true },
    { name: '理由太短 → 拦', args: { files: ['src/a.js'], floors, logicalByFile: { 'src/a.js': 3 }, hasTestChange: false, reason: '搬家' }, want: false },
    { name: '不在 floors 的新文件 → 放（交给第 20 道）', args: { files: ['src/new.js'], floors, logicalByFile: { 'src/new.js': 9 }, hasTestChange: false }, want: true },
    { name: '纯注释改动 → 放', args: { files: ['src/a.js'], floors, logicalByFile: { 'src/a.js': 0 }, hasTestChange: false }, want: true },
    { name: '登记进豁免表 → 放', args: { files: ['src/b.js'], floors, logicalByFile: { 'src/b.js': 2 }, hasTestChange: false, allow: { 'src/b.js': '纯转发' } }, want: true },
  ];
  let bad = 0;
  for (const c of cases) {
    const r = judge(c.args);
    const pass = r.ok === c.want;
    if (!pass) bad++;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${c.name}`);
  }
  console.log(bad === 0 ? `[src-change-needs-test] ✅ 自检 ${cases.length}/${cases.length}` : `[src-change-needs-test] ❌ 自检 ${bad} 条不符`);
  process.exit(bad === 0 ? 0 : 1);
}

if (process.argv.includes('--self-test')) selfTest();
else {
  const baselinePath = path.join(ROOT, 'scripts', 'coverage-baseline.json');
  const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : { floors: {} };
  const floors = new Set(Object.keys(baseline.floors || {}));
  const allowPath = path.join(ROOT, 'scripts', 'src-change-test-allow.json');
  const allow = fs.existsSync(allowPath) ? JSON.parse(fs.readFileSync(allowPath, 'utf8')) : {};
  const files = stageList();
  const logicalByFile = {};
  for (const f of files) {
    if (!/^src\/.*\.(m?js)$/.test(f)) continue;
    logicalByFile[f] = logicalCount(f);
  }
  const hasTestChange = files.some((f) => /^scripts\/test-.*\.mjs$/.test(f));
  const reason = process.env.COMMIT_NO_TEST || '';
  const r = judge({ files, floors, logicalByFile, hasTestChange, reason, allow });
  if (r.ok) {
    if (r.hit.length && r.via) console.log(`[src-change-needs-test] ✅ ${r.hit.length} 个被盯着的 src 有改动，已由 ${r.via === 'test' ? '同单测试' : '理由'}放行`);
    process.exit(0);
  }
  console.error('[src-change-needs-test] ❌ 这些被覆盖率棘轮盯着的 src 文件有逻辑改动，但这一笔没带任何测试：');
  for (const f of r.hit) console.error(`   - ${f}（逻辑改动 ${logicalByFile[f]} 行）`);
  console.error('');
  console.error('为什么拦：覆盖率闸是事后判据，等你推上去几十秒后 CI 才报「XX 行覆盖率跌了」，');
  console.error('那一轮还得有人再花时间追。改 src 的函数体/分支时，请同单补一次测试。');
  console.error('');
  console.error('修法二选一：');
  console.error('  1) 在 scripts/test-*.mjs 里加一条能走到你改的那几行的用例（推荐）；');
  console.error('  2) 确属不需要测试的（纯搬家/纯转发/纯注释），提交时带上理由：');
  console.error('     $env:COMMIT_NO_TEST=\'搬家切片，测试路径另单同步\'  # 理由 ≥6 字，会进日志');
  process.exit(1);
}