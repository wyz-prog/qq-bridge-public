#!/usr/bin/env node
// code-gate.mjs — 每天跑一次 check-all，不过就在台账里留一行 ⚠ 并弹一次气泡。
//
// 为什么要有（2026-12-19 老大原话：「把出现的错误都要追根溯源的彻底修好，
// 而不只是仅仅局限于当前这一次」）：
// check-all 早就写好了（裸命令名 / ESM 里 require / 陈旧引用三类），但它没有任何调用方，
// 等于一份没人看的体检单 —— 所以裸名 'wscript.exe' 这种坑能在重启脚本里躺到我踩上去。
// 体检不接进日常，就等于没有。
//
// 用法：node scripts/code-gate.mjs        （计划任务 QQBridge-Code-Gate 每日一次）
// 退出码：0 全过 / 1 有项没过（台账已写，气泡已弹）
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXE } from '../src/lib-exe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = path.join(ROOT, 'state', 'code-gate.log');
const TOAST = path.join(ROOT, 'scripts', 'remind-toast.ps1');

const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-all.mjs'), ROOT], {
  // windowsHide：本脚本由计划任务经 hidden-run.vbs 无窗口拉起，父进程没有控制台；
  // 子进程不带这个标志就会自己新建一个控制台窗口 → 桌面上闪一下（2026-12-24 巡检）。
  cwd: ROOT, encoding: 'utf8', timeout: 300_000, windowsHide: true,
});
const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
const ok = r.status === 0;
const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
const tail = out.split('\n').slice(-4).join(' / ');

try {
  mkdirSync(path.join(ROOT, 'state'), { recursive: true });
  appendFileSync(LOG, `${stamp} ${ok ? '✓' : '⚠'} ${tail}\n`);
} catch { /* 台账写不了不该让体检失败 */ }

if (!ok) {
  const bad = out.split('\n').filter((l) => /^\s*(scripts|src)\\/.test(l)).slice(0, 6).join('\n');
  try {
    spawnSync(EXE('powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', TOAST,
      '-Title', '代码体检没过', '-Text', bad || tail], { windowsHide: true, timeout: 20_000 });
  } catch { /* 气泡弹不出来不阻塞 */ }
}
console.log(`[code-gate] ${ok ? '全过' : '有项没过'}｜${tail}`);
process.exit(ok ? 0 : 1);
