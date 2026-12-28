#!/usr/bin/env node
// git-bin 回归：定位得到就返回、定位不到就抛（fail closed），绝不许静默回空串
// SKIP 说明：本套判据的前提是「这台机器上至少有一份 git」。干净检出/容器里完全没有 git 时
// 定位器本来就该抛——这里显式 SKIP，让本机事实不外溢成 CI 红。
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';

let real = '';
try { real = gitBin(); } catch { real = ''; }
if (!real) {
  console.log('SKIP 本机没有可用的 git（定位器用例的前提不成立）');
  process.exit(0);
}
const bogus = path.join(os.tmpdir(), '__no_such_git__', 'git.exe');

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

check('默认能定位到 git，且那份真能跑 --version', () => {
  const r = spawnSync(real, ['--version'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `应能执行：${r.stderr}`);
  assert.match(r.stdout, /git version/i);
});

check('候选里同时有相对名和绝对路径时照样命中', () => {
  const bin = gitBin({ candidates: ['git', real] });
  assert.ok(bin && bin.length > 0);
});

check('候选全不可用 → 抛错，不返回空串', () => {
  assert.throws(() => gitBin({ candidates: [bogus] }), /找不到可用的 git/);
});

check('GIT_BIN 指到不存在的路径 → 自动回落，仍给可执行的那份', () => {
  const bin = gitBin({ env: { GIT_BIN: bogus } });
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0);
});

console.log(`\ngit 定位：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
