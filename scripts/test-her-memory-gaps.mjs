// test-her-memory-gaps — 复盘尾巴「对不上的记忆」的判据回归（2026-12-23）。
// 只用影子目录与假台账，不碰真复盘、不碰真 life.json。
// 跑法：node scripts/test-her-memory-gaps.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'gaps-test-'));
const reviewDir = join(root, 'review');
const day = '2026-12-23';
const reviewFile = join(reviewDir, `${day}.md`);
const lifeFile = join(root, 'life.json');
const retryFile = join(root, 'life-retry.json');
const eventsDone = join(root, 'events-done.json');
const tickLog = join(root, 'tick.log');

const body = `# ${day}\n\n${'今天做了一些事情，留了正文。'.repeat(12)}\n`;

function run(extra = []) {
    try {
        const out = execFileSync(process.execPath, ['scripts/her-memory-gaps.mjs', `--day=${day}`, `--review-dir=${reviewDir}`, `--life=${lifeFile}`, `--retry=${retryFile}`, `--events-done=${eventsDone}`, `--tick-log=${tickLog}`, ...extra], { encoding: 'utf8' });
        return { code: 0, out };
    }
    catch (error) {
        return { code: error.status ?? -1, out: String(error.stdout ?? '') + String(error.stderr ?? '') };
    }
}

const write = (p, v) => writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v), 'utf8');
const section = () => (existsSync(reviewFile) ? readFileSync(reviewFile, 'utf8') : '');

let pass = 0;
const fails = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass += 1; return; }
    fails.push(`${label}${extra ? ` —— ${extra}` : ''}`);
};

try {
    // [1] 复盘还没落盘：安静退出，不建文件
    write(lifeFile, { fired: { wake: `${day}T00:00:03Z`, review: `${day}T15:00:58Z` } });
    write(retryFile, {});
    write(eventsDone, {});
    write(tickLog, `${day}T09:00:00.000Z a exit=0 100ms\n`);
    let r = run();
    check('[1] 没复盘时 exit 0 且不建文件', r.code === 0 && !existsSync(reviewFile), r.out.trim());

    // [2] 一切对得上：追一节，内容是"对得上"，不是瞎报
    mkdirSync(reviewDir, { recursive: true });
    writeFileSync(reviewFile, body, 'utf8');
    r = run();
    check('[2] 对得上时 exit 0', r.code === 0, r.out.trim());
    check('[2] 追了一节且写明对得上', section().includes('对不上的记忆') && section().includes('对得上的'), section().slice(-200));

    // [3] 幂等：再跑一次不重复追
    r = run();
    check('[3] 第二次不重复追', (section().match(/## 对不上的记忆/g) ?? []).length === 1, r.out.trim());

    // [4] fired 是坏值（审查 948ff516 的判据）：不许崩，要记一条 gap
    writeFileSync(reviewFile, body, 'utf8');
    write(lifeFile, { fired: { wake: 'oops', review: `${day}T15:00:58Z` } });
    r = run();
    check('[4] 坏时间戳 exit 0 不崩', r.code === 0, r.out.trim());
    check('[4] 坏时间戳被记成一条 gap', section().includes('时间戳读不出来'), section().slice(-300));

    // [5] 死信与被放弃的事件都要点名
    writeFileSync(reviewFile, body, 'utf8');
    write(lifeFile, { fired: { wake: `${day}T00:00:03Z`, review: `${day}T15:00:58Z` } });
    write(retryFile, { 'wake:2026-12-22': { dead: true, attempts: 3 } });
    write(eventsDone, { 'sla:x:2026-12-23': { deadAt: 1 } });
    write(tickLog, `${day}T09:00:00.000Z sla-job exit=1 800ms\n`);
    r = run();
    const s = section();
    check('[5] 死信被点名', s.includes('投递死信 1 条'), s.slice(-300));
    check('[5] 事件放弃被点名', s.includes('事件投递放弃 1 条'), s.slice(-300));
    check('[5] 跑挂的作业被点名', s.includes('sla-job×1'), s.slice(-300));

    // [5b] 报告类作业的"非 0 退出"是结论不是崩溃：tick-jobs-sla exit=1 不该被写成跑挂，
    // 同一行里真崩的作业（exit=3）仍要点名（2026-12-23 夜，实测被自己的体检误报过一次）
    rmSync(reviewFile, { force: true });
    writeFileSync(reviewFile, body, 'utf8');
    write(tickLog, `${day}T09:00:00.000Z tick-jobs-sla exit=1 300ms\n${day}T09:01:00.000Z real-job exit=3 900ms\n`);
    r = run(['--force']);
    const s2 = section();
    check('[5b] 报告类作业不算跑挂', !s2.includes('tick-jobs-sla'), s2.slice(-300));
    check('[5b] 真崩的作业仍点名', s2.includes('real-job×1'), s2.slice(-300));

    // [6] 真写不进去（目录不存在）才该 exit 1
    rmSync(reviewDir, { recursive: true, force: true });
    r = run(['--force']);
    check('[6] 写不进时 exit 1', r.code === 1, r.out.trim());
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

