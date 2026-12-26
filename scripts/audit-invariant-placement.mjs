#!/usr/bin/env node
/**
 * audit-invariant-placement.mjs —— B1-0 位置审计（只读，2026-12-18）
 *
 * 只回答一个问题：5 条硬约束在压缩后还在不在？
 *
 * 做法：解压 session.v4.jsonl.zstd，按记录序号看三件事——
 *   ① 有没有 source.kind=agent-instructions 的记录（说明规则是以"消息"身份进历史的）
 *   ② 压缩记录出现在第几条、共几次（compaction 标记）
 *   ③ 压缩之后还有没有规则记录；压缩摘要里含不含"红线""【硬】"
 *
 * 硬约束：只输出计数与布尔，不打印任何消息正文、不落原文。
 *
 * 用法：
 *   node scripts/audit-invariant-placement.mjs                 # 扫 3 个最近的会话
 *   node scripts/audit-invariant-placement.mjs --big           # 加上最大的家会话
 *   node scripts/audit-invariant-placement.mjs --session=<path>
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SESSIONS_DIR = '/home/user\\.dsh\\sessions';
const OUT_DIR = '/srv/\qq-bridge\\state';
const MARKERS = ['红线', '【硬】', '硬约束'];

const argv = process.argv.slice(2);
const explicit = (argv.find((a) => a.startsWith('--session=')) || '').slice('--session='.length);
const big = argv.includes('--big');

function listSessions(dir, acc = []) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
    for (const e of ents) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) listSessions(p, acc);
        else if (e.name.endsWith('.jsonl.zstd')) acc.push(p);
    }
    return acc;
}

function pick(limit) {
    if (explicit) return [explicit];
    const all = listSessions(SESSIONS_DIR)
        .map((p) => ({ p, size: fs.statSync(p).size }))
        .sort((a, b) => b.size - a.size);
    const chosen = big ? all.slice(0, limit) : all.filter((x) => x.size < 12 * 1024 * 1024).slice(0, limit);
    return chosen.map((x) => x.p);
}

// 会话文件是"多帧 zstd"：Node 的 zstdDecompressSync 只解第一帧（只剩 216 字节的种子头），
// 所以按帧头魔数切成一段段分别解，再拼起来。
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function decompress(p) {
    const buf = fs.readFileSync(p);
    const starts = [];
    let i = 0;
    while ((i = buf.indexOf(ZSTD_MAGIC, i)) !== -1) {
        starts.push(i);
        i += 4;
    }
    if (starts.length <= 1) return zlib.zstdDecompressSync(buf).toString('utf8');
    const parts = [];
    for (let k = 0; k < starts.length; k++) {
        const s = starts[k];
        const e = k + 1 < starts.length ? starts[k + 1] : buf.length;
        try { parts.push(zlib.zstdDecompressSync(buf.subarray(s, e))); } catch { /* 不是真帧起点，跳过 */ }
    }
    if (!parts.length) return zlib.zstdDecompressSync(buf).toString('utf8');
    return Buffer.concat(parts).toString('utf8');
}

function audit(p) {
    const text = decompress(p);
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const st = {
        file: path.basename(path.dirname(p)) + '/' + path.basename(p),
        records: lines.length,
        instructionRecords: [],
        compactionRecords: [],
        markerBeforeCompact: 0,
        markerInSummary: 0,
        markerAfterCompact: 0,
        kindHits: {},
    };

    lines.forEach((line, i) => {
        // 记录类型：优先取 source.kind / type，取不到就退回原文标记
        let kind = '';
        try {
            const o = JSON.parse(line);
            kind = (o && o.source && o.source.kind) || o.type || o.kind || '';
        } catch { /* 坏行 */ }
        if (kind) st.kindHits[kind] = (st.kindHits[kind] || 0) + 1;

        const isInstruction = /agent-instructions/.test(kind) || line.includes('"agent-instructions"');
        const isCompact = /compaction|compacted/i.test(kind) || /"compaction"/.test(line);
        if (isInstruction) st.instructionRecords.push(i);
        if (isCompact) st.compactionRecords.push(i);

        const hasMarker = MARKERS.some((m) => line.includes(m));
        if (hasMarker) {
            const lastC = st.compactionRecords.length ? st.compactionRecords[st.compactionRecords.length - 1] : -1;
            if (lastC < 0) st.markerBeforeCompact += 1;
            else if (i > lastC) st.markerAfterCompact += 1;
        }
    });

    // 摘要里含不含约束词：只看压缩记录本身
    for (const idx of st.compactionRecords) {
        if (MARKERS.some((m) => lines[idx].includes(m))) st.markerInSummary += 1;
    }

    const lastCompact = st.compactionRecords.length ? st.compactionRecords[st.compactionRecords.length - 1] : -1;
    const instrAfter = lastCompact >= 0 ? st.instructionRecords.filter((i) => i > lastCompact).length : null;

    return {
        file: st.file,
        records: st.records,
        kindTop: Object.entries(st.kindHits).sort((a, b) => b[1] - a[1]).slice(0, 8),
        instructionRecords: st.instructionRecords.length,
        instructionAt: st.instructionRecords.slice(0, 6),
        compactions: st.compactionRecords.length,
        compactionAt: st.compactionRecords,
        instructionAfterLastCompaction: instrAfter,
        markerBeforeCompact: st.markerBeforeCompact,
        markerInSummary: st.markerInSummary,
        markerAfterCompact: st.markerAfterCompact,
        verdict: decide(st, instrAfter),
    };
}

function decide(st, instrAfter) {
    if (!st.compactionRecords.length) return 'no-compaction（这个会话没压过，不能判）';
    if (instrAfter > 0) return 'SURVIVES：压缩后规则记录重挂回来了';
    if (st.markerInSummary > 0) return 'SUMMARY-ONLY：没重挂，但摘要里带着约束词（只能算半活）';
    return 'LOST：压缩后既没重挂、摘要里也没有约束词';
}

const results = pick(3).map((p) => {
    try { return audit(p); } catch (e) { return { file: path.basename(p), error: e.message }; }
});

const outPath = path.join(OUT_DIR, `audit-invariant-placement-${new Date().toISOString().slice(0, 10)}.json`);
try { fs.writeFileSync(outPath, JSON.stringify(results, null, 2)); } catch (e) { console.error('[audit] 写盘失败:', e.message); }

for (const r of results) {
    if (r.error) { console.log('[audit] ' + r.file + ' 读取失败: ' + r.error); continue; }
    console.log(`[audit] ${r.file} records=${r.records} instr=${r.instructionRecords} compact=${r.compactions} after=${r.instructionAfterLastCompaction} summaryMark=${r.markerInSummary}`);
    console.log(`[audit]   -> ${r.verdict}`);
}
console.log('[audit] -> ' + outPath);
