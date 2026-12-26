#!/usr/bin/env node
/**
 * 诊断 DSH 定时唤醒的 "wake turn ended abnormally"。
 *
 * 背景：runs.jsonl 的 note 只有一句笼统文案，error / aborted / max-tokens /
 * 上下文超限 / 限流全被压成同一行。真正的 reason.kind 在会话事件的
 * turn/end.data.reason 里——本脚本把两层证据拼起来，避免"看最后几条样本
 * 就断定是限流"这类误判（2026-11-26 实际踩过）。
 *
 * 用法：
 *   node scripts/dsh-wake-error-audit.mjs                  # 只看 runs.jsonl 汇总
 *   node scripts/dsh-wake-error-audit.mjs <sessionId>      # 再解该会话的 turn/end 原因
 *   node scripts/dsh-wake-error-audit.mjs --alarm <id>     # 只看某个定时任务
 *
 * 只读；不改 runs.jsonl、不重启 DSH、不触碰任何配置。
 */
import fs from 'node:fs';
import path from 'node:path';
import { readZstdJsonl } from './zstd-frames.mjs';

const DS_HOME = process.env.DSH_HOME || 'D:/agent-data/.dsh';
const RUNS = path.join(DS_HOME, 'proactive', 'runs.jsonl');
const SESSIONS = path.join(DS_HOME, 'sessions');

const args = process.argv.slice(2);
const alarmIdx = args.indexOf('--alarm');
const alarmFilter = alarmIdx >= 0 ? args[alarmIdx + 1] : undefined;
const sessionId = args.find((a) => a.startsWith('session-'));

function readRuns() {
    if (!fs.existsSync(RUNS)) return [];
    return fs.readFileSync(RUNS, 'utf8').trim().split('\n')
        .map((line) => { try { return JSON.parse(line) } catch { return null } })
        .filter(Boolean);
}

function countBy(rows, key) {
    const out = {};
    for (const row of rows) {
        const k = key(row) ?? '(none)';
        out[k] = (out[k] || 0) + 1;
    }
    return Object.entries(out).sort((a, b) => b[1] - a[1]);
}

const runs = readRuns().filter((r) => !alarmFilter || r.alarmId === alarmFilter);
const failed = runs.filter((r) => r.decision === 'failed');
console.log(`runs: ${runs.length} 条，failed: ${failed.length} 条`);
console.log('失败 note 分布:');
for (const [k, v] of countBy(failed, (r) => (r.note || '').slice(0, 70))) {
    console.log(`  ${String(v).padStart(4)} × ${k}`);
}
if (!sessionId) {
    console.log('\n带 <sessionId> 参数可继续解出 turn/end.data.reason 的真实分布。');
    process.exit(0);
}

function findSessionFile(id) {
    const stack = [SESSIONS];
    while (stack.length) {
        const dir = stack.pop();
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (ent.name === id) {
                    const f = path.join(p, 'session.v4.jsonl.zstd');
                    if (fs.existsSync(f)) return f;
                }
                stack.push(p);
            }
        }
    }
    return undefined;
}

const file = findSessionFile(sessionId);
if (!file) {
    console.error(`\n未找到会话 ${sessionId} 的 v4 日志`);
    process.exit(1);
}
const events = readZstdJsonl(file);
const ends = events.filter((e) => e.type === 'turn/end');
console.log(`\n会话 ${sessionId}: ${events.length} 事件，${ends.length} 个 turn/end`);
console.log('reason.kind 分布:');
for (const [k, v] of countBy(ends, (e) => e.data?.reason?.kind)) {
    console.log(`  ${String(v).padStart(4)} × ${k}`);
}
const errors = ends.filter((e) => e.data?.reason?.kind === 'error');
console.log('error.code 分布:');
for (const [k, v] of countBy(errors, (e) => e.data?.reason?.error?.code)) {
    console.log(`  ${String(v).padStart(4)} × ${k}`);
}
console.log('\n最近 8 个 error（UTC）:');
for (const e of errors.slice(-8)) {
    const r = e.data.reason;
    console.log(`  ${new Date(e.time).toISOString().slice(0, 16)} | ${r.error?.code || '?'} | ${(r.error?.message || '').slice(0, 80)}`);
}
