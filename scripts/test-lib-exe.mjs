#!/usr/bin/env node
// lib-exe 直测：EXE() 存在的意义是绕开"PATH 里没有 System32"这个真实事故（2026-12-15），
// 所以断言就钉三件事：能解析出绝对路径、路径落在 System32 一族里、解析不出来时退回裸名而不是抛错。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EXE, CHILD_ENV, SYS32_DIR } from '../src/lib-exe.mjs';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✗ ${name}\n    ${e.message}`);
  }
}

t('SYS32_DIR 是绝对路径且以分隔符结尾', () => {
  assert.ok(/^[A-Za-z]:\\/.test(SYS32_DIR), SYS32_DIR);
  assert.ok(SYS32_DIR.endsWith('\\'), SYS32_DIR);
});

t('EXE("netstat") 解析到 System32 下的真实文件', () => {
  const p = EXE('netstat');
  assert.ok(/[\\/]System32[\\/]netstat\.exe$/i.test(p), p);
  assert.ok(fs.existsSync(p), p);
});

t('EXE("cmd.exe") 带扩展名与不带扩展名结果一致', () => {
  assert.equal(EXE('cmd.exe'), EXE('cmd'));
});

t('EXE 找得到的文件是绝对路径', () => {
  assert.ok(/^[A-Za-z]:\\/.test(EXE('netstat')));
});

t('找不到的名字退回裸名（原样传回），不抛错', () => {
  assert.equal(EXE('__definitely_not_a_tool_20261219'), '__definitely_not_a_tool_20261219');
  assert.equal(EXE('__definitely_not_a_tool_20261219.exe'), '__definitely_not_a_tool_20261219.exe');
});

t('CHILD_ENV.PATH 以 System32 开头（子孙进程不再踩残缺 PATH）', () => {
  assert.ok(String(CHILD_ENV.PATH).startsWith(SYS32_DIR), CHILD_ENV.PATH);
});

t('CHILD_ENV 继承了父进程的其它变量', () => {
  assert.equal(CHILD_ENV.SystemRoot, process.env.SystemRoot);
});

console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);