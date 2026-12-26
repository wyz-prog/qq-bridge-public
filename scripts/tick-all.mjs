// tick-all — 一台机器只留一个"每分钟"的闹表，替掉一堆各自定点的短工任务。
// 每个活按自己的间隔到期才跑；跑完就退，不留常驻。
// 用法：node tick-all.mjs [--force=all|id] [--list] [--dry]
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';

const JOBS = process.env.HER_TICK_JOBS || '/srv/\qq-bridge\\state\\tick-jobs.json';
const STATE = process.env.HER_TICK_STATE || '/srv/\qq-bridge\\state\\tick-all-state.json';
const LOG = process.env.HER_TICK_LOG || '/srv/\qq-bridge\\state\\tick-all.log';
const LOCK = '/srv/\qq-bridge\\state\\tick-all.lock';
const arg = (n) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const has = (n) => process.argv.includes(`--${n}`);
const now = Date.now();

const jobs = JSON.parse(readFileSync(JOBS, 'utf8')).jobs ?? [];
if (has('list')) {
    for (const j of jobs)
        console.log(`${j.id.padEnd(18)} 每${String(j.everyMinutes).padStart(2)}m ${j.enabled === false ? '（停用）' : ''} ${j.exe} ${j.args ?? ''}`);
    process.exit(0);
}
mkdirSync(dirname(LOG), { recursive: true });
const log = (t) => { try { appendFileSync(LOG, `${new Date().toISOString()} ${t}\n`, 'utf8'); } catch { } };

// 防自己叠自己：上一轮还没走完（比如某个活卡住），这一轮直接让位。
if (existsSync(LOCK)) {
    const age = now - Number(readFileSync(LOCK, 'utf8').trim() || 0);
    if (age >= 0 && age < 55_000) {
        log(`跳过：上一轮还在跑（${Math.round(age / 1000)}s）`);
        process.exit(0);
    }
}
writeFileSync(LOCK, String(now));

let state = { lastRun: {} };
if (existsSync(STATE)) {
    try { state = JSON.parse(readFileSync(STATE, 'utf8')); } catch { }
}
state.lastRun ??= {};

const force = arg('force');
const due = jobs.filter(j => {
    if (j.enabled === false) return false;
    if (force === 'all') return true;
    if (force) return j.id === force;
    const last = Date.parse(state.lastRun[j.id] ?? 0) || 0;
    return now - last >= j.everyMinutes * 60_000 - 5_000;
});

const results = [];
for (const j of due) {
    const started = Date.now();
    if (has('dry')) {
        log(`[dry] ${j.id}`);
        continue;
    }
    // 修复 2026-12-21：Win11 上 spawnSync 用 shell:true 时 windowsHide 会被 node 的 shell 层吃掉，
    // 每个 job 漏出一个控制台窗口（hidden-run.vbs 里 2026-11-19 已实测同类现象）。
    // 改为显式 cmd.exe /d /s /c，把隐藏标志直接交给 cmd 自己。
    // j.exe 有的 job 自带引号、有的是裸路径，统一只包一层，避免出现 ""path"" 这种双引号
    const q = (s) => (/^".*"$/.test(s) ? s : `"${s}"`);
    const quoted = j.args ? `${q(j.exe)} ${j.args}` : q(j.exe);
    // 2026-12-21：写裸 'cmd.exe' 会走 PATH，换台机器/换 PATH 就 ENOENT（check-bare-exe 判红）。
    // 用 ComSpec（Windows 保证有）+ 绝对兜底，两条都指向 System32 下同一个文件。
    const CMD_EXE = process.env.ComSpec || `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\cmd.exe`;
    const r = spawnSync(CMD_EXE, ['/d', '/s', '/c', `"${quoted}"`], {
        windowsHide: true,
        windowsVerbatimArguments: true,
        cwd: j.cwd || undefined,
        timeout: j.timeoutMs ?? 240_000,
        stdio: 'ignore',
    });
    const ms = Date.now() - started;
    const code = r.status ?? -1;
    state.lastRun[j.id] = new Date().toISOString();
    results.push({ id: j.id, code, ms });
    log(`${j.id} exit=${code} ${ms}ms`);
}
if (!has('dry')) {
    try { writeFileSync(STATE, JSON.stringify(state, null, 2), 'utf8'); } catch { }
}
try { writeFileSync(LOCK, ''); } catch { }
const bad = results.filter(r => r.code !== 0);
// 2026-12-23：轮摘要带上「整轮耗时」。实测过一轮 660s、p95 72.8s（xiaoji-ops 当日吃掉 86 分钟），
// 后面的分钟级作业被串行挤住却看不出来——正是那次假警报与「唤醒迟到」的来源。
// 打出来之后，下次谁被挤、被谁挤，一眼可查（tick-jobs-sla 也能据此加判据）。
const roundMs = results.reduce((sum, r) => sum + r.ms, 0);
if (due.length)
    log(`本轮 ${due.length} 件，耗时 ${roundMs}ms，失败 ${bad.length}${bad.length ? '：' + bad.map(b => `${b.id}(${b.code})`).join(',') : ''}`);
process.exit(bad.length ? 1 : 0);
