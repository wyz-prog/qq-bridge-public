#!/usr/bin/env node
// LLM-as-judge 判据测试（2026-12-12，N23）
// 要证明的不是"判官多聪明"，而是"这套评测能不能判红"：
//   ① 判得准时 PASS（一致率 100%、翻转 0）
//   ② 判得差时 FAIL（一致率 0%）
//   ③ 有位置偏好时 FAIL（翻转率 100%）——这正是社区说的位置偏差
//   ④ 判官与被评同模型时 exit 2（拒绝自评）
//   ⑤ 没配判官时 exit 2（不许假装跑过）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, 'scripts', 'judge-reply.mjs');
const STUB = path.join(ROOT, 'scripts', 'fixtures', 'judge-stub.mjs');
const GOLD = path.join(ROOT, 'data', 'judge', 'gold-20.jsonl');
let pass = 0;
let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};
const run = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: ROOT, env: { ...process.env } });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* 非 JSON 输出 */ }
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, json: j };
};

console.log('\n【LLM-as-judge 判据】');

ok('金标至少 20 条', fs.readFileSync(GOLD, 'utf8').split('\n').filter(Boolean).length >= 20);

const good = run(['--judge-cmd', `node "${STUB}" --mode correct`, '--json']);
ok('判得准 → PASS（agreement=1 / flip=0）', good.code === 0 && good.json?.pass === true && good.json.agreement === 1 && good.json.flipRate === 0, good.out.slice(0, 300));

const bad = run(['--judge-cmd', `node "${STUB}" --mode wrong`, '--json']);
ok('判得差 → FAIL（agreement=0）', bad.code === 1 && bad.json?.pass === false && bad.json.agreement === 0, bad.out.slice(0, 300));

const biased = run(['--judge-cmd', `node "${STUB}" --mode always-a`, '--json']);
ok('位置偏好 → FAIL（翻转率 100%）', biased.code === 1 && biased.json?.pass === false && biased.json.flipRate === 1, biased.out.slice(0, 300));

const self = run(['--judge-cmd', `node "${STUB}" --mode correct`, '--judge-model', 'm1', '--candidate-model', 'm1', '--json']);
ok('同模型自评 → exit 2', self.code === 2 && /SELF_EVAL/.test(self.out), self.out.slice(0, 200));

const none = run(['--json']);
ok('没配判官 → exit 2', none.code === 2 && /NO_JUDGE/.test(none.out), none.out.slice(0, 200));

fs.rmSync(path.join(os.tmpdir(), 'judge-test-none'), { force: true });
console.log(`\n${fail ? '✗' : '✓'} LLM-as-judge ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
