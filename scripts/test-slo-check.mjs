#!/usr/bin/env node
// scripts/slo-check.mjs 的自测：判据必须能红（连续超预算）、也必须能不红（只超一次）。
import { judgeStep, summarize, readRuns } from './slo-check.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0;
let fail = 0;
function ok(name, cond) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`);
  }
}

const B = 1000;

ok('全在预算内 → ok', judgeStep([100, 200, 300], B).level === 'ok');
ok('只超一次 → warn，不红', judgeStep([100, 200, 1500], B).level === 'warn');
ok('连续两次超 → 红', judgeStep([100, 1200, 1300], B).level === 'fail');
ok('曾经超、后来降回 → ok（不许翻旧账）', judgeStep([5000, 1200, 300], B).level === 'ok');
ok('样本不足 2 次 → skip，不下结论', judgeStep([5000], B).level === 'skip');
ok('没设预算 → skip', judgeStep([1, 2, 3], 0).level === 'skip');
ok('正好等于预算不算超', judgeStep([100, B, B], B).level === 'ok');
ok('空序列不崩', judgeStep([], B).level === 'skip');
ok('连续 3 次也只报一次红，且 over 计数对', judgeStep([1200, 1300, 1400], B).over === 3);

// 汇总：任一 fail 即整体 fail；只有 warn 时整体 warn
const runs = [
  { steps: { a: 100, b: 100 }, totalMs: 200 },
  { steps: { a: 110, b: 1200 }, totalMs: 1310 },
  { steps: { a: 120, b: 1300 }, totalMs: 1420 },
];
const s = summarize(runs, { steps: { a: 1000, b: 1000 }, totalMs: 5000 });
ok('汇总：b 连续超 → 整体 fail', s.level === 'fail');
ok('汇总：超预算的步骤被点名', s.rows.find((r) => r.id === 'b').level === 'fail');
ok('汇总：没超的步骤仍是 ok', s.rows.find((r) => r.id === 'a').level === 'ok');
ok('汇总：合计也参与判定', s.rows.some((r) => r.id === '__total__'));

// 账本读取：坏行、空行不许把整个账本搞崩
const tmp = path.join(os.tmpdir(), `slo-hist-${process.pid}.jsonl`);
fs.writeFileSync(tmp, '{"steps":{"a":1}}\n\n不是 json\n{"steps":{"a":2}}\n', 'utf8');
ok('账本里的坏行被跳过而不是崩', readRuns(tmp).length === 2);
fs.rmSync(tmp, { force: true });

console.log(`\n${fail ? '✗' : '✓'} ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);