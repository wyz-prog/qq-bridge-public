// her-life-runner — 她的一天：系统级的第二个触发源（2026-12-17 立、2026-12-23 改薄）。
// 结算逻辑不再自己写一遍：全部交给 her-life-clock 的 tickOnce()，和 DSH 宿主里那份共用
// 同一把锁、同一本退避台账、同一套"回顾只落盘不外发"的规矩，两条触发不会各投一遍。
// 用法：node her-life-runner.mjs [--once] [--interval=30] [--minutes=N] [--dry] [--life=<life.json>]
// 日志：/srv/qq-bridge\state\her-life.log（只记启动/结束，结算事件由 tickOnce 自己记）
import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const base = 'D:/agent-data/.dsh/plugins/';
const clock = await import(pathToFileURL(base + 'her-life-clock/lib/index.js').href);
const life = await import(pathToFileURL(base + 'her-life/lib/index.js').href);
const LOG = '/srv/\qq-bridge\\state\\her-life.log';
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = (name) => process.argv.includes(`--${name}`);
const interval = Math.max(10, Number(arg('interval')) || 30) * 1000;
const minutes = Number(arg('minutes')) || 0;
const dry = has('dry');
const once = has('once');
const file = arg('life') || process.env.HER_LIFE_FILE || life.DEFAULT_LIFE_FILE;
const TZ = arg('tz') || 'Asia/Shanghai';
mkdirSync(dirname(LOG), { recursive: true });
const log = (text) => { try { appendFileSync(LOG, `${life.localText(Date.now(), TZ)} ${text}\n`, 'utf8'); } catch { /* 日志写不进不影响过日子 */ } };

// dry 只打印、不碰真账：把 life.json 复制到系统临时目录里当影子，结算写在影子身上，真文件不动。
// 影子放临时目录 + 挂在 exit 上删，任何出口（once / 首轮触发 / 跑满 --minutes / SIGINT）都不留残渣；
// 源文件不存在时直接说一句就走，别让 copyFileSync 抛栈（审查 2026-12-23 两条发现的修法）。
const config = { lifeFile: file };
if (dry) {
    if (!existsSync(file)) {
        console.log(`[dry] life 文件不存在，没法自检：${file}`);
        process.exit(0);
    }
    const shadow = join(tmpdir(), `her-life-dry-${process.pid}-${Date.now()}.json`);
    copyFileSync(file, shadow);
    config.lifeFile = shadow;
    config.retryFile = `${shadow}.retry`;
    config.lockFile = `${shadow}.lock`;
    config.outbox = `${shadow}.outbox`;
    config.deliver = async (text) => { console.log(`[dry] ${text}`); };
    process.on('exit', () => {
        for (const p of [shadow, config.retryFile, config.lockFile, config.outbox]) {
            try { rmSync(p, { force: true }); } catch { /* 影子删不掉不影响结论 */ }
        }
    });
}

const startedAt = Date.now();
let ticks = 0;
let fired = 0;
async function tickOnce() {
    ticks++;
    const r = await clock.tickOnce(config);
    fired += r?.fired ?? 0;
    return r;
}

if (!once)
    log(`runner 启动 pid=${process.pid} 间隔 ${interval / 1000}s${dry ? '（dry）' : ''}`);
const first = await tickOnce();
if (once) {
    // 系统每分钟一跳：没有到点的事就闭嘴（tick.out 不刷噪声），有新情况才留一行。
    if (first?.fired || first?.skipped || dry)
        console.log(`tick fired=${first?.fired ?? 0}${first?.skipped ? ` skipped=${first.skipped}` : ''}`);
    process.exit(0);
}
if (dry && first?.fired)
    process.exit(0);
const timer = setInterval(async () => {
    await tickOnce();
    if (minutes > 0 && Date.now() - startedAt >= minutes * 60_000) {
        clearInterval(timer);
        log(`runner 结束 跑了 ${ticks} 次、触发 ${fired} 件`);
        process.exit(0);
    }
}, interval);
process.on('SIGINT', () => { log(`runner 收到中断 跑了 ${ticks} 次、触发 ${fired} 件`); process.exit(0); });
