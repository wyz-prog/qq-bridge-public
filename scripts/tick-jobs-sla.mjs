// tick-jobs-sla — 闹表体检：tick-jobs.json 里每条启用的作业，是否真在按周期跑。
// 为什么要有：2026-12-23 查实她的 08:00 唤醒停了 3 天，根因是 tick-jobs.json 里 her-life 那条
// 在 12-20 被静默设成 enabled:false（note 写着"已由插件接管"，但插件只在 DSH 开着时才跳）。
// 计划任务的 Status 是设计状态，不能当证据；真正的证据只有 tick-all.log 里该 id 的 exit 行。
// 用法：node scripts/tick-jobs-sla.mjs [--jobs=<path>] [--log=<path>] [--json]
// 退出码：0 = 全部在期；1 = 有作业超期没跑（点名）；2 = 读不到文件（不确定，不下结论）
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const argv = process.argv.slice(2);
// 两种写法都认：--jobs <path> 与 --jobs=<path>（Windows 上带空格路径常被引号裹成后者）。
const argOf = (k, d = '') => {
    const key = String(k).replace(/^-+/, '');
    const eq = argv.find((a) => a.startsWith(`--${key}=`));
    if (eq) return eq.slice(key.length + 3);
    const i = argv.indexOf(`--${key}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const JOBS = argOf('--jobs', '/srv/\qq-bridge\\state\\tick-jobs.json');
const LOG = argOf('--log', '/srv/\qq-bridge\\state\\tick-all.log');
const AS_JSON = argv.includes('--json');
// 写入事件队列（交给 her-events-pump 叫她）；--no-event 可关，便于纯人工体检。
const NO_EVENT = argv.includes('--no-event');
const EVENTS = argOf('--events', '/srv/\qq-bridge\\state\\events.jsonl');
// 容忍倍数：一个周期内可能因上一轮还在跑而被 IgnoreNew 跳过，所以给到 2 个周期 + 60s 抖动。
const TOLERANCE = 2;
// 下限（2026-12-23 晚，实测误报后加）：tick-all 是**串行**一轮，前面的长作业会把后面的整段挡住。
// 现场：13:28:33 泵刚跑过，接着 white-screen 78s + xiaoji-ops 36s + compaction-watch 30s 挤满一轮，
// 泵下一次到 13:32:03 才轮到（间隔 3.5 分钟），超过「1 分钟 × 2 + 60s」的窗 → 给 ownerQQ 发了一条
// 「her-events-pump 掉线了」的假警报。所以再短的作业也至少给到 8 分钟：真掉线 8 分钟也够发现，
// 排队等一轮不会误报。
const FLOOR_MS = 8 * 60_000;

function readText(file, label) {
    try { return readFileSync(file, 'utf8'); }
    catch (error) {
        console.error(`[tick-sla] 读不到${label}：${file}（${error?.message ?? error}）`);
        process.exit(2);
    }
}

let jobs;
try {
    const raw = JSON.parse(readText(JOBS, '作业表'));
    jobs = Array.isArray(raw?.jobs) ? raw.jobs : [];
}
catch (error) {
    console.error(`[tick-sla] 作业表不是合法 JSON：${JOBS}（${error?.message ?? error}）`);
    process.exit(2);
}

// 只认 tick-all 的"一行一次执行"格式：<ISO时间> <id> exit=<code> <耗时>ms
const seen = new Map();
for (const line of readText(LOG, '执行日志').split('\n')) {
    const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) (\S+) exit=(-?\d+)/.exec(line);
    if (m) seen.set(m[2], { at: Date.parse(m[1]), code: Number(m[3]) });
}

const now = Date.now();
const rows = [];
for (const job of jobs) {
    const id = String(job?.id ?? '').trim();
    if (!id) continue;
    // 不体检自己：第一次跑的时候自己还没在日志里留下 exit 行，会把自己报成"从来没跑过"（12-23 实测踩到）。
    if (id === 'tick-jobs-sla') { rows.push({ id, state: 'self' }); continue; }
    // 停用的作业不体检：停用是设计状态，但会单独列出来给人看见（免得再"静默退役"）。
    if (job.enabled === false) { rows.push({ id, state: 'disabled', note: job.note ? String(job.note).slice(0, 60) : '' }); continue; }
    const every = Number(job.everyMinutes) || 0;
    if (!every) { rows.push({ id, state: 'no-interval' }); continue; }
    const last = seen.get(id);
    if (!last) { rows.push({ id, state: 'never', every }); continue; }
    const ageMs = now - last.at;
    const budgetMs = Math.max(every * 60_000 * TOLERANCE + 60_000, FLOOR_MS);
    rows.push({ id, state: ageMs > budgetMs ? 'stale' : 'ok', every, ageMin: Math.round(ageMs / 60_000), lastExit: last.code });
}

const bad = rows.filter((r) => r.state === 'stale' || r.state === 'never');
if (AS_JSON) {
    console.log(JSON.stringify({ checkedAt: new Date(now).toISOString(), jobs: rows, bad: bad.length }, null, 2));
}
else {
    for (const r of bad) {
        const why = r.state === 'never' ? '从没在 tick-all.log 里出现过' : `${r.ageMin} 分钟没跑（周期 ${r.every} 分钟）`;
        console.error(`[tick-sla] 超期：${r.id} —— ${why}`);
    }
    for (const r of rows.filter((x) => x.state === 'disabled')) {
        console.log(`[tick-sla] 已停用（设计状态，不是故障）：${r.id}${r.note ? ` —— ${r.note}` : ''}`);
    }
    const ok = rows.filter((r) => r.state === 'ok').length;
    console.log(`[tick-sla] 在期 ${ok} 条 / 超期 ${bad.length} 条 / 停用 ${rows.filter((r) => r.state === 'disabled').length} 条`);
}

// 超期不只写日志：往事件队列丢一条，让她的 her-events-pump 把她叫醒自己来看一眼。
// 键按 (作业, 日期) 一把，同一作业一天最多叫一次，避免一直叫、刷屏。
if (bad.length && !NO_EVENT) {
    const day = new Date(now).toISOString().slice(0, 10);
    try {
        mkdirSync(dirname(EVENTS), { recursive: true });
        for (const r of bad) {
            const why = r.state === 'never' ? '从没在 tick-all.log 里出现过' : `${r.ageMin} 分钟没跑（周期 ${r.every} 分钟）`;
            appendFileSync(EVENTS, `${JSON.stringify({
                id: `sla:${r.id}:${day}`,
                at: new Date(now).toISOString(),
                kind: 'tick-sla',
                text: `【闹表】${r.id} 掉线了：${why}。tick-all.log 里最后一次记录请你自己看一眼。`,
            })}\n`, 'utf8');
        }
    }
    catch { /* 事件写不进不影响本脚本的告警结论 */ }
}

process.exit(bad.length ? 1 : 0);
