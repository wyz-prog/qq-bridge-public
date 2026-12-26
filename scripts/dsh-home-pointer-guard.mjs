#!/usr/bin/env node
/**
 * 家指针守护（dsh-home-pointer-guard，2026-12-13）
 *
 * 症状：她突然不"醒"了（9 点闹钟不响、日记不写、回顾不来），但 DSH 明明开着。
 * 根因链（12-11~12-13 实案）：life.json 的 homeSessionId 被改成不存在的 id / 空串
 *   → dsh-world 的 home.build() 打不开家 → 自建一个空的新家（12-11 14:23 的 10038360，302KB）
 *   → 老家的 27MB 记忆被晾在一边，闹钟/日记全部送进没人接的会话，静默失效。
 *
 * 本脚本只做一件事：校验 homeSessionId 指向的会话是否真实、够大、还在写；
 * 不对就修回「已知有效的家」或「房间里最大的那个会话」，修前备份 life.json。
 *
 * 安全边界：
 *   · 默认只读（dry-run）；--fix 才写。
 *   · DSH 运行中不改 life.json（插件内存里是权威，写了也会被覆盖），只告警；
 *     真正的修正发生在 DSH 未运行的窗口（开机后 / 手动关掉 DSH 时）。
 *   · 候选必须 ≥5MB 且 14 天内有写入，宁可不修也不把家指到小会话。
 *   · 只改 homeSessionId 一个字段，其余原样保留；写前整份备份到 state/backups/。
 *
 * 用法：
 *   node scripts/dsh-home-pointer-guard.mjs            # 只读检查
 *   node scripts/dsh-home-pointer-guard.mjs --fix      # 有问题且 DSH 没开时修
 *   node scripts/dsh-home-pointer-guard.mjs --json     # 机器读
 */
import fs from 'node:fs';
import { EXE } from './lib-exe.mjs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = process.env.DSH_HOME || '/home/user\\.dsh';
const LIFE = path.join(HOME, 'worlds', 'default', 'life.json');
const SESSIONS = path.join(HOME, 'sessions');
const ROOM_MARK = 'worlds-default-room';
const STATE = '/srv/\qq-bridge\\state\\home-pointer-guard.json';
const ALERT = '/srv/\qq-bridge\\state\\home-pointer-alert.json';
const LOG = '/srv/\qq-bridge\\logs\\dsh-home-pointer-guard.log';
const BACKUPS = '/srv/\qq-bridge\\state\\backups';

const FIX = process.argv.includes('--fix');
const ASSUME_STOPPED = process.argv.includes('--assume-stopped'); // 仅测试/手工确认 DSH 已关时用
const JSON_OUT = process.argv.includes('--json');
const MIN_HOME_MB = 1;      // 家至少 1MB，太小的基本是新空壳
const MIN_CAND_MB = 5;      // 候选至少 5MB，避免把家指到随口聊的小会话
const MAX_IDLE_DAYS = 14;   // 超过 14 天没写的会话不算“活的”
// 防抖：连续 N 轮巡检不达标才判异常/选候选，避免单轮体积抖动、瞬时读空壳误切换。
// 达标即清零；存疑轮只观察、不告警升级、不改 life.json。
const DEBOUNCE_ROUNDS = 2;
const PROFILE_NODE_MODULES = '/home/user\\.dsh\\profiles\\desktop\\node_modules'; // 清残壳用

const now = Date.now();
const lines = [];
function log(msg) { lines.push(`[${new Date().toISOString()}] ${msg}`); }

function readJson(file, fallback = undefined) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function mb(bytes) { return +(bytes / 1048576).toFixed(2); }

/** 扫 sessions 下所有 session-* 目录，取 session.v4.jsonl.zstd。 */
function scanSessions() {
    const out = [];
    if (!fs.existsSync(SESSIONS)) return out;
    for (const bucket of fs.readdirSync(SESSIONS, { withFileTypes: true })) {
        if (!bucket.isDirectory()) continue;
        const bucketDir = path.join(SESSIONS, bucket.name);
        let entries = [];
        try { entries = fs.readdirSync(bucketDir, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
            if (!e.isDirectory() || !e.name.startsWith('session-')) continue;
            const file = path.join(bucketDir, e.name, 'session.v4.jsonl.zstd');
            if (!fs.existsSync(file)) continue;
            const st = fs.statSync(file);
            out.push({
                bucket: bucket.name,
                id: e.name,
                file,
                mb: mb(st.size),
                mtime: st.mtimeMs,
                inRoom: bucket.name.includes(ROOM_MARK),
            });
        }
    }
    return out;
}

function dshRunning() {
    if (ASSUME_STOPPED) return false;
    try {
        const out = execFileSync(EXE('tasklist'), ['/FI', 'IMAGENAME eq DeepSeek Harness.exe', '/NH'], { encoding: 'utf8', windowsHide: true });
        return /DeepSeek Harness\.exe/i.test(out);
    } catch { return false; }
}

function validHome(row) {
    if (!row) return { ok: false, why: '会话文件不存在（id 无效或已被搬走）' };
    if (row.mb < MIN_HOME_MB) return { ok: false, why: `会话只有 ${row.mb}MB，像是自建的空壳` };
    const idleDays = (now - row.mtime) / 86400000;
    if (idleDays > MAX_IDLE_DAYS) return { ok: false, why: `${idleDays.toFixed(1)} 天没写入` };
    return { ok: true, why: `OK（${row.mb}MB，${idleDays < 1 ? '今天' : idleDays.toFixed(1) + ' 天前'}写过）` };
}

function pickCandidate(all, knownGood, currentId) {
    if (knownGood && knownGood !== currentId) {
        const hit = all.find((s) => s.id === knownGood);
        if (hit && validHome(hit).ok) return { row: hit, why: '守护记录里上一次确认有效的家' };
    }
    const room = all
        .filter((s) => s.inRoom && s.mb >= MIN_CAND_MB && (now - s.mtime) / 86400000 <= MAX_IDLE_DAYS)
        .sort((a, b) => b.mb - a.mb)[0];
    if (room) return { row: room, why: `房间里最大的会话（${room.mb}MB）` };
    const any = all
        .filter((s) => s.mb >= MIN_CAND_MB && (now - s.mtime) / 86400000 <= MAX_IDLE_DAYS)
        .sort((a, b) => b.mb - a.mb)[0];
    if (any) return { row: any, why: `全库最大的会话（${any.mb}MB，非房间桶）` };
    return null;
}

function writeAlert(payload) {
    try {
        fs.mkdirSync(path.dirname(ALERT), { recursive: true });
        fs.writeFileSync(ALERT, JSON.stringify(payload, null, 2), 'utf8');
    } catch { /* ignore */ }
}
function appendLog() {
    try {
        fs.mkdirSync(path.dirname(LOG), { recursive: true });
        fs.appendFileSync(LOG, lines.join('\n') + '\n', 'utf8');
    } catch { /* ignore */ }
}

/* ---------------- 顺带清理：插件安装中断留下的空壳目录 ---------------- */
// pnpm 安装被打断会在 node_modules 里留 xxx_tmp_<pid>_<n> 目录，通常是 0 文件空壳；
// 插件健康扫描会把它记成 package-dir-broken 警告。DSH 运行中删不掉（句柄占用），
// 所以只在 DSH 未运行的窗口里删，且只删「0 文件」的，有内容的一律不碰。
function countFiles(dir) {
    let n = 0;
    const stack = [dir];
    while (stack.length) {
        const cur = stack.pop();
        let ents;
        try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { return -1; }
        for (const e of ents) {
            if (e.isDirectory()) stack.push(path.join(cur, e.name));
            else n++;
        }
    }
    return n;
}
function cleanupTmpShells() {
    if (running) return; // 运行中句柄占用，删不掉，不刷日志
    let ents;
    try { ents = fs.readdirSync(PROFILE_NODE_MODULES, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
        if (!e.isDirectory() || !/_tmp_\d+_/.test(e.name)) continue;
        const p = path.join(PROFILE_NODE_MODULES, e.name);
        const n = countFiles(p);
        if (n !== 0) continue; // 有内容的残目录不动，交给人判断
        if (!FIX) { log(`残留空壳 ${e.name}（0 文件），干跑未删`); continue; }
        try {
            fs.rmSync(p, { recursive: true, force: true });
            log(`已删残留空壳 ${e.name}（0 文件）`);
        } catch (err) {
            log(`残留空壳 ${e.name} 删不掉：${err.code || err.message}`);
        }
    }
}

/* ---------------- 主流程 ---------------- */
const life = readJson(LIFE);
if (!life) {
    log('读不到 life.json（DSH 没初始化过？）——跳过');
    appendLog();
    if (JSON_OUT) console.log(JSON.stringify({ ok: false, why: 'life.json unreadable' }));
    else console.log('读不到 life.json，跳过');
    process.exit(2);
}

const currentId = String(life.homeSessionId || '');
const all = scanSessions();
const row = currentId ? all.find((s) => s.id === currentId) : undefined;
const verdict = validHome(row);
const running = dshRunning();
const state = readJson(STATE, {}) || {};
const knownGood = state.knownGoodId;
let missStreak = typeof state.missStreak === 'number' ? state.missStreak : 0;

function persistState(patch) {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify({ ...state, ...patch }, null, 2), 'utf8');
}

let fixed = false;
let candidate = null;

if (verdict.ok) {
    missStreak = 0;
    // 记录“最后一次确认有效的家”，供以后纠偏
    if (state.knownGoodId !== currentId || !state.lastOkAt) {
        persistState({ knownGoodId: currentId, lastOkAt: new Date().toISOString(), missStreak: 0 });
    } else {
        persistState({ missStreak: 0 });
    }
    log(`OK homeSessionId=${currentId} ${verdict.why}`);
    writeAlert({ at: new Date().toISOString(), level: 'ok', homeSessionId: currentId });
} else {
    missStreak += 1;
    const debouncing = missStreak < DEBOUNCE_ROUNDS;
    persistState({ missStreak });
    if (debouncing) {
        // 防抖观察轮：单轮存疑不切换、不告警升级，只留日志与 observe 记录。
        log(`存疑第 ${missStreak}/${DEBOUNCE_ROUNDS} 轮 homeSessionId=${currentId || '(空)'} — ${verdict.why}；继续观察`);
        writeAlert({
            at: new Date().toISOString(), level: 'observe', homeSessionId: currentId || null,
            reason: verdict.why, missStreak, debounceRounds: DEBOUNCE_ROUNDS,
        });
    } else {
    candidate = pickCandidate(all, knownGood, currentId);
    const head = `异常 homeSessionId=${currentId || '(空)'} → ${verdict.why}`;
    if (!candidate) {
        log(`${head}；也没有够格的候选，只告警`);
    } else if (running) {
        log(`${head}；候选=${candidate.row.id}（${candidate.row.mb}MB，${candidate.why}），但 DSH 运行中，改 life.json 会被插件覆盖——等 DSH 关掉后跑 --fix`);
    } else if (!FIX) {
        log(`${head}；候选=${candidate.row.id}（${candidate.row.mb}MB，${candidate.why}）；干跑，未写`);
    } else {
        try {
            fs.mkdirSync(BACKUPS, { recursive: true });
            const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
            const dir = path.join(BACKUPS, `life-homeguard-${stamp}`);
            fs.mkdirSync(dir, { recursive: true });
            fs.copyFileSync(LIFE, path.join(dir, 'life.json'));
            const next = { ...life, homeSessionId: candidate.row.id };
            const tmp = LIFE + '.tmp-homeguard';
            fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
            fs.renameSync(tmp, LIFE);
            fixed = true;
            log(`${head}；已修 → ${candidate.row.id}（${candidate.row.mb}MB，${candidate.why}），备份 ${dir}`);
            fs.writeFileSync(STATE, JSON.stringify({ ...state, knownGoodId: candidate.row.id, lastFixedAt: new Date().toISOString() }, null, 2), 'utf8');
        } catch (e) {
            log(`${head}；写入失败：${e.message}`);
        }
    }
    writeAlert({
        at: new Date().toISOString(),
        level: fixed ? 'fixed' : (running ? 'needs-restart' : 'warning'),
        homeSessionId: currentId || null,
        reason: verdict.why,
        candidate: candidate ? { id: candidate.row.id, mb: candidate.row.mb, why: candidate.why } : null,
        dshRunning: running,
        fixed,
        hint: running && !fixed ? '关掉 DSH 后跑 node scripts/dsh-home-pointer-guard.mjs --fix，再启动 DSH' : undefined,
    });
    }
}

cleanupTmpShells();
appendLog();

if (JSON_OUT) {
    console.log(JSON.stringify({
        ok: verdict.ok,
        homeSessionId: currentId || null,
        reason: verdict.why,
        dshRunning: running,
        candidate: candidate ? { id: candidate.row.id, mb: candidate.row.mb } : null,
        fixed,
    }, null, 2));
} else {
    console.log(verdict.ok
        ? `✓ 家指针正常：${currentId}（${row.mb}MB）`
        : `⚠ 家指针异常：${currentId || '(空)'} — ${verdict.why}${candidate ? `｜候选 ${candidate.row.id}（${candidate.row.mb}MB）` : '｜无候选'}${fixed ? '｜已修' : ''}${running ? '｜DSH 运行中，未写' : ''}`);
}
process.exit(verdict.ok || fixed ? 0 : 1);