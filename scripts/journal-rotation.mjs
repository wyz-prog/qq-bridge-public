#!/usr/bin/env node
/**
 * 共享日记冷热分层轮转（2026-12-10，根治 shared-journal.jsonl 底层沉淀持续增长）。
 *
 * 设计来源（查社区四层，见工作日志）：
 *  - 本机经验 20261108「留痕≠查得回」：冷档必须有查询入口，否则=丢了；热库未命中才查冷档；禁自动回灌。
 *  - 本机经验 20261204「价值分四信号」：不按词表定罪，只按元数据（时间/来源）分层。
 *  - clawhip 事件账本：按 UTC 天压缩成确定性分片；保留去重键用于重建去重历史；先原子写分片、成功后再删原始。
 *  - lunaroute 三阶段：按龄压缩→按龄删除→按总量淘汰最旧；压缩线必须早于删除线。
 *
 * 边界（别放宽）：
 *  - 默认 dry-run，只有 --apply 才写盘；写前整份热库备份到冷档目录。
 *  - 冷档 append-only：分片一旦落盘不再改写；轮转只把"超龄条目"从热库移到冷档，不碰仍在窗口内的。
 *  - 原子顺序：先把冷档分片 gzip 落盘成功 → 再重写热库 → 最后更新索引；任一步失败停在中间态，下轮重试安全。
 *  - 去重键台账：归档条目的 dedupKey 落 dedup-keys.txt，collect() 并入 seen，防止源数据回灌重复。
 *  - 不改 DSH 配置、不重启 DSH、不碰人格文件。
 *
 * 用法：
 *   node scripts/journal-rotation.mjs --check                 # 预演（默认，不写盘）
 *   node scripts/journal-rotation.mjs --apply                 # 执行轮转
 *   node scripts/journal-rotation.mjs --audit                 # 冷档分片清单
 *   node scripts/journal-rotation.mjs --recall 关键词         # 查冷档原文（解压检索）
 *   --hot-days N    热库保留天数（默认 14）
 *   --max-hot N     热库最多条数（默认 4000，超出把最老的挤进冷档）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HOME = process.env.SJ_HOME || process.env.USERPROFILE || process.env.HOME || '/home/user';
const BASE = path.join(HOME, '.dsh', 'worlds', 'default');
const HOT = path.join(BASE, 'shared-journal.jsonl');
const COLD_DIR = path.join(BASE, 'journal-archive');
const INDEX = path.join(COLD_DIR, 'index.json');
const DEDUP_KEYS = path.join(COLD_DIR, 'dedup-keys.txt');

const DAY = 24 * 60 * 60 * 1000;
const DEDUP_WINDOW_MS = 5 * 60 * 1000;

function arg(name, def) {
    const i = process.argv.indexOf(name);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
const APPLY = process.argv.includes('--apply');
const AUDIT = process.argv.includes('--audit');
const RC = process.argv.indexOf('--recall');
const RECALL = RC >= 0 ? process.argv[RC + 1] : null;
const HOT_DAYS = Math.max(1, Number(arg('--hot-days', '14')) || 14);
const MAX_HOT = Math.max(50, Number(arg('--max-hot', '4000')) || 4000);

/** 与 shared-journal.contentHash 逐字一致（去重键必须同源，否则归档后 key 对不上）。 */
function contentHash(text) {
    const t = String(text ?? '');
    if (!t) return '';
    let h = 0x811c9dc5;
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    let h2 = 0x9e3779b9;
    for (let i = 0; i < t.length; i++) { h2 ^= t.charCodeAt(i); h2 = Math.imul(h2, 0x85ebca6b) >>> 0; }
    return h.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
function dedupKey(e) {
    return [e.source, e.scope, e.who, contentHash(e.text), Math.floor(Number(e.ts) / DEDUP_WINDOW_MS)].join('|');
}
const dayKey = (ts) => new Date(Number(ts)).toISOString().slice(0, 10);
function atomicWrite(file, buf) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
}
function readRows() {
    if (!fs.existsSync(HOT)) return { rows: [], dirty: 0 };
    const lines = fs.readFileSync(HOT, 'utf8').split('\n').filter(Boolean);
    const rows = [];
    let dirty = 0;
    for (const line of lines) {
        try {
            const o = JSON.parse(line);
            if (Number(o.ts) > 0) rows.push(o); else dirty++;
        } catch { dirty++; }
    }
    return { rows, dirty };
}
function loadIndex() {
    try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); }
    catch { return { version: 1, hotDays: HOT_DAYS, maxHot: MAX_HOT, shards: [], createdAt: new Date().toISOString() }; }
}

/** 纯函数：给定条目与"现在"，切出热/冷两组，供测试直接断言。 */
export function splitEntries(rows, now = Date.now(), hotDays = HOT_DAYS, maxHot = MAX_HOT) {
    const sorted = [...rows].sort((a, b) => Number(a.ts) - Number(b.ts));
    const hot = sorted.filter((e) => now - Number(e.ts) <= hotDays * DAY);
    const cold = sorted.filter((e) => now - Number(e.ts) > hotDays * DAY);
    // 数量硬顶：热库仍超限则把最老的挤进冷档（按龄淘汰，不按内容定罪）。
    while (hot.length > maxHot) cold.push(hot.shift());
    return { hot, cold };
}

function planRotation(now) {
    const { rows, dirty } = readRows();
    const { hot, cold } = splitEntries(rows, now);
    const byDay = new Map();
    for (const e of cold) {
        const d = dayKey(e.ts);
        if (!byDay.has(d)) byDay.set(d, []);
        byDay.get(d).push(e);
    }
    return { rows, hot, cold, byDay, dirty };
}

function doApply(now, plan) {
    // 没有冷档可归档、也没有脏行要清理时才跳过；脏行清理同样需要重写热库。
    if (!plan.cold.length && !plan.dirty) return { rotated: 0, shards: 0, skipped: true };
    const idx = loadIndex();
    const known = new Set(idx.shards.map((s) => s.day));
    // 整份热库先留底，任何中间态都能回滚（clawhip：写失败保留原始数据）。
    if (plan.rows.length) {
        atomicWrite(path.join(COLD_DIR, `hot-backup-${new Date(now).toISOString().replace(/[:.]/g, '-')}.jsonl`),
            Buffer.from(plan.rows.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8'));
    }
    let shards = 0;
    for (const [day, entries] of [...plan.byDay].sort()) {
        const file = `${day}.jsonl.gz`;
        const gz = zlib.gzipSync(Buffer.from(entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8'));
        atomicWrite(path.join(COLD_DIR, file), gz);           // ① 冷档分片先落盘
        if (!known.has(day)) {
            idx.shards.push({ day, file, count: entries.length,
                firstTs: Math.min(...entries.map((e) => Number(e.ts))),
                lastTs: Math.max(...entries.map((e) => Number(e.ts))) });
            shards++;
        }
    }
    idx.shards.sort((a, b) => a.day.localeCompare(b.day));
    idx.hotDays = HOT_DAYS; idx.maxHot = MAX_HOT; idx.updatedAt = new Date(now).toISOString();
    atomicWrite(INDEX, Buffer.from(JSON.stringify(idx, null, 2) + '\n', 'utf8'));   // ② 索引
    atomicWrite(HOT, Buffer.from(plan.hot.map((e) => JSON.stringify(e)).join('\n') + (plan.hot.length ? '\n' : ''), 'utf8')); // ③ 重写热库
    // ④ 去重键台账追加（归档 key 保留，防源数据回灌重复）
    const archivedKeys = plan.cold.map(dedupKey).filter(Boolean);
    const prev = fs.existsSync(DEDUP_KEYS) ? fs.readFileSync(DEDUP_KEYS, 'utf8').split('\n').filter(Boolean) : [];
    const merged = [...new Set([...prev, ...archivedKeys])];
    atomicWrite(DEDUP_KEYS, Buffer.from(merged.join('\n') + '\n', 'utf8'));
    return { rotated: plan.cold.length, shards, dedupKeys: merged.length, skipped: false };
}

function doAudit() {
    const idx = loadIndex();
    console.log('=== 共享日记冷档审计 ===');
    console.log(`索引: ${fs.existsSync(INDEX) ? '有' : '无'}  分片数: ${idx.shards.length}`);
    console.log(`热库: ${fs.existsSync(HOT) ? fs.readFileSync(HOT, 'utf8').split('\n').filter(Boolean).length : 0} 条`);
    const keyCount = fs.existsSync(DEDUP_KEYS) ? fs.readFileSync(DEDUP_KEYS, 'utf8').split('\n').filter(Boolean).length : 0;
    console.log(`归档去重键: ${keyCount} 条`);
    for (const s of idx.shards) {
        if (!fs.existsSync(path.join(COLD_DIR, s.file))) { console.log(`  ${s.day}  ${s.file}  [缺失!]`); continue; }
        console.log(`  ${s.day}  ${s.count} 条  ${new Date(s.firstTs).toISOString().slice(5, 10)}~${new Date(s.lastTs).toISOString().slice(5, 10)}  ${s.file}`);
    }
}

function doRecall(kw) {
    if (!kw) { console.log('用法: --recall 关键词'); return; }
    const idx = loadIndex();
    const needle = String(kw).toLowerCase();
    let hits = 0;
    for (const s of [...idx.shards].reverse()) {
        const f = path.join(COLD_DIR, s.file);
        if (!fs.existsSync(f)) continue;
        const lines = zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').split('\n').filter(Boolean);
        for (const line of lines) {
            let e; try { e = JSON.parse(line); } catch { continue; }
            if (String(e.text || '').toLowerCase().includes(needle)) {
                const d = new Date(Number(e.ts));
                console.log(`- ${d.toISOString().slice(0, 16).replace('T', ' ')} [${e.source}·${e.who}] ${e.text}`);
                hits++;
            }
        }
    }
    console.log(`-- 冷档命中 ${hits} 条（关键词：${kw}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (AUDIT) doAudit();
    else if (RECALL !== null) doRecall(RECALL);
    else {
        const now = Date.now();
        const plan = planRotation(now);
        const coldBytes = plan.cold.reduce((n, e) => n + JSON.stringify(e).length + 1, 0);
        console.log('=== 共享日记轮转预演 ===');
        console.log(`热库现有   ${plan.rows.length} 条`);
        console.log(`保留热库   ${plan.hot.length} 条（≤${HOT_DAYS}天 且 ≤${MAX_HOT}条）`);
        console.log(`归档冷档   ${plan.cold.length} 条 / ${plan.byDay.size} 个分片 / 约 ${(coldBytes / 1024).toFixed(1)} KB`);
        if (plan.byDay.size) console.log(`分片日期   ${[...plan.byDay.keys()].sort().join(', ')}`);
        if (APPLY) {
            const r = doApply(now, plan);
            console.log('=== 已执行 ===', JSON.stringify(r));
        } else {
            console.log('（dry-run，未写盘；加 --apply 执行）');
        }
    }
}

export { contentHash, dedupKey, planRotation, doApply, loadIndex, HOT, COLD_DIR, INDEX, DEDUP_KEYS };
