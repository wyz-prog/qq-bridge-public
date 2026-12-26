#!/usr/bin/env node
/**
 * test-kb-verdict.mjs —— 资料可信度与裁决规则（2026-12-07 新建）
 *
 * 锁住三件「静默就会出事」的事：
 *   ① 裁决卡必须被 agent-guide 解析成 verdict 字段——不是复制第二份文案；
 *   ② 入口表拆到独立卡后 entrypoints 不能丢（治超限的副作用）；
 *   ③ 删掉裁决卡的某段 → 对应 verdict 子字段归零（反向证明真解析）。
 *
 * 判据：全绿 exit 0，任一条不成立 exit 1。
 * verify: node scripts/test-kb-verdict.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const KB = path.join(HOME, '.workbuddy', 'kb', 'kb-library.mjs');
const BASE = path.join(HOME, '.workbuddy', 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal', 'knowledge', '00b-Agent与检索');
const RUNBOOK = path.join(BASE, '副卡-Agent资料使用runbook.md');
const VERDICT = path.join(BASE, '副卡-资料可信度与裁决.md');
const ENTRY = path.join(BASE, '副卡-Agent资料入口.md');

function run(args) {
  const r = spawnSync(process.execPath, [KB, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `命令失败：${String(r.stderr).slice(0, 240)}`);
  return r.stdout;
}
let failed = 0;
function ok(name, cond, detail = '') {
  if (cond) console.log(`  ✅ ${name}${detail ? ' · ' + detail : ''}`);
  else { failed += 1; console.log(`  ❌ ${name}${detail ? ' · ' + detail : ''}`); }
}

console.log('\n【1】三张卡都在（拆分治超限 + 裁决独立）');
ok('runbook 卡 < 6144 B（单篇上限）', fs.statSync(RUNBOOK).size < 6144, `${fs.statSync(RUNBOOK).size} B`);
ok('入口卡存在', fs.existsSync(ENTRY));
ok('裁决卡存在', fs.existsSync(VERDICT));

console.log('\n【2】verdict 字段解析（裁决规则 / 推翻旧方案 / 用户质疑时）');
const out = JSON.parse(run(['agent-guide', '--json']));
const v = out.verdict || {};
ok('verdict.rules 非空（≥5 条裁决规则）', Array.isArray(v.rules) && v.rules.length >= 5, `${(v.rules || []).length} 条`);
ok('verdict.override 非空（≥3 条推翻条件）', Array.isArray(v.override) && v.override.length >= 3, `${(v.override || []).length} 条`);
ok('verdict.challenge 非空（用户质疑处理）', Array.isArray(v.challenge) && v.challenge.length >= 1, `${(v.challenge || []).length} 条`);
ok('裁决明确「资料是假设不是圣旨」', v.rules.some((x) => /假设|圣旨|快照/.test(x)));
ok('裁决含「证据要被审 / 防投毒」', v.rules.some((x) => /投毒|免检|被审|交叉/.test(x)));
ok('推翻授权含「有权覆盖」', v.override.some((x) => /有权|授权|覆盖/.test(x)));

console.log('\n【3】拆分不丢入口（治超限的副作用）');
ok('entrypoints 仍 ≥5（入口表拆走但机读补回）', out.entrypoints.length >= 5, `${out.entrypoints.length} 个`);
ok('profiles 仍 ≥5（画像卡不受影响）', out.profiles.length >= 5, `${out.profiles.length} 类`);

console.log('\n【4】反向：删裁决卡整段 → verdict 对应字段归零（证明真解析非硬编码）');
const vc = fs.readFileSync(VERDICT, 'utf8');
const stripped = vc.replace(/^## 推翻旧方案[^\n]*\n[\s\S]*?(?=^## )/m, '');
assert.notEqual(stripped, vc, '反向夹具：推翻段应被删掉');
const tmp = path.join(os.tmpdir(), 'kb-verdict-fake.md');
fs.writeFileSync(tmp, stripped, 'utf8');
try {
  // agent-guide 的 --file 指向 runbook 副本时，拼的是同目录真实裁决卡；
  // 这里把副本放进一个临时目录、并同时放改过的裁决卡，验证解析走的是文件内容。
  const dir = path.join(os.tmpdir(), 'kb-verdict-reverse-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(RUNBOOK, path.join(dir, '副卡-Agent资料使用runbook.md'));
  fs.writeFileSync(path.join(dir, '副卡-资料可信度与裁决.md'), stripped);
  fs.copyFileSync(ENTRY, path.join(dir, '副卡-Agent资料入口.md'));
  fs.copyFileSync(path.join(BASE, '副卡-Agent定制画像.md'), path.join(dir, '副卡-Agent定制画像.md'));
  try {
    const out2 = JSON.parse(run(['agent-guide', '--json', `--file=${path.join(dir, '副卡-Agent资料使用runbook.md')}`]));
    ok('删「推翻旧方案」段 → override 归零', out2.verdict.override.length === 0,
      `override ${out2.verdict.override.length} 条`);
    ok('删推翻段不影响 rules', out2.verdict.rules.length >= 5, `rules ${out2.verdict.rules.length} 条`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
} finally { try { fs.unlinkSync(tmp); } catch {} }

console.log('\n【5】人读模式含裁决段');
const human = run(['agent-guide']);
ok('人读输出含「资料可信度与裁决」标题', /资料可信度与裁决/.test(human));

console.log(`\n${failed === 0 ? '✅ 全绿' : `❌ ${failed} 条失败`}`);
process.exit(failed === 0 ? 0 : 1);
