// test-her-life-wake-tomorrow — 现在就把「明早 08:00 会不会醒」验掉（2026-12-23）。
// 做法：把 Date.now() 临时换成「某个 08:00 的瞬间」，其余全走真实代码（tickOnce → dueItems →
// 投递 → 记账）；投递用假函数（不碰他的 QQ），life.json 自建夹具（不碰真实状态）。
// 这覆盖了除「真实墙钟」以外的全部环节；真实 QQ 通道今天已经用那条告警实发过一次。
// 跨仓夹具：插件根用 HER_LIFE_PLUGIN_ROOT 指定，本机默认目录不存在就 SKIP（CI 不跑）。
// 跑法：node scripts/test-her-life-wake-tomorrow.mjs
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_PLUGIN_ROOT = join('D:', 'agent-data', '.dsh', 'plugins');
const pluginRoot = process.env.HER_LIFE_PLUGIN_ROOT
    || (existsSync(DEFAULT_PLUGIN_ROOT) ? DEFAULT_PLUGIN_ROOT : '');
const SKIP = !pluginRoot
    || !existsSync(join(pluginRoot, 'her-life', 'lib', 'index.js'))
    || !existsSync(join(pluginRoot, 'her-life-clock', 'lib', 'index.js'));
if (SKIP) {
    console.log('SKIP：没给 HER_LIFE_PLUGIN_ROOT 或插件不全（跨仓夹具，本仓不跑）');
    process.exit(0);
}

const TZ = 'Asia/Shanghai';
// 夹具照真实 life.json 的配置走：08:00 起床、23:00 复盘。
const FIXTURE = { wake: '08:00', review: '23:00', timeZone: TZ, alarm: null };

const root = mkdtempSync(join(tmpdir(), 'wake-test-'));
const lifeFile = join(root, 'life.json');
const retryFile = join(root, 'life-retry.json');
const lockFile = join(root, 'life.lock');
const outbox = join(root, 'outbox.jsonl');

// 日志/发件箱也指到临时目录：tickOnce 里的 log() 否则会把假时间的 `sent wake wake:2026-12-24`
// 写进生产 her-life.log，事后查日志的人会以为真发过（2026-12-23 实测踩到）。
process.env.DSH_LIFE_LOG = join(root, 'her-life.log');
process.env.DSH_LIFE_OUTBOX = outbox;
// 嗓子（voice.mjs）按 DSH_LIFE_DIR 找，测试指到临时目录才不会去碰生产那份。
process.env.DSH_LIFE_DIR = root;

const clock = await import(pathToFileURL(`${pluginRoot}/her-life-clock/lib/index.js`).href);

const RealDate = globalThis.Date;
const realNow = () => RealDate.now();
const at = (iso) => new RealDate(iso).getTime();
const localDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new RealDate(ms));
const todayLocal = localDay(realNow());

function future(moment) {
    // moment 形如 'T08:00:30'：取「今天或明天的那个时刻」
    let ms = at(`${todayLocal}${moment}+08:00`);
    if (ms <= realNow()) ms += 86_400_000;
    return ms;
}

function seedLife(wakeFired) {
    writeFileSync(lifeFile, JSON.stringify({ ...FIXTURE, fired: { wake: wakeFired } }, null, 2), 'utf8');
    writeFileSync(retryFile, '{}', 'utf8');
    rmSync(outbox, { force: true });
    rmSync(lockFile, { force: true });
}

// 只换 Date.now 不够：代码里还有 `new Date()`（无参）和 `new Date(now)`，前者的结果会漏出真实墙钟。
// 所以把整个 Date 换成一个「无参构造返回假时刻、其余行为照旧」的子类。
function makeMockDate(ms) {
    class MockDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) super(ms);
            else super(...args);
        }
        static now() { return ms; }
    }
    return MockDate;
}

async function tickAt(ms, lock = lockFile) {
    const sent = [];
    globalThis.Date = makeMockDate(ms);
    try {
        const r = await clock.tickOnce({
            lifeFile,
            retryFile,
            lockFile: lock,
            outbox,
            deliver: async (text) => { sent.push(String(text)); },
        });
        return { r, sent };
    }
    finally {
        globalThis.Date = RealDate;
    }
}

const firedOf = () => JSON.parse(readFileSync(lifeFile, 'utf8')).fired?.wake ?? '';

let pass = 0;
const fails = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass += 1; return; }
    fails.push(`${label}${extra ? ` —— ${extra}` : ''}`);
};

try {
    const dayBefore = '2026-12-19T00:00:03.258Z'; // 真实里她最后醒的那天
    const target = future('T08:00:30');

    // [1] 07:59:30：还没到点，不许醒
    seedLife(dayBefore);
    let out = await tickAt(future('T07:59:30'));
    check('[1] 到点前不醒', out.sent.length === 0, JSON.stringify(out));
    check('[1] fired 没被改', firedOf() === dayBefore, firedOf());

    // [2] 08:00:30：醒一次，文案对，记账落到当天
    seedLife(dayBefore);
    out = await tickAt(target);
    check('[2] 到点醒一次', out.sent.length === 1, JSON.stringify(out.sent));
    check('[2] 文案是「【早上了】」', (out.sent[0] ?? '').includes('【早上了】'), out.sent[0] ?? '');
    check('[2] fired.wake 落到当天', localDay(at(firedOf())) === localDay(target), firedOf());
    check('[2] 落了一行 outbox', existsSync(outbox) && readFileSync(outbox, 'utf8').includes('wake'), outbox);

    // [3] 同一分钟再跑：不重复醒（换一份新锁文件，免得被上一轮的锁残留干扰判据）
    out = await tickAt(target + 30_000, join(root, 'life.lock.3'));
    check('[3] 同一天不重复醒', out.sent.length === 0, JSON.stringify(out.sent));

    // [4] 次日 08:00：新的一天要再醒
    out = await tickAt(target + 86_400_000, join(root, 'life.lock.4'));
    check('[4] 次日正常再醒', out.sent.length === 1, JSON.stringify(out.sent));

    // [5] fired 停在三天前（就是 12-20 那种停摆）：到点照样补醒
    seedLife('2026-12-20T00:00:03.258Z');
    out = await tickAt(target, join(root, 'life.lock.5'));
    check('[5] 三天没醒后仍会醒', out.sent.length === 1, JSON.stringify(out.sent));

    // [6] 装了嗓子（voice.mjs）：说的话被换成她自己的语气，模板让位
    const voiceFile = join(root, 'voice.mjs');
    writeFileSync(voiceFile, "export const say = ({ kind }) => `（嗓子）${kind} 我起来了`;\n", 'utf8');
    seedLife(dayBefore);
    out = await tickAt(target, join(root, 'life.lock.6'));
    check('[6] 嗓子说了就用它', out.sent[0] === '（嗓子）wake 我起来了', out.sent[0] ?? '');
    check('[6] 模板没被发出去', !(out.sent[0] ?? '').includes('【早上了】'), out.sent[0] ?? '');

    // [7] 嗓子坏了（抛错）：退回模板，绝不哑火
    writeFileSync(voiceFile, 'export const say = () => { throw new Error("嗓子哑了"); };\n', 'utf8');
    seedLife(dayBefore);
    out = await tickAt(target, join(root, 'life.lock.7'));
    check('[7] 嗓子抛错仍照发模板', (out.sent[0] ?? '').includes('【早上了】'), out.sent[0] ?? '');
    check('[7] 记了 voice failed', readFileSync(process.env.DSH_LIFE_LOG, 'utf8').includes('voice failed'), '');

    // [8] 嗓子返回空串：同样退回模板
    writeFileSync(voiceFile, 'export const say = () => "  ";\n', 'utf8');
    seedLife(dayBefore);
    out = await tickAt(target, join(root, 'life.lock.8'));
    check('[8] 嗓子说空话时退回模板', (out.sent[0] ?? '').includes('【早上了】'), out.sent[0] ?? '');
    rmSync(voiceFile, { force: true });
}
finally {
    globalThis.Date = RealDate;
    rmSync(root, { recursive: true, force: true });
}

if (fails.length) {
    console.error(`[test] ${pass} 过 / ${fails.length} 挂`);
    for (const f of fails) console.error(`  ✗ ${f}`);
    process.exit(1);
}
console.log(`[test] ${pass} 过 / 0 挂`);
