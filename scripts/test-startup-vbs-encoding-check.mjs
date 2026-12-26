#!/usr/bin/env node
// 自测：启动 VBS 编码巡检能真判红、能归一干净，且不碰真实 Startup 目录。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'startup-vbs-encoding-check.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vbs-enc-'));

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};
const run = (args = []) => spawnSync(process.execPath, [SCRIPT, ...args], {
  cwd: ROOT,
  env: { ...process.env, STARTUP_DIR: tmp },
  encoding: 'utf8',
});
const write = (name, body, enc = 'utf8') => fs.writeFileSync(path.join(tmp, name), body, enc);

// ① 纯 ASCII + CRLF → 绿
write('ok.vbs', 'Set sh = CreateObject("WScript.Shell")\r\nsh.Run "cmd /c echo ok", 0, False\r\n');
let r = run();
ok('纯 ASCII CRLF → 绿', r.status === 0, r.stdout + r.stderr);

// ② UTF-8 无 BOM 中文注释 + LF → 红
write('bad.vbs', "' 中文注释\nSet sh = CreateObject(\"WScript.Shell\")\n", 'utf8');
r = run();
ok('UTF-8 无 BOM 中文注释 → 红', r.status === 1, r.stdout + r.stderr);
ok('点名风险文件', /bad\.vbs/.test(r.stdout), r.stdout);

// ③ --dry-run 不改盘
const before = fs.readFileSync(path.join(tmp, 'bad.vbs'));
run(['--fix', '--dry-run']);
ok('--dry-run 不写盘', Buffer.compare(before, fs.readFileSync(path.join(tmp, 'bad.vbs'))) === 0);

// ④ 未登记映射的中文不能被硬转；脚本应保留原文件并判红，不制造乱码。
r = run(['--fix']);
ok('未映射中文 → 判红不硬改', r.status === 1, r.stdout + r.stderr);
const afterUnresolved = fs.readFileSync(path.join(tmp, 'bad.vbs'));
ok('未归一文件保持原样', Buffer.compare(before, afterUnresolved) === 0);

// ⑤ 干净目录后，写入一条已映射的中文注释；--fix 应备份并归一为 ASCII/CRLF。
fs.rmSync(path.join(tmp, 'bad.vbs'));
write('mapped.vbs', "' 小吉的日常杂活循环：每 5 分钟采一条桌面用量、每天 23:50 落用量摘要、20:30 跑小修小补扫描。\nSet sh = CreateObject(\"WScript.Shell\")\n", 'utf8');
r = run(['--fix']);
ok('已映射项 --fix 成功', r.status === 0, r.stdout + r.stderr);
const after = fs.readFileSync(path.join(tmp, 'mapped.vbs'));
ok('归一后无非 ASCII 字节', ![...after].some((b) => b > 127));
ok('归一后使用 CRLF', after.includes(Buffer.from('\r\n')) && !/(?<!\r)\n/.test(after.toString('latin1')));
const backupDir = path.join(ROOT, 'state', 'startup-vbs-encoding-backup');
fs.mkdirSync(backupDir, { recursive: true });
const backups = fs.readdirSync(backupDir).filter((n) => n.startsWith('mapped.vbs.'));
ok('fix 前已备份', backups.length > 0, backups.join(','));
r = run();
ok('归一后巡检转绿', r.status === 0, r.stdout + r.stderr);

console.log(fail ? `\n✗ ${pass}/${pass + fail} 条通过` : `\n✓ ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);
