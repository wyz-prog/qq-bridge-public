// test-tick-jobs-sla — 闹表体检的判据回归（2026-12-23）。
// 现场那次假警报：1 分钟作业的被串行长作业挤了 3.5 分钟，就被判"掉线"并发到 ownerQQ。
// 本测试用假作业表 + 假日志，不碰真调度。
// 跑法：node scripts/test-tick-jobs-sla.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'sla-test-'));
const jobsFile = join(root, 'jobs.json');
const logFile = join(root, 'tick.log');
const eventsFile = join(root, 'events.jsonl');

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

function scenario({ jobs, logLines }) {
    writeFileSync(jobsFile, JSON.stringify({ jobs }), 'utf8');
    writeFileSync(logFile, `${logLines.join('\n')}\n`, 'utf8');
    rmSync(eventsFile, { force: true });
    try {
        const out = execFileSync(process.execPath, ['scripts/tick-jobs-sla.mjs', `--jobs=${jobsFile}`, `--log=${logFile}`, `--events=${eventsFile}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return { code: 0, out };
    }
    catch (error) {
        return { code: error.status ?? -1, out: String(error.stdout ?? '') + String(error.stderr ?? '') };
    }
}

let pass = 0;
const fails = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass += 1; return; }
    fails.push(`${label}${extra ? ` —— ${extra}` : ''}`);
};

try {
    // [1] 1 分钟作业被挤了 3.5 分钟：不许报（就是这次假警报的场景）
    let r = scenario({
        jobs: [{ id: 'pump', everyMinutes: 1, enabled: true }],
        logLines: [`${iso(3.5 * 60_000)} pump exit=0 300ms`],
    });
    check('[1] 3.5 分钟不算掉线（有 8 分钟下限）', r.code === 0, r.out.trim());

    // [2] 真掉线：9 分钟没跑，点名并写事件
    r = scenario({
        jobs: [{ id: 'pump', everyMinutes: 1, enabled: true }],
        logLines: [`${iso(9 * 60_000)} pump exit=0 300ms`],
    });
    check('[2] 9 分钟报掉线', r.code === 1 && r.out.includes('pump'), r.out.trim());

    // [3] 从没跑过的新作业：报，但巡检自己不算
    // 审查 9ff7c4d 的建议（照做）：以前让 tick-jobs-sla 上次运行在 1 分钟前（预算 10 分钟），
    // 本来就不超期，于是下面「巡检不体检自己」那条断言恒真 —— 把自排除逻辑整个删掉测试照样绿。
    // 现在压到 30 分钟前（明显超预算）：自排除一旦失效，它就会真的出现在「超期：」名单里。
    r = scenario({
        jobs: [{ id: 'brand-new', everyMinutes: 5, enabled: true }, { id: 'tick-jobs-sla', everyMinutes: 10, enabled: true }],
        logLines: [`${iso(30 * 60_000)} tick-jobs-sla exit=0 200ms`],
    });
    check('[3] 新作业被点名', r.code === 1 && r.out.includes('brand-new'), r.out.trim());
    check('[3] 巡检不体检自己', !r.out.includes('超期：tick-jobs-sla'), r.out.trim());

    // [4] 停用作业单列、不算故障
    r = scenario({
        jobs: [{ id: 'retired', everyMinutes: 5, enabled: false, note: '2026-12-20 退役' }],
        logLines: [],
    });
    check('[4] 停用不报故障', r.code === 0 && r.out.includes('已停用'), r.out.trim());

    // [5] 坏日志行不影响判断
    r = scenario({
        jobs: [{ id: 'ok-job', everyMinutes: 5, enabled: true }],
        logLines: ['这不是一行日志', `${iso(60_000)} ok-job exit=0 100ms`],
    });
    check('[5] 坏行不影响', r.code === 0, r.out.trim());
}
finally {
    rmSync(root, { recursive: true, force: true });
}

if (fails.length) {
    console.error(`[test] ${pass} 过 / ${fails.length} 挂`);
    for (const f of fails) console.error(`  ✗ ${f}`);
    process.exit(1);
}
console.log(`[test] ${pass} 过 / 0 挂`);
