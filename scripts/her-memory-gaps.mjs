// her-memory-gaps — 复盘尾巴上加一节「对不上的记忆」（2026-12-23，阶段 3）。
// 为什么要：12-20 那次她的闹表被静默退役，`life.json` 里 fired.wake 停在前一天，可她自己的复盘
// 照常写得满满——"记忆里发生过的"和"留下证据的"对不上，而没人比对，所以停了三天才发现。
// 这里只做一件事：每天复盘落盘之后，把当天"该有证据却没有"的项列出来，附在复盘末尾。
// 规矩：只标不删、不改原有正文；同一份复盘只追加一次（幂等）。
// 用法：node scripts/her-memory-gaps.mjs [--day=YYYY-MM-DD] [--force] [--review-dir=] [--dry]
// 退出码：0 正常（含"复盘还没生成，先不追"）/ 1 追加写失败 / 2 参数或路径不对
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (k, d = '') => {
    const key = k.replace(/^-+/, '');
    const eq = argv.find((a) => a.startsWith(`--${key}=`));
    if (eq) return eq.slice(key.length + 3);
    const i = argv.indexOf(`--${key}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};

const TZ = 'Asia/Shanghai';
const LIFE = argOf('life', '/srv/\agent-data\\.dsh\\app-life\\life.json');
const RETRY = argOf('retry', '/srv/\agent-data\\.dsh\\app-life\\life-retry.json');
const EVENTS_DONE = argOf('events-done', '/srv/\qq-bridge\\state\\events-done.json');
const TICK_LOG = argOf('tick-log', '/srv/\qq-bridge\\state\\tick-all.log');
const REVIEW_DIR = argOf('review-dir', '/srv/\agent-data\\.dsh\\app-life\\review');
const FORCE = argv.includes('--force');
const DRY = argv.includes('--dry');
const SECTION = '## 对不上的记忆';

const today = argOf('day') || new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const reviewFile = join(REVIEW_DIR, `${today}.md`);

// 退出码 2 = 参数或路径不对。头注释这么写了，就得真有条路走 2（审查 948ff51 的判据）：
// --day 不是 YYYY-MM-DD、或 review-dir 指向一个文件而不是目录。
if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    console.error(`[gaps] --day 要 YYYY-MM-DD，收到 ${today}`);
    process.exit(2);
}
if (existsSync(REVIEW_DIR) && !statSync(REVIEW_DIR).isDirectory()) {
    console.error(`[gaps] review-dir 不是目录：${REVIEW_DIR}`);
    process.exit(2);
}

function readJson(file) {
    try { return JSON.parse(readFileSync(file, 'utf8')); }
    catch { return null; }
}

if (!existsSync(reviewFile)) {
    if (!FORCE) {
        console.log(`[gaps] ${today} 的复盘还没落盘（${reviewFile}），本轮不追`);
        process.exit(0);
    }
}

const gaps = [];

// 1) 该醒没醒 / 该复盘没复盘：fired 的日子不是今天，就是"记忆里没有这一天"
const lifeRaw = readJson(LIFE);
const life = lifeRaw ?? {};
const firedOf = (key) => String(life?.fired?.[key] ?? '');
// 审查 948ff51 的建议（照做）：读不到 / JSON 坏 以前和「真没记录」共用一条路（都落回 {}），
// 于是 life.json 坏掉会报「早上那次唤醒：从来没有成功记录」，把人引去查闹表 —— 误诊。
// 现在读不出来只记一条总因，不再对 wake/review 各喊一遍"从来没醒过"。
if (lifeRaw === null) {
    gaps.push(`记忆文件读不出来（${LIFE}）：文件缺失或 JSON 坏了，今天「该醒没醒 / 该复盘没复盘」判不了，别当成从来没发生`);
}
for (const [key, label] of (lifeRaw === null ? [] : [['wake', '早上那次唤醒'], ['review', '晚上那次复盘']])) {
    const stamp = firedOf(key);
    if (!stamp) { gaps.push(`${label}：从来没有成功记录`); continue; }
    // 审查 948ff516：fired 里可能是坏值，new Date('oops') 得到 Invalid Date，
    // 再交给 Intl.format 会抛 RangeError，整份体检从这一行崩掉、后面几条都不执行。坏值就记一条 gap。
    const when = new Date(stamp);
    if (Number.isNaN(when.getTime())) {
        gaps.push(`${label}：fired 里的时间戳读不出来（原值 ${String(stamp).slice(0, 40)}）`);
        continue;
    }
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(when);
    if (day !== today) gaps.push(`${label}：今天没有成功记录，最后一次是 ${day}`);
}

// 2) 被封成死信的投递：她说"发了"，实际没出去
const retry = readJson(RETRY) ?? {};
const deadKeys = Object.entries(retry).filter(([, v]) => v && v.dead).map(([k]) => k);
if (deadKeys.length) gaps.push(`投递死信 ${deadKeys.length} 条：${deadKeys.slice(0, 5).join('、')}${deadKeys.length > 5 ? '…' : ''}`);

// 3) 事件被递失败到放弃：事情发生了，她始终没被叫到
const events = readJson(EVENTS_DONE) ?? {};
const deadEvents = Object.entries(events).filter(([, v]) => v && v.deadAt).map(([k]) => k);
if (deadEvents.length) gaps.push(`事件投递放弃 ${deadEvents.length} 条：${deadEvents.slice(0, 5).join('、')}${deadEvents.length > 5 ? '…' : ''}`);

// 4) 今天有作业跑挂了：日志里留了 exit≠0，复盘里却可能一个字没提
// 2026-12-23 夜修：有几种作业「退出码非 0」本身就是要报告的结果，不是崩溃
// （tick-jobs-sla 用 exit 1 表示"点名到超期作业"，那是它干成了活）。不区分的话，
// 她每天的体检都会写一条假的"跑挂"，真出事的告警反而被稀释。
const REPORTED_NOT_CRASH = new Map([
    ['tick-jobs-sla', new Set([1])],
]);
try {
    const bad = new Map();
    for (const line of readFileSync(TICK_LOG, 'utf8').split(/\r?\n/)) {
        if (!line.startsWith(today)) continue;
        const m = line.match(/\s(\S+) exit=(\d+)/);
        if (!m || m[2] === '0') continue;
        if (REPORTED_NOT_CRASH.get(m[1])?.has(Number(m[2]))) continue;
        bad.set(m[1], (bad.get(m[1]) ?? 0) + 1);
    }
    if (bad.size) {
        gaps.push(`今天跑挂过的作业：${[...bad.entries()].map(([id, n]) => `${id}×${n}`).join('、')}`);
    }
}
catch { /* 日志读不到不算一条"对不上" */ }

// 5) 复盘文件自己是不是空壳
if (existsSync(reviewFile)) {
    const body = readFileSync(reviewFile, 'utf8');
    if (body.replace(/\s/g, '').length < 80) gaps.push('今天的复盘几乎是空的（正文不到 80 字）');
    if (body.includes(SECTION)) {
        console.log(`[gaps] ${today} 的复盘已经带这一节了，不重复追加`);
        process.exit(0);
    }
}

const lines = ['', SECTION, ''];
if (gaps.length) {
    lines.push(`> 下面这些是"她说发生过 / 该发生，但今天没留下证据"的项。只标出来，不改她的正文。`);
    lines.push('');
    for (const g of gaps) lines.push(`- ${g}`);
}
else {
    lines.push('> 今天的记忆和证据是对得上的：该醒的醒了、该复盘的复盘了、没有死信、没有跑挂的作业。');
}
lines.push('');

if (DRY) {
    console.log(`[gaps][dry] 会给 ${reviewFile} 追 ${gaps.length} 条：`);
    console.log(lines.join('\n'));
    process.exit(0);
}

try {
    appendFileSync(reviewFile, lines.join('\n'), 'utf8');
    console.log(`[gaps] 已给 ${today} 的复盘追 ${gaps.length} 条`);
    process.exit(0);
}
catch (error) {
    console.error(`[gaps] 写不进 ${reviewFile}：${error?.message ?? error}`);
    process.exit(1);
}
