#!/usr/bin/env node
/**
 * measure-exec-baseline.mjs —— 执行层改造基线（B0，2026-12-18）
 *
 * 为什么要有这一步：改造前没有数，"改善了"只能靠嘴说；社区做法是先有可复算的基线，
 * 再谈优化（Anthropic 评估结构里的 outcome/tracked metrics 就是这个意思）。
 *
 * 只读：不写业务状态，只在 state/ 落一份 baseline-YYYYMMDD.json。
 * 算不出来的项不硬凑，写 N/A + 缺哪份数据，这本身就是 B2/B4 的需求清单。
 *
 * 用法：node scripts/measure-exec-baseline.mjs [--days=7]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/srv/\qq-bridge';
const STATE = path.join(ROOT, 'state');
const COORD_EVENTS = '/home/user\\.workbuddy\\coord\\events.log';
const KB_ROOT = '/srv/\agent-data\\kb-library\\knowledge';

const argv = process.argv.slice(2);
const daysArg = (argv.find((a) => a.startsWith('--days=')) || '').slice('--days='.length);
const DAYS = Math.max(1, Math.min(30, Number(daysArg) || 7));
const NOW = Date.now();
// 窗口起点（DAYS 天前）暂时没有接进统计：当前所有读数都是"现在这一刻"，不是"最近 N 天"。
// 真要做窗口统计时在这里定义 SINCE 并过滤，别在调用处各写一份。

function readTail(p, n) {
    try {
        const text = fs.readFileSync(p, 'utf8');
        const lines = text.split(/\r?\n/).filter((l) => l.trim());
        return lines.slice(-n);
    } catch {
        return [];
    }
}

function pct(a, b) {
    return b ? +((100 * a) / b).toFixed(1) : null;
}

// ---------- 1. 协同事件流里 [otel] 的占比与覆盖 ----------
function measureOtel() {
    const lines = readTail(COORD_EVENTS, 3000);
    const otel = lines.filter((l) => l.includes('[otel]'));
    const byDay = {};
    const spanNames = {};
    for (const l of otel) {
        const d = (l.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1];
        if (d) byDay[d] = (byDay[d] || 0) + 1;
        const n = (l.match(/name=([^\s]+)/) || [])[1];
        if (n) spanNames[n] = (spanNames[n] || 0) + 1;
    }
    const topSpans = Object.entries(spanNames).sort((a, b) => b[1] - a[1]).slice(0, 6)
        .map(([name, count]) => ({ name, count }));
    const businessSpans = topSpans.filter((s) => !/task-lease|trace|coordination/.test(s.name));
    return {
        sampleLines: lines.length,
        otelLines: otel.length,
        otelRatioPct: pct(otel.length, lines.length),
        byDay,
        topSpans,
        businessSpansTop: businessSpans,
        note: '协同层有 span，业务层（入站/模型/工具/出站）无 span 名出现即为 0',
    };
}

// ---------- 2. 压缩：次数与失败（来自桥接 stdout，无日期戳） ----------
function readAll(p, cap) {
    try {
        const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim());
        return lines.length > cap ? lines.slice(-cap) : lines;
    } catch {
        return [];
    }
}

function measureCompaction() {
    const lines = readAll(path.join(STATE, 'bridge-stdout.log'), 80000);
    const mentions = lines.filter((l) => /compact/i.test(l));
    const failed = mentions.filter((l) => /compaction failed|压缩失败/i.test(l));
    const reasons = {};
    for (const l of failed) {
        const m = (l.match(/compaction failed[：:]\s*([^\s]+)/i) || [])[1];
        if (m) reasons[m] = (reasons[m] || 0) + 1;
    }
    return {
        mentionsInTail: mentions.length,
        failedInTail: failed.length,
        failReasonsTop: Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 5),
        note: mentions.length
            ? 'bridge-stdout.log 行首只有 HH:MM:SS，无日期，不能按天切；只给条数'
            : 'N/A：样本窗口内没有压缩日志',
    };
}

// ---------- 3. 时延：入站有事件，出站无事件 ----------
function measureLatency() {
    const lines = readTail(path.join(STATE, 'runtime-events.jsonl'), 4000);
    const types = {};
    for (const l of lines) {
        try {
            const o = JSON.parse(l);
            types[o.type] = (types[o.type] || 0) + 1;
        } catch { /* 坏行跳过 */ }
    }
    const hasOutbound = /outbound|send|deliver/.test(Object.keys(types).join(','));
    return {
        eventTypes: types,
        p50Ms: null,
        p95Ms: null,
        note: hasOutbound
            ? '有出站事件，待实现 p50/p95 计算'
            : 'N/A：runtime-events 只有 venue-enter 一类入口事件，没有出站事件；时延口径要等 B2',
    };
}

// ---------- 4. 检索：调用量与零结果率 ----------
function measureRetrieval() {
    const candidates = [
        path.join(STATE, 'search-ledger.jsonl'),
        '/home/user\\.workbuddy\\kb\\state\\search-ledger.jsonl',
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) {
        return {
            calls: null,
            zeroResultRatePct: null,
            note: 'N/A：还没有检索台账（T-024/T-027 的缺口），B4 上线后才有数',
        };
    }
    const lines = readTail(found, 2000);
    return { calls: lines.length, zeroResultRatePct: null, ledger: found, note: '台账已存在，零结果率待 B4 字段补齐' };
}

// ---------- 5. 模型链健康：现有 quota-monitor 快照 ----------
function measureChainHealth() {
    const p = path.join(STATE, 'quota-monitor.history.jsonl');
    const lines = readTail(p, 1);
    if (!lines.length) return { tiers: null, note: 'N/A：没有 quota-monitor 快照' };
    let snap;
    try {
        snap = JSON.parse(lines[0]);
    } catch {
        return { tiers: null, note: 'N/A：快照解析失败' };
    }
    const kinds = {};
    const stale = [];
    let skip = 0;
    const tiers = Object.keys(snap.tiers || {});
    for (const [name, v] of Object.entries(snap.tiers || {})) {
        kinds[v.kind] = (kinds[v.kind] || 0) + 1;
        if (v.kind === 'skip') skip += 1;
        const ageH = v.at ? (NOW - v.at) / 3600000 : null;
        if (ageH !== null && ageH > 24) stale.push({ name, kind: v.kind, ageH: +ageH.toFixed(1) });
    }
    return {
        snapshotAt: new Date(snap.at).toISOString(),
        snapshotAgeMin: Math.round((NOW - snap.at) / 60000),
        tiers: tiers.length,
        kinds,
        skipTiers: skip,
        staleOver24h: stale.slice(0, 8),
        note: 'skip = 没有 ping 探针，健康状态未知；这正是 B3 要补的口子',
    };
}

// ---------- 6. 规模（可复算） ----------
function measureGeometry() {
    const count = (dir, filter) => {
        let n = 0;
        const walk = (d) => {
            let ents;
            try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
                const p = path.join(d, e.name);
                if (e.isDirectory()) walk(p);
                else if (filter(e.name)) n += 1;
            }
        };
        walk(dir);
        return n;
    };
    return {
        srcJsFiles: count(path.join(ROOT, 'src'), (n) => n.endsWith('.js')),
        kbMdFiles: count(KB_ROOT, (n) => n.endsWith('.md')),
        kbPartitions: fs.existsSync(KB_ROOT)
            ? fs.readdirSync(KB_ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).length
            : null,
    };
}

const out = {
    generatedAt: new Date(NOW).toISOString(),
    windowDays: DAYS,
    otel: measureOtel(),
    compaction: measureCompaction(),
    latency: measureLatency(),
    retrieval: measureRetrieval(),
    chainHealth: measureChainHealth(),
    geometry: measureGeometry(),
    unknowns: [
        '压缩次数无法按天切（日志无日期戳）',
        '入站→出站时延无出站事件',
        'kb_search 调用量无台账',
        '压缩后硬约束是否存活，目前没有任何测量',
    ],
};

const outPath = path.join(STATE, `baseline-${new Date(NOW).toISOString().slice(0, 10)}.json`);
try {
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
} catch (e) {
    console.error('[baseline] 写盘失败（不影响退出）：', e.message);
}

console.log(`[baseline] window=${DAYS}d  otel=${out.otel.otelRatioPct}% (${out.otel.otelLines}/${out.otel.sampleLines})  业务span=${out.otel.businessSpansTop.length}`);
console.log(`[baseline] compaction 提及=${out.compaction.mentionsInTail} 失败=${out.compaction.failedInTail}`);
console.log(`[baseline] latency ${out.latency.p50Ms ?? 'N/A'} / ${out.latency.p95Ms ?? 'N/A'}  (${out.latency.note.slice(0, 40)}...)`);
console.log(`[baseline] retrieval calls=${out.retrieval.calls ?? 'N/A'} zero=${out.retrieval.zeroResultRatePct ?? 'N/A'}%`);
console.log(`[baseline] chain tiers=${out.chainHealth.tiers ?? 'N/A'} kind=${JSON.stringify(out.chainHealth.kinds || {})} skip=${out.chainHealth.skipTiers ?? 'N/A'}`);
console.log(`[baseline] geometry src.js=${out.geometry.srcJsFiles} kb.md=${out.geometry.kbMdFiles} partitions=${out.geometry.kbPartitions}`);
console.log(`[baseline] -> ${outPath}`);
