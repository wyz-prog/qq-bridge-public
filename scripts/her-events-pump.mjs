/**
 * her-events-pump — 事件优先触发的最小版（2026-12-23，W 计划 F 主线 · 阶段 2）。
 *
 * 为什么要有它：她原来只按点醒（08:00 起床、23:00 复盘）。桥接崩了、某个闹表静默退役、
 * 某条投递被封成死信——这些"事情发生了"的时刻没人叫她，她只能等下一个整点。
 * 做法参照社区的事件优先/事件收件箱模式（Anthropic「Event Inbox + Timers」，LangChain
 * persistent agents 的 heartbeat 与 event 双通道）：外部只往 state/events.jsonl 追加一行，
 * 由本进程每分钟把"没递过的"递给她；按点闹钟照旧走 her-life-clock，两条互不打架。
 *
 * 收口规矩：
 *  1. 幂等键：事件自带 id 就用 id，否则用 (at|text) 的短哈希；同一键只递一次，重放不重复发。
 *  2. 先记台账再发：发成功才标 sent；发失败记一次 attempts，10 分钟后重试，最多 3 次转 dead。
 *  3. 每小时上限（默认 5 条），超出的排到下一小时，不刷屏——事件再多也只在她能承受的节奏里说。
 *  4. 台账只增会烂：7 天没动的格子回收，dead 的留 7 天便于查因。
 *  5. 收件人沿用 her-qq-send（桥接配置里的 ownerQQ），不绑某个会话。
 *
 * 用法：
 *   node scripts/her-events-pump.mjs              # 走一遍（给 tick-all 用）
 *   node scripts/her-events-pump.mjs --dry        # 只算不发，用来验证判据
 *   node scripts/her-events-pump.mjs --events=<f> --done=<f> --cap=5
 * 退出码：0 正常（含"没新事件"）/ 1 本轮有投递失败（tick 日志会留痕）/ 2 事件文件读不了但存在，或台账读坏了（已先备份成 *.bad-*）
 */
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const EVENTS = '/srv/\qq-bridge\\state\\events.jsonl';
const DONE = '/srv/\qq-bridge\\state\\events-done.json';
const OUTBOX = '/srv/\qq-bridge\\state\\her-life-outbox.jsonl';
const LOG = '/srv/\qq-bridge\\state\\her-events.log';
// 系统告警不往他的 QQ 里塞（他的规矩：QQ 只聊天，系统/日报不推送）。
// 这类事件只落这个文件，谁要看去翻；kind 命中或事件自己写了 channel:'internal' 都算内部件。
const INTERNAL = '/srv/\qq-bridge\\state\\events-internal.jsonl';
const INTERNAL_KINDS = new Set(['tick-sla']);
const PLUGINS = 'D:/agent-data/.dsh/plugins/';

const CAP_PER_HOUR = 5;
const MAX_ATTEMPTS = 3;
const RETRY_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;
const KEEP_MS = 7 * 24 * HOUR_MS;
// 已出结论的键在台账里的保留条数上限（不按时间删，见 prune 的说明）。
const KEEP_SENT = 2000;
const LOCK = '/srv/\qq-bridge\\state\\her-events-pump.lock';
const LOCK_TTL_MS = 10 * 60_000;

function arg(name, fallback) {
    const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

function log(line) {
    const stamp = new Date().toISOString();
    try {
        mkdirSync(dirname(LOG), { recursive: true });
        appendFileSync(LOG, `${stamp} ${line}\n`, 'utf8');
    }
    catch { /* 日志写不进不影响投递 */ }
}

function shortHash(text) {
    return createHash('sha1').update(text).digest('hex').slice(0, 12);
}

function readEvents(file) {
    if (!existsSync(file)) return { ok: true, rows: [] };
    let raw = '';
    try { raw = readFileSync(file, 'utf8'); }
    catch { return { ok: false, rows: [] }; }
    const rows = [];
    for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        try {
            const ev = JSON.parse(t);
            const text = String(ev?.text ?? ev?.message ?? '').trim();
            if (!text) continue;
            const at = String(ev?.at ?? ev?.ts ?? '');
            rows.push({
                key: String(ev?.id ?? '').trim() || shortHash(`${at}|${text}`),
                text,
                kind: String(ev?.kind ?? ''),
                channel: String(ev?.channel ?? ''),
            });
        }
        catch { /* 半行/坏行跳过，不整表失败 */ }
    }
    return { ok: true, rows };
}

// 台账读坏不能当空表：空表意味着 events.jsonl 里所有历史事件重新排队，会被按每小时上限慢慢重发一遍。
// 审查实测（2208727f）：把 done.json 写成半截 JSON，下一轮就把已递过的事又发一次。
// 所以坏表一律备份 + 退出 2（不下结论），宁可她这一分钟不动，也不批量重发。
function readLedger(file) {
    if (!existsSync(file)) return { ok: true, ledger: {} };
    try {
        const j = JSON.parse(readFileSync(file, 'utf8'));
        // JSON 能解析但不是对象（数组/数字/null）也算坏表：和 catch 同一处理，否则 Array 会被当台账用，
        // 已递过的键全丢，下一轮按每小时上限把历史事件重发一遍（审查 0a69d0d 的判据）。
        if (!j || typeof j !== 'object' || Array.isArray(j)) {
            try { copyFileSync(file, `${file}.bad-${Date.now()}`); }
            catch { /* 备份失败也要拦住重发 */ }
            return { ok: false, ledger: {} };
        }
        return { ok: true, ledger: j };
    }
    catch {
        try { copyFileSync(file, `${file}.bad-${Date.now()}`); }
        catch { /* 备份失败也要拦住重发 */ }
        return { ok: false, ledger: {} };
    }
}

// 台账按时间回收只对"还没结论"的格子有意义：已 sent / 已 dead 的键一旦被删，
// 只要 events.jsonl 里那行还在，就会被当成新事件再发一次（审查 2208727f 的判据）。
// 所以已经出结论的键不按时间删——它们由"处理完就把那行从 events.jsonl 摘掉"来兜底，
// 台账上限交给 KEEP_SENT 条数控制，避免无限长。
function prune(ledger, now) {
    for (const [key, row] of Object.entries(ledger)) {
        const settled = Boolean(row?.sentAt || row?.deadAt);
        if (settled) continue;
        const touched = Number(row?.firstAt ?? 0);
        if (Number.isFinite(touched) && now - touched > KEEP_MS) delete ledger[key];
    }
    const settledKeys = Object.entries(ledger)
        .filter(([, row]) => row?.sentAt || row?.deadAt)
        .sort((a, b) => Number(b[1].sentAt ?? b[1].deadAt ?? 0) - Number(a[1].sentAt ?? a[1].deadAt ?? 0));
    for (const [key] of settledKeys.slice(KEEP_SENT)) delete ledger[key];
    return ledger;
}

// 原子写：先写 .tmp 再 rename，进程中途被杀也不会留半截 JSON。
function writeAtomic(file, text) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, file);
}

// 摘掉已经出结论的行：events.jsonl 只留"还没处理完的"，才不会被回溯重发。
function compactEvents(file, settledKeys) {
    const raw = readFileSync(file, 'utf8');
    const keep = [];
    for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        let key;
        try {
            const ev = JSON.parse(t);
            const text = String(ev?.text ?? ev?.message ?? '').trim();
            if (!text) continue;
            const at = String(ev?.at ?? ev?.ts ?? '');
            key = String(ev?.id ?? '').trim() || shortHash(`${at}|${text}`);
        }
        catch { continue; }
        if (!settledKeys.has(key)) keep.push(t);
    }
    writeAtomic(file, keep.length ? `${keep.join('\n')}\n` : '');
}

function sentInLastHour(ledger, now) {
    return Object.values(ledger).filter((r) => Number.isFinite(Number(r?.sentAt)) && now - Number(r.sentAt) < HOUR_MS).length;
}

// 跨进程独占：tick-all 每分钟拉起一轮，上一轮还没跑完（模型慢、磁盘卡）时会有两份实例
// 各读一份旧台账 → 同一事件双发、每小时 cap 各算一份。拿不到锁就安静退出（下一分钟还有机会）。
function acquireLock(file) {
    try {
        mkdirSync(dirname(file), { recursive: true });
        const fd = openSync(file, 'wx');
        writeFileSync(fd, String(process.pid), 'utf8');
        closeSync(fd);
        return true;
    }
    catch {
        try {
            const pid = Number(readFileSync(file, 'utf8'));
            const age = Date.now() - statSync(file).mtimeMs;
            const alive = (() => { try { process.kill(pid, 0); return true; } catch { return false; } })();
            if (Number.isFinite(age) && age < LOCK_TTL_MS && alive && pid !== process.pid) return false;
            unlinkSync(file);
            const fd = openSync(file, 'wx');
            writeFileSync(fd, String(process.pid), 'utf8');
            closeSync(fd);
            return true;
        }
        catch { return false; }
    }
}

function releaseLock(file) {
    try {
        if (Number(readFileSync(file, 'utf8')) === process.pid) unlinkSync(file);
    }
    catch { /* 锁已经不在了 */ }
}

const events = arg('events', EVENTS);
const doneFile = arg('done', DONE);
const internalLog = arg('internal', INTERNAL);
const cap = Number(arg('cap', CAP_PER_HOUR)) || CAP_PER_HOUR;
const dry = flag('dry');
// 测试/演练用：把投递换成别的模块（导出一个 sendText），避免拿他的 QQ 做测试外发。
const deliverSpec = arg('deliver', '');
const lockFile = arg('lock', LOCK);
const now = Date.now();

const { ok, rows } = readEvents(events);
if (!ok) {
    log(`[events] 读不到 ${events}，本轮不下结论`);
    console.log(`[events] 读不到 ${events}，本轮不下结论`);
    process.exit(2);
}

if (!dry && !acquireLock(lockFile)) {
    console.log('[events] 上一轮还在跑（锁在），本轮跳过');
    process.exit(0);
}
const loaded = readLedger(doneFile);
if (!loaded.ok) {
    log('[events] 台账读坏（已备份），本轮不下结论、不重发');
    console.log('[events] 台账读坏（已备份 .bad-*），本轮不下结论');
    if (!dry) releaseLock(lockFile);
    process.exit(2);
}
const ledger = prune(loaded.ledger, now);
let budget = cap - sentInLastHour(ledger, now);
let sent = 0;
let internal = 0;
let failed = 0;
let deliver = null;

if (!dry) {
    try {
        const target = deliverSpec || `${PLUGINS}her-qq-send/lib/index.js`;
        const mod = await import(pathToFileURL(target).href);
        deliver = mod.sendText;
    }
    catch (err) {
        log(`[events] 载入 her-qq-send 失败：${err?.message || err}`);
        console.log(`[events] 载入 her-qq-send 失败，本轮没投递`);
        process.exit(1);
    }
}

const seenThisRun = new Set();
for (const ev of rows) {
    if (seenThisRun.has(ev.key)) continue;
    const prev = ledger[ev.key];
    if (prev?.sentAt) continue;
    if (prev?.internalAt) continue;
    if (prev?.deadAt) continue;
    const attempts = Number(prev?.attempts ?? 0);
    if (prev?.nextAt && now < Number(prev.nextAt)) continue;
    if (budget <= 0) break;

    // 系统件：只落文件，不投 QQ（kind 命中 INTERNAL_KINDS，或事件自己标了 channel:'internal'）
    const isInternal = ev.channel === 'internal' || INTERNAL_KINDS.has(ev.kind);
    if (isInternal) {
        seenThisRun.add(ev.key);
        try {
            mkdirSync(dirname(internalLog), { recursive: true });
            appendFileSync(internalLog, `${JSON.stringify({ at: new Date(now).toISOString(), key: ev.key, kind: ev.kind, text: ev.text })}\n`, 'utf8');
            // 只有真落进文件才记「已出结论」；落失败就不记，下一轮重来，也不退回投 QQ
            ledger[ev.key] = { ...prev, firstAt: prev?.firstAt ?? now, internalAt: now, kind: ev.kind };
            internal += 1;
        }
        catch { /* 落不了文件也不投 QQ；台账不记 internalAt，下一轮还会再来 */ }
        continue;
    }

    if (dry) {
        seenThisRun.add(ev.key);
        console.log(`[events][dry] 会递：${ev.key} ${ev.text.slice(0, 60)}`);
        sent += 1;
        budget -= 1;
        continue;
    }
    try {
        await deliver(ev.text);
        ledger[ev.key] = { ...prev, firstAt: prev?.firstAt ?? now, sentAt: now, attempts: attempts + 1, kind: ev.kind };
        sent += 1;
        budget -= 1;
        try {
            mkdirSync(dirname(OUTBOX), { recursive: true });
            appendFileSync(OUTBOX, `${JSON.stringify({ at: new Date(now).toISOString(), kind: 'event', key: ev.key, text: ev.text })}\n`, 'utf8');
        }
        catch { /* outbox 只是留痕 */ }
        log(`[events] 递出 ${ev.key}`);
    }
    catch (err) {
        const next = attempts + 1;
        ledger[ev.key] = {
            ...prev,
            firstAt: prev?.firstAt ?? now,
            attempts: next,
            nextAt: now + RETRY_MS,
            lastError: String(err?.message || err).slice(0, 200),
            ...(next >= MAX_ATTEMPTS ? { deadAt: now } : {}),
        };
        failed += 1;
        log(`[events] 递 ${ev.key} 失败（第 ${next} 次）${err?.message || err}`);
    }
}

if (!dry) {
    try {
        writeAtomic(doneFile, JSON.stringify(ledger, null, 2));
        // 把已经出结论的行从事件文件摘掉：不摘的话台账一旦回收，它们会被当新事件重发。
        const settled = new Set(Object.entries(ledger).filter(([, r]) => r?.sentAt || r?.internalAt || r?.deadAt).map(([k]) => k));
        if (existsSync(events)) compactEvents(events, settled);
    }
    catch (err) {
        log(`[events] 台账写不进：${err?.message || err}`);
        failed += 1;
    }
}

const pending = new Set(rows.filter((e) => !ledger[e.key]?.sentAt && !ledger[e.key]?.internalAt && !ledger[e.key]?.deadAt).map((e) => e.key)).size;
if (!dry) releaseLock(lockFile);
console.log(`[events] 本轮递出 ${sent} 条 / 只落文件 ${internal} 条 / 失败 ${failed} 条 / 排队 ${Math.max(0, pending)} 条${dry ? '（dry，未真发）' : ''}`);
process.exit(failed > 0 ? 1 : 0);





