// daily-selfcheck-run.mjs — 每天早上把 daily-selfcheck 的输出落一行台账；
// 只有出现「⚠」才弹桌面气泡（平时不吵）。
// 为什么：daily-selfcheck.mjs 之前没有任何调用方，等于一份没人看的体检单。
// 用法：node scripts/daily-selfcheck-run.mjs   （supervisor 每日 08:20 调）
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXE } from '../src/lib-exe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'state', 'daily-selfcheck.log');
const TOAST = path.join(ROOT, 'scripts', 'remind-toast.ps1');

const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'daily-selfcheck.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 120_000,
});
// 2026-12-18：小浣熊那条链的每日一行体检（号有没有被封、直连有没有在用、社区包有没有新版）。
// 挂在这里而不是新加一个 supervisor 作业：supervisor 的 JOBS 只在启动时读，加作业要重启守护进程，
// 这里 piggyback 零额外风险。
const h = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'raccoon-daily-health.mjs')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
});
const health = (h.stdout || '').trim();
const text = [((r.stdout || '').trim() || `(无输出) ${(r.stderr || '').trim()}`),
    health ? `小浣熊体检：${health}` : '小浣熊体检：(无输出)'].join('\n');
mkdirSync(path.dirname(OUT), { recursive: true });
appendFileSync(OUT, `[${new Date().toISOString()}] ${text.replace(/\r?\n/g, ' | ')}\n`, 'utf8');

const warn = text.split(/\r?\n/).filter((l) => l.includes('⚠'));
if (warn.length) {
    const body = warn.join('；').replace(/⚠/g, '').trim().slice(0, 200);
    spawnSync(EXE('powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', TOAST,
        '-Title', '自检异常', '-Body', body], { timeout: 30_000, windowsHide: true });
    console.log('warn: ' + body);
}
else {
    console.log('ok');
}
