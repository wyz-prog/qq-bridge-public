#!/usr/bin/env node
/**
 * spec 闸（scripts/spec-gate.mjs）的负向测试：闸必须真的会红。
 *
 * 这个文件存在的理由：本轮已经踩过一次坑——比对脚本里找常量块的正则写错了名字，
 * 结果「阈值比对」整段被静默跳过，而脚本仍然输出 ✓ 并 exit 0（假绿）。
 * 所以每一条判据都要有一条「故意让它坏」的用例来证明它确实拦得住。
 * 2026-12-18 起被测对象是通用引擎 spec-gate.mjs（管家与守护两份 spec 共用），
 * 原命令名 check-butler-spec.mjs 只剩一层转发壳，所以这里直接打引擎。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'spec-gate.mjs');
const REAL_BUTLER = path.join(ROOT, 'scripts', 'butler.mjs');
const REAL_SPEC = path.join(ROOT, 'docs', 'butler-checks.spec.json');
const REAL_GUARD = path.join(ROOT, 'scripts', 'dsh-guard.mjs');
const GUARD_SPEC = path.join(ROOT, 'docs', 'guard-checks.spec.json');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-gate-'));
const butlerSrc = fs.readFileSync(REAL_BUTLER, 'utf8');
const guardSrc = fs.readFileSync(REAL_GUARD, 'utf8');
const specSrc = JSON.parse(fs.readFileSync(REAL_SPEC, 'utf8'));
const guardSpecSrc = JSON.parse(fs.readFileSync(GUARD_SPEC, 'utf8'));

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${extra ? ` —— ${extra}` : ''}`); }
}

/** 跑闸，返回 { code, out } */
function run({ butler, guard, spec }) {
  const args = [SCRIPT];
  if (butler) args.push('--source', butler);
  if (guard) args.push('--source', guard);
  if (spec) args.push('--spec', spec);
  try {
    const out = execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}
function writeSpec(obj, tag) {
  const p = path.join(TMP, `${tag}.json`);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return p;
}
function writeSrc(text, tag) {
  const p = path.join(TMP, `${tag}.mjs`);
  fs.writeFileSync(p, text, 'utf8');
  return p;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

console.log('# 正例');
{
  const r = run({ spec: REAL_SPEC });
  ok('真实文件：exit 0', r.code === 0, `exit=${r.code}`);
  ok('真实文件：输出一一对应', r.out.includes('一一对应'), r.out.trim().split('\n').pop());
}

console.log('# 代码里多了没声明的检查项');
{
  const butler = writeSrc(butlerSrc + `\ncheck('brand-new-check', '新检查', 'OK', 'x');\n`, 'extra');
  const r = run({ butler, spec: REAL_SPEC });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出未声明项名', r.out.includes('brand-new-check') && r.out.includes('没声明'), r.out.trim());
}

console.log('# 声明里有、代码里没有（废声明）');
{
  const spec = clone(specSrc);
  spec.checks.push({ id: 'ghost-check', title: '幽灵', source: '无', ok: '永远 OK', why: '测试用' });
  const r = run({ butler: REAL_BUTLER, spec: writeSpec(spec, 'ghost') });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出废声明名', r.out.includes('ghost-check') && r.out.includes('废声明'), r.out.trim());
}

console.log('# 阈值被悄悄放宽');
{
  const spec = clone(specSrc);
  spec.thresholds.tmpWarnMB = 4096;
  const r = run({ butler: REAL_BUTLER, spec: writeSpec(spec, 'thr') });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出 tmpWarnMB 漂移', r.out.includes('tmpWarnMB') && r.out.includes('阈值不一致'), r.out.trim());
}

console.log('# 声明项缺必填字段');
{
  const spec = clone(specSrc);
  delete spec.checks[0].why;
  const r = run({ butler: REAL_BUTLER, spec: writeSpec(spec, 'noWhy') });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出缺 why', r.out.includes('缺必填字段 why'), r.out.trim());
}

console.log('# 找不到 DEFAULTS 常量块（阈值失去比对对象）');
{
  const butler = writeSrc(butlerSrc.replace(/const DEFAULTS\s*=\s*\{/, 'const RENAMED_BLOCK = {'), 'noDefaults');
  const r = run({ butler, spec: REAL_SPEC });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出 DEFAULTS 找不到', r.out.includes('DEFAULTS'), r.out.trim());
}

console.log('# 阈值键在 DEFAULTS 里不存在');
{
  const spec = clone(specSrc);
  spec.thresholds.ghostThreshold = 7;
  const r = run({ butler: REAL_BUTLER, spec: writeSpec(spec, 'ghostThr') });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出该阈值无对应项', r.out.includes('ghostThreshold'), r.out.trim());
}

console.log('# 守护 spec（const 模式）正例');
{
  const r = run({ spec: GUARD_SPEC });
  ok('真实文件：exit 0', r.code === 0, `exit=${r.code}`);
  ok('14 条阈值全部对得上', r.out.includes('阈值 14/14'), r.out.trim());
}

console.log('# 守护的阈值被悄悄改（代码改了、spec 没改）');
{
  const guard = writeSrc(guardSrc.replace('const COOLDOWN_MS = 120000;', 'const COOLDOWN_MS = 30000;'), 'guardCool');
  const r = run({ guard, spec: GUARD_SPEC });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出 COOLDOWN_MS 不一致', r.out.includes('COOLDOWN_MS') && r.out.includes('阈值不一致'), r.out.trim());
}

console.log('# 守护的比例判据被放宽（CTX_WARN_RATIO 0.92 → 0.99）');
{
  const guard = writeSrc(guardSrc.replace('const CTX_WARN_RATIO = 0.92;', 'const CTX_WARN_RATIO = 0.99;'), 'guardRatio');
  const r = run({ guard, spec: GUARD_SPEC });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出 CTX_WARN_RATIO', r.out.includes('CTX_WARN_RATIO'), r.out.trim());
}

console.log('# 守护阈值含变量却没给 expr（无法静态求值必须显式声明表达式）');
{
  const spec = clone(guardSpecSrc);
  delete spec.thresholds.INTERVAL_MS.expr;
  const r = run({ guard: REAL_GUARD, spec: writeSpec(spec, 'noExpr') });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出要补 expr', r.out.includes('INTERVAL_MS') && r.out.includes('expr'), r.out.trim());
}

console.log('# 守护阈值没有说明条目（阈值与 checks 必须一一对应）');
{
  const spec = clone(guardSpecSrc);
  spec.thresholds.NEW_THRESHOLD = 42;
  const r = run({ guard: REAL_GUARD, spec: writeSpec(spec, 'guardNoDoc') });
  ok('exit 1', r.code === 1, `exit=${r.code}`);
  ok('指出缺说明', r.out.includes('NEW_THRESHOLD') && r.out.includes('没有对应的说明条目'), r.out.trim());
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;