#!/usr/bin/env node
// 自测：scripts/fixture-pair-check.mjs 能不能真拦。
// 在临时 git 仓库里造三种提交：只改代码（拦）、代码+金样本（放）、只改文档（放）。

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'fixture-pair-check.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpc-'));

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

const git = (...args) => spawnSync(GIT_BIN, args, { cwd: tmp, encoding: 'utf8', windowsHide: true });
const write = (rel, body) => {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
};
const run = () => spawnSync(process.execPath, [SCRIPT], { cwd: tmp, encoding: 'utf8' });

git('init', '-q');
git('config', 'user.email', 't@t');
git('config', 'user.name', 't');
write('src/model-prices.js', '// 初版\n');
write('scripts/fixtures/token-ledger-report.json', '{}\n');
write('README.md', 'x\n');
git('add', '-A');
git('commit', '-q', '-m', 'init');

// 1) 只改代码、不更新金样本 → 应该拦
write('src/model-prices.js', '// 改了价表\n');
git('add', '-A');
const r1 = run();
ok('只改计费代码 → 拦', r1.status === 1, r1.stdout.slice(0, 300));
ok('并给出重生命令', /test-token-ledger-report\.mjs --update/.test(r1.stdout));

// 2) 代码 + 金样本一起改 → 放
write('scripts/fixtures/token-ledger-report.json', '{"v":2}\n');
git('add', '-A');
const r2 = run();
ok('代码 + 金样本一起改 → 放', r2.status === 0, r2.stdout.slice(0, 300));

// 3) 只改文档 → 放
git('commit', '-q', '-m', 'pair');
write('README.md', 'y\n');
git('add', '-A');
const r3 = run();
ok('只改文档 → 放', r3.status === 0, r3.stdout.slice(0, 300));

// 4) --committed 模式：比对 HEAD^..HEAD，同样能拦
git('commit', '-q', '-m', 'doc');
write('src/token/token-ledger.js', '// 账本改了\n');
git('add', '-A');
git('commit', '-q', '-m', 'ledger only', '--no-verify');
const r4 = spawnSync(process.execPath, [SCRIPT, '--committed'], { cwd: tmp, encoding: 'utf8' });
ok('--committed 模式也能拦', r4.status === 1, r4.stdout.slice(0, 300));

console.log(fail ? `\n✗ ${pass}/${pass + fail} 条通过` : `\n✓ ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);