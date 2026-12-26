#!/usr/bin/env node
// 自测：startup-bak-scan 能不能真判红（判据要先证明自己能红，再上线）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'startup-bak-scan.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baks-'));

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};
const w = (rel, body) => {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
};
const run = () => spawnSync(process.execPath, [SCRIPT], { cwd: tmp, env: { ...process.env, STARTUP_SCAN_ROOT: tmp }, encoding: 'utf8' });

// ① 干净启动项 → 绿
w('boot-all.bat', '@echo off\r\nnode scripts\\bridge-daemon.mjs\r\n');
w('package.json', JSON.stringify({ scripts: { start: 'node scripts/bridge-daemon.mjs' } }, null, 2));
const r1 = run();
ok('干净启动项 → 绿', r1.status === 0, r1.stdout.slice(0, 200));

// ② .bat 里启动 .bak → 红并点名
w('boot-all.bat', '@echo off\r\nnode src\\bridge.js.bak-20261210\r\n');
const r2 = run();
ok('bat 启动 .bak → 红', r2.status === 1, r2.stdout.slice(0, 200));
ok('并点名到文件与行号', /boot-all\.bat:2/.test(r2.stdout), r2.stdout.slice(0, 300));

// ③ npm script 指向 .bak → 红
w('boot-all.bat', '@echo off\r\nnode scripts\\bridge-daemon.mjs\r\n');
w('package.json', JSON.stringify({ scripts: { start: 'node scripts/restart.bak-1210.mjs' } }, null, 2));
const r3 = run();
ok('npm script 指向 .bak → 红', r3.status === 1, r3.stdout.slice(0, 200));
ok('并点名到 scripts.<名>', /scripts\.start/.test(r3.stdout), r3.stdout.slice(0, 300));

// ④ 注释里提到 .bak 不算（否则会天天假红）
w('package.json', JSON.stringify({ scripts: { start: 'node scripts/bridge-daemon.mjs' } }, null, 2));
w('boot-all.bat', '@echo off\r\nrem 备份：copy src\\bridge.js bridge.js.bak-20261210\r\nnode scripts\\bridge-daemon.mjs\r\n');
const r4 = run();
ok('注释里提 .bak → 不红', r4.status === 0, r4.stdout.slice(0, 200));

console.log(fail ? `\n✗ ${pass}/${pass + fail} 条通过` : `\n✓ ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);