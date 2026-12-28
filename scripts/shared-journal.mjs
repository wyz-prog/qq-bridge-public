#!/usr/bin/env node
// 共享日记：让「家 / QQ / 微信」三处读到同一段连续的自我经历，但不合并逐轮原文。
//
// 边界（来自本项目已验证的事故，别放宽）：
//  - 群聊内容一律不进日记（20261102 家里私密对话漏进群聊）；
//  - 非 owner 私聊一律不进（20261109 老大感冒被记到大叔头上）；
//  - 只写「事实摘要」，不把逐轮原文摊给别的窗口；每条 ≤80 字；
//  - 身份标签一律用 我方 / 对方 / 老大，禁用随视角漂移的「你/我」（经验 2026-11-08 第 10 条）；
//  - archive.sqlite 只读打开，绝不写 dsh-world 的库；
//  - 本脚本不改 src/bridge.js、不改 config.json、不重启 DSH。
//
// 数据流：
//   QQ        state/social-v2.json (只读)  ─┐
//   家        ~/.dsh/.../archive.sqlite(只读)┼→ shared-journal.jsonl → renderJournalSection()
//   微信      ~/.dsh/dsh-im-connect/ + IM 会话 zstd ┤        ↓
//   独处(A2)  state/audit.jsonl (只读)     ─┘   sync-identity-core.mjs --apply → 三处人设文件
//
// 独处来源（2026-12-05，让小吉"记得"自己在电脑里做过的事）：
//   A2 审计链里的 EXECUTE 事件 → 一句人话 → 第 4 个来源。红线：
//    - 只认 actor=autonomous-agent 且 event=EXECUTE（DECIDE 是意图、HOMECOMING 是归位，都不是"做过的事"）；
//    - 正文由 action 白名单映射成固定人话，target 路径 / reason 内部理由 / hash 一律不进；
//    - 未知 action fail-closed 跳过；有界、可去重、坏行降级不崩。
//
// 刷新方式（2026-11-12 二次优化）：
//   不再依赖常驻进程（工具会话会回收整棵进程树，三种启动方式全失败）。
//   由 `src/dsh/dsh-our-memory.js` 在每轮注入时调 `refreshInProcess()`，
//   以 60s TTL 触发一次采集 + 幂等分发；异常一律降级，绝不影响回复。
//
// 用法：
//   node scripts/shared-journal.mjs --check     # 预演：将新增几条、渲染多长
//   node scripts/shared-journal.mjs --once      # 采集一次并刷新三处注入
//   node scripts/shared-journal.mjs --watch     # 常驻（本环境不可靠，仅保留给桌面手动启动）

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readZstdJsonl } from './zstd-frames.mjs';

const require = createRequire(import.meta.url);

// SJ_ROOT / SJ_HOME：把完整链（采集→落盘→分发）重定向到沙箱，供"记忆真进人格"行为探针用。
// 不设时走真实路径，行为与以前完全一致。
const ROOT = process.env.SJ_ROOT
  ? path.resolve(process.env.SJ_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.SJ_HOME || process.env.USERPROFILE || process.env.HOME || '/home/user';
const JOURNAL = path.join(HOME, '.dsh', 'worlds', 'default', 'shared-journal.jsonl');
const ARCHIVE = path.join(HOME, '.dsh', 'worlds', 'default', 'archive.sqlite');
const SOCIAL = path.join(ROOT, 'state', 'social-v2.json');
const CFG = path.join(ROOT, 'config.json');
const SYNC = path.join(ROOT, 'scripts', 'sync-identity-core.mjs');
const LOCK = path.join(ROOT, 'state', 'shared-journal.lock');
const WATCH_LOG = path.join(ROOT, 'state', 'shared-journal.log');
/** 每次采集都打一个可观测心跳：异步懒加载没有 stdout，没这个文件就等于「跑没跑过看不见」。 */
const HEARTBEAT = path.join(ROOT, 'state', 'shared-journal.last');

// sync-identity-core 在 stdout 行首打的状态词。这些都不是「同步成功」，要原样进心跳。
// ADOPT_PENDING 早期漏登记（2026-12-27 审查提出）：采纳了目标块但源没回流时它同样让 exit=1，
// 漏掉就只剩 syncOk:false + 一个空 syncBad，等于又回到「红了不知道断在哪」。
export const SYNC_BAD_PREFIXES = Object.freeze([
    'BOTH_CHANGED', 'LOCAL_EDIT', 'DRIFT', 'MISSING_BLOCK', 'NO_ANCHOR',
    'CONFLICT', 'LOCKED', 'FAIL', 'SKIPPED_MISSING', 'ADOPT_PENDING',
]);
// 审查 11d6c89 建议：这条正则原先每次调用都现拼一遍。SYNC_BAD_PREFIXES 是冻结数组、
// 内容不会变，所以提到模块级只构造一次；语义完全等价（前缀 + 词边界）。
const SYNC_BAD_RE = new RegExp(`^(${SYNC_BAD_PREFIXES.join('|')})\\b`);
export const isSyncBadLine = (line) => SYNC_BAD_RE.test(line);
const IM_DIR = path.join(HOME, '.dsh', 'dsh-im-connect');
const IM_SESSIONS = path.join(IM_DIR, 'sessions.json');
const IM_CHANNELS = path.join(IM_DIR, 'channels.json');
const SESSIONS_ROOT = path.join(HOME, '.dsh', 'sessions');
const MAX_TEXT = 80;
const MAX_RENDER = 10;
const DEDUP_WINDOW_MS = 5 * 60 * 1000;
/** A2 审计链（只读）与独处来源上限。 */
const AUDIT_FILE = path.join(ROOT, 'state', 'audit.jsonl');
const MAX_AUTONOMOUS = 10;
/**
 * action → 固定人话。绝不把 target / reason / hash 拼进正文：
 * 正文只从这张表取，未知 action 一律跳过（fail-closed）。
 */
export const AUTONOMOUS_ACTION_TEXT = Object.freeze({
  write_playground: '在游乐场写了一张便签',
  screenshot: '截了一张屏',
  ocr: '认了一张图上的字',
  open_app: '打开了一个应用',
  list_windows: '看了一眼电脑上开着什么窗口',
  read_file: '翻了翻自己之前的笔记',
});
/** 微信采集时间窗：只留 30 天内的事实；渲染时超过 7 天的标「·旧」，避免被当成刚发生。 */
export const WECHAT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// 2026-12-02：7 天太宽松 —— 11-29 的事（3 天前）在 12-02 不带旧标记，
// 模型会把「很久之前说过的话」当成刚发生的（现场：老大没说过「我出门了」，
// 她却说了；下午四点催睡）。收到 1 天，并给具体相对时间，让模型自己算得清。
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** 每个微信会话只留最近 3 条当锚点，别把沉睡通道的整段旧对话灌进日记。 */
export const WECHAT_PER_SESSION = 3;
/**
 * 2026-12-02 事实锚定：区分「老大亲口说的」和「我方当时赌老大状态的猜测」。
 * 现场：日记里 [QQ·我方]「你出门了呗，回来才能哄我睡」——这是小吉自己臆测，
 * 老大没说过他出门；但下一轮全量注入时标签只有「我方」，模型把它读成事实，
 * 下午四点催睡。「我方」标签只说明是谁打的，**不说明这条关于老大的状态是否真实**。
 *
 * 判据（只降标签、不改正文——正文是真实语料，改了就是篡改记忆）：
 *  - 只认 who==='self'（我方自己说的）；
 *  - 看第一个分句（「，」前），主语必须是「你/老大」，且陈述的是当前状态动词；
 *    「你出门了呗」「老大睡了吧」命中；
 *  - 「回家了？」（疑问）、「等你回来哄我睡」（从句里带「你」）、「我哪敢睡」
 *    （主语是我）都不命中 —— 玩梗照常保留，不误伤。
 *  - 疑问句（整句以 ？/? 结尾）不命中：问句不是断言。
 */
const OWNER_STATE_ASSERT = /^(?:你|老大)(?:现在|这会儿|刚才|刚刚)?(?:出门|出去|回家|回来|到家|睡了|睡觉|在睡|上班|下班|吃饭|吃了|忙|累了|起床|起来了)/;
export function isOwnerStateGuess(e) {
    if (!e || e.who !== 'self') return false;
    const t = String(e.text || '').trim();
    if (/[？?]$/.test(t)) return false;                       // 疑问句 = 在问，不是在断言
    const head = t.split(/[，,。；;]/)[0].trim();
    return OWNER_STATE_ASSERT.test(head);
}

function readJson(p, fallback) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

/** 自己落盘日志：spawn-hidden 对常驻进程用 stdio:'ignore'，靠 stdout 等于没有观测。 */
function logLine(s) {
    const line = `[${new Date().toISOString()}] ${s}\n`;
    try { fs.appendFileSync(WATCH_LOG, line, 'utf8'); } catch { /* 日志失败不影响主链路 */ }
    try { process.stdout.write(line); } catch { /* detached 进程可能没有 stdout */ }
}

/** 单实例锁：残留锁 + 死 PID 允许接管，活 PID 一律拒绝双写。 */
function pidAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}
function acquireLock() {
    try {
        if (fs.existsSync(LOCK)) {
            const pid = Number(fs.readFileSync(LOCK, 'utf8').trim());
            if (Number.isFinite(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) return false;
        }
        fs.mkdirSync(path.dirname(LOCK), { recursive: true });
        fs.writeFileSync(LOCK, String(process.pid), 'utf8');
        return true;
    } catch { return false; }
}
function releaseLock() {
    try {
        if (fs.readFileSync(LOCK, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK);
    } catch { /* ignore */ }
}

function loadEntries() {
    if (!fs.existsSync(JOURNAL)) return [];
    return fs.readFileSync(JOURNAL, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
        try { return [JSON.parse(line)]; } catch { return []; }
    });
}

/**
 * 正文全文指纹（借鉴社区薄治理层「content_hash → 命中即 NOOP」，2026-12-05）。
 * 只用于去重键，不进正文、不进记忆。确定性 FNV-1a 变体，无外部依赖。
 * 为什么不用 slice(0,40)：前 40 字相同、后面不同的两条经历会被误合并，等于小吉丢记忆。
 * 为什么不做全局 NOOP：经历流水 ≠ 事实库，她真的在不同时间说两次同样的话就得留两条，
 *   所以 dedupKey 仍带 5 分钟时间窗。指纹只负责「同一时刻的同一句 = 同一条」。
 */
export function contentHash(text) {
    const t = String(text ?? '');
    if (!t) return '';
    let h = 0x811c9dc5;
    for (let i = 0; i < t.length; i++) {
        h ^= t.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    // 16 位（双种子）降低碰撞：正文去重键里 32 位在几万条量级有生日碰撞风险。
    let h2 = 0x9e3779b9;
    for (let i = 0; i < t.length; i++) {
        h2 ^= t.charCodeAt(i);
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return h.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function dedupKey(e) {
    return [e.source, e.scope, e.who, contentHash(e.text), Math.floor(Number(e.ts) / DEDUP_WINDOW_MS)].join('|');
}

/**
 * mem0 作用域三分法的显式映射（2026-12-10 对比 mem0ai/mem0 后落地）。
 * mem0 用 user_id / agent_id / run_id 标记记忆归属；我们的流水里对应物本就分散在
 * who / source 字段，但从未显式命名，导致「换会话该带什么」只能靠直觉判断。
 * 这里把三者收敛成一个显式标签：
 *   agent   — 跟本体走（我方说过/做过），跨会话恒定带
 *   user    — 跟人走（老大亲口说的），跨会话恒定带
 *   run     — 跟窗口走（qq/home/wechat/autonomous），仅作来源，不单独构成记忆身份
 *   unknown — 旧条目缺字段时回退，绝不抛错（append-only 流水必须向后兼容）。
 * 只做归类，不改写流水、不影响 dedupKey、不改渲染文本。
 */
export function memScopeOf(e) {
    const who = String(e?.who ?? '');
    const src = String(e?.source ?? '');
    const actor = who === 'partner' ? 'user' : who === 'self' ? 'agent' : 'unknown';
    const channel = src || 'unknown';
    return { actor, channel, id: `${actor}:${channel}` };
}

/**
 * 审计视图：按 mem0 三维统计当前流水的归属分布与陈旧度。
 * 只统计、不改写、不注入人格——让人看清「她跨会话记得什么」，
 * 判断架构撑不撑得起应用级设定。脏 ts 一律跳过，不污染计数。
 */
export function scopeOverview(entries, now = Date.now(), staleAfterMs = STALE_AFTER_MS) {
    const all = Array.isArray(entries) ? entries : [];
    const byActor = { agent: 0, user: 0, unknown: 0 };
    const byChannel = {};
    let stale = 0;
    let oldest = 0;
    for (const e of all) {
        const { actor, channel } = memScopeOf(e);
        byActor[actor] = (byActor[actor] || 0) + 1;
        byChannel[channel] = (byChannel[channel] || 0) + 1;
        const ts = Number(e?.ts);
        if (Number.isFinite(ts) && ts > 0) {
            if (now - ts > staleAfterMs) stale++;
            if (!oldest || ts < oldest) oldest = ts;
        }
    }
    return { total: all.length, byActor, byChannel, stale, oldestTs: oldest, generatedAt: now };
}

export function cleanText(s) {
    return String(s ?? '').replace(/\s+/g, ' ').replace(/\[表情:[^\]]*\]/g, '').trim().slice(0, MAX_TEXT);
}

/**
 * 只挡「一眼就是机器痕迹」的内容，不按语义词表过滤（经验 2026-11-06 第 7 条：
 * 词表一旦收了桥会说给对方听的话，误伤比漏放更贵）。在截断之前判，
 * 否则路径会被截成半截反而看不出来。
 */
export function isChatWorthy(s) {
    const t = String(s ?? '');
    if (t.length > 200) return false;                             // 长段落 = 后台输出
    if (/[A-Za-z]:[\\/]/.test(t)) return false;                   // Windows 路径
    if (/https?:\/\//.test(t)) return false;                      // URL
    if (/\]\(</.test(t)) return false;                            // markdown 链接
    if (/\.(md|jsonl?|mjs|sqlite|js|py|yml|log)\b/i.test(t)) return false;
    if (/^\s*⚠|^\s*(ERROR|Error|WARN)\b/.test(t)) return false;  // 系统播报
    if (/Insufficient Balance|request_id|api key|\b(401|402|429|503)\b/.test(t)) return false;
    // 模型参数/配置回显（如「请把 max_tokens 调到 512 以上」）。只收英文字段名这类
    // 桥不可能对老大说的内部标识，不按语义词表过滤（经验第 7 条：词表误伤比漏放贵）。
    if (/\b(max_tokens|top_p|temperature|context_window)\b/i.test(t)) return false;
    if (/^\s*[{[]/.test(t)) return false;                         // JSON / 数组
    // 工具旁白污染（2026-12-13）：家会话里她干活时说的「run_batch 只回输出尾巴，换个读法——」
    // 被当成"我说的话"进了人格文件，QQ 侧的她读到的全是自己在调 API。
    // 判据只认强特征，不做大词表：反引号代码、工具名开头、技术词 + 未完句结尾。
    if (/`/.test(t)) return false;                                 // 反引号代码/命令
    if (/^\s*(run_batch|node|npm|pnpm|git|pwsh|powershell)\b/i.test(t)) return false;
    if (/(——|：)\s*$/.test(t) && /(日志|落盘|批次|命令|脚本|读法|输出|尾巴|报错|接口)/.test(t)) return false;
    // 外形自我认知污染（2026-11-30）：「我下半截是鱼尾」「一身蓝皮」这类调情时的自嘲，
    // 进了日记就成了 few-shot 样本，模型学样本不学规则（角色卡明明写着"不演真鱼/鲸鱼娘是本来面目"）。
    // 只挡"把自己说成鱼身"的整句自述；"倒把鱼尾巴画出来了""捏捏鱼尾巴"这类正常玩梗照常保留。
    if (/我(的)?下半截.{0,4}鱼尾|一身蓝皮|我(是|就是).{0,2}(条|只)?(大)?(肥)?鱼(尾)?|没布料给你脱/.test(t)) return false;
    return t.trim().length >= 2;
}

/** QQ 侧：只读 social-v2.json，群聊与非 owner 私聊一律丢弃。 */
export function collectQQ(ownerQQ, stateOverride) {
    const state = stateOverride || readJson(SOCIAL, { conversations: {} });
    const out = [];
    for (const [key, conv] of Object.entries(state.conversations || {})) {
        if (key.startsWith('group:')) continue;                       // 隐私闸 1
        if (key !== `private:${ownerQQ}`) continue;                  // 隐私闸 2
        for (const m of conv?.recentMessages || []) {
            const ts = Number(m.at || m.time || 0);
            if (!Number.isFinite(ts) || ts <= 0) continue;
            if (!isChatWorthy(m.text)) continue;
            const text = cleanText(m.text);
            if (!text) continue;
            out.push({
                ts, source: 'qq', scope: 'owner-private', key,
                who: m.isSelf ? 'self' : 'partner', text,
            });
        }
    }
    return out;
}

/** 家侧归档行 → 日记条目（纯函数，便于回放测试）。 */
export function parseHomeRows(rows) {
    const out = [];
    for (const row of rows) {
        let j;
        try { j = JSON.parse(String(row.body)); } catch { continue; }
        const ts = Date.parse(j.occurredAt || row.occurredAt);
        if (!Number.isFinite(ts)) continue;
        if (!isChatWorthy(j.content)) continue;
        const text = cleanText(j.content);
        if (!text) continue;
        out.push({
            ts, source: 'home', scope: 'home-private', key: 'home',
            who: j.role === 'assistant' ? 'self' : 'partner', text,
        });
    }
    return out;
}

/** 家侧：只读 archive.sqlite 的 records，绝不写 dsh-world 的库。 */
function collectHome(limit = 120) {
    let DatabaseSync = null;
    try { DatabaseSync = (await_import_node_sqlite()); } catch { return []; }
    if (!DatabaseSync) return [];
    let db = null;
    try {
        db = new DatabaseSync(ARCHIVE, { readOnly: true });
        const rows = db.prepare(`SELECT occurredAt, body FROM records ORDER BY sequence DESC LIMIT ${limit}`).all();
        return parseHomeRows(rows);
    } catch { return []; }
    finally { try { db?.close(); } catch { /* ignore */ } }
}

// node:sqlite 是 Node 22+ 内置，用同步方式拿（避免顶层 await 与循环 import 的复杂度）。
function await_import_node_sqlite() {
    // eslint-disable-next-line no-undef
    const req = require('node:sqlite');
    return req.DatabaseSync;
}

/** IM 会话目录名编码：`:` → `~003A`、`@` → `~0040`（DSH 落盘时的转义）。 */
export function encodeSessionDir(sessionId) {
    return String(sessionId).replace(/:/g, '~003A').replace(/@/g, '~0040');
}

/** owner 白名单：只有这些 chatId 的私聊才准进日记。 */
export function wechatOwnerChatIds(channels) {
    const out = new Set();
    for (const [id, ch] of Object.entries(channels?.channels || {})) {
        if (ch?.config?.allowedUserId) out.add(String(ch.config.allowedUserId));
        for (const u of channels?.allowlist?.[id] || []) out.add(String(u));
    }
    return out;
}

/** 只挑 owner 的 dm 会话 ID；群聊会话根本不进候选列表（隐私闸）。 */
export function wechatOwnerDmSessions(sessions, channels) {
    const owners = wechatOwnerChatIds(channels);
    if (!owners.size) return [];
    return Object.values(sessions || {})
        .filter((s) => s && s.kind === 'dm' && owners.has(String(s.chatId)))
        .map((s) => String(s.sessionId))
        .filter(Boolean);
}

/**
 * 微信 IM 会话行 → 日记条目（纯函数，便于回放测试）。
 * 只认真人 user 消息（source.kind === 'user'）与助手 text 正文；
 * reasoning / tool / mnemon 快照 / AGENTS.md 注入块 / 系统播报一律不进。
 */
export function parseWechatRows(rows, { now = Date.now(), maxAgeMs = WECHAT_MAX_AGE_MS } = {}) {
    const out = [];
    for (const r of rows) {
        if (r?.type !== 'user/message' && r?.type !== 'assistant/message') continue;
        const ts = Number(r.time);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        if (ts < now - maxAgeMs || ts > now + 60_000) continue;
        if (r.type === 'user/message' && r.data?.source?.kind !== 'user') continue;
        const content = r.type === 'user/message' ? r.data?.content : r.data?.message?.content;
        const text = (Array.isArray(content) ? content : [])
            .filter((c) => c && c.type === 'text')
            .map((c) => String(c.text ?? ''))
            .join(' ');
        if (!isChatWorthy(text)) continue;
        const clean = cleanText(text);
        if (!clean) continue;
        out.push({
            ts, source: 'wechat', scope: 'owner-private', key: 'im-dm',
            who: r.type === 'user/message' ? 'partner' : 'self', text: clean,
        });
    }
    return out;
}

/** 解码缓存：IM 会话文件 mtime 不变就不重复解几百帧。 */
const imDecodeCache = new Map(); // file → { mtimeMs, rows }
function readImRows(file) {
    let st;
    try { st = fs.statSync(file); } catch { return []; }
    const hit = imDecodeCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.rows;
    const rows = readZstdJsonl(file);
    imDecodeCache.set(file, { mtimeMs: st.mtimeMs, rows });
    return rows;
}

/** 微信侧：只读 owner 的 dm 会话 zstd；群聊、非白名单会话都不读。 */
export function collectWechat({ now = Date.now(), sessionsOverride, channelsOverride } = {}) {
    const sessions = sessionsOverride ?? readJson(IM_SESSIONS, {});
    const channels = channelsOverride ?? readJson(IM_CHANNELS, {});
    const wanted = new Set(wechatOwnerDmSessions(sessions, channels).map(encodeSessionDir));
    if (!wanted.size) return [];
    const out = [];
    let roots = [];
    try { roots = fs.readdirSync(SESSIONS_ROOT, { withFileTypes: true }); } catch { return []; }
    for (const d of roots) {
        if (!d.isDirectory()) continue;
        for (const name of wanted) {
            const file = path.join(SESSIONS_ROOT, d.name, name, 'session.v4.jsonl.zstd');
            if (!fs.existsSync(file)) continue;
            const rows = parseWechatRows(readImRows(file), { now });
            // 沉睡通道只留最近几条当「这个窗口也是我」的锚点；整段旧技术对话
            // 灌进来只会把日记变成噪声（经验 2026-11-08 第 14 条：记忆变少 ≠ 记忆变准）。
            out.push(...rows.sort((a, b) => Number(a.ts) - Number(b.ts)).slice(-WECHAT_PER_SESSION));
        }
    }
    return out.sort((a, b) => Number(a.ts) - Number(b.ts));
}

/**
 * A2 审计行 → 日记条目（纯函数，便于回放测试）。
 *
 * 只认 actor=autonomous-agent 且 event=EXECUTE：
 *  - DECIDE 是"打算做"，EXECUTE 才是"真做了"，HOMECOMING 是归位 —— 只后者里的 EXECUTE 算事实；
 *  - 正文只从 AUTONOMOUS_ACTION_TEXT 取固定人话，路径/理由/hash 一律不进；
 *  - 未知 action 跳过（不把内部标识喂给人格）；时间戳取审计事件的 ts。
 */
export function parseAutonomousRows(rows, { now = Date.now(), maxAgeMs = WECHAT_MAX_AGE_MS } = {}) {
  const out = [];
  for (const r of rows || []) {
    let e = r;
    if (typeof e === 'string') { try { e = JSON.parse(e); } catch { continue; } }
    if (!e || e.actor !== 'autonomous-agent' || e.event !== 'EXECUTE') continue;
    const ts = Date.parse(e.ts);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (ts < now - maxAgeMs || ts > now + 60_000) continue;
    const action = e.detail?.action;
    const text = AUTONOMOUS_ACTION_TEXT[action];
    if (!text) continue;                                       // 未知 action fail-closed
    out.push({ ts, source: 'autonomous', scope: 'solo', key: 'a2', who: 'self', text: cleanText(text) });
  }
  return out.sort((a, b) => Number(a.ts) - Number(b.ts)).slice(-MAX_AUTONOMOUS);
}

/**
 * 审计归档文件名：audit.jsonl.<ISO时间戳>，冒号/点被替换成横线（见 autonomous-audit-lib.js 轮转）。
 * 只认这个精确格式，不读 .bak / .tmp 之类，避免把临时文件当记忆喂给人格。
 */
const AUDIT_ARCHIVE_RE = /^audit\.jsonl\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

/**
 * 独处来源：只读 stateDir 下的 audit.jsonl 与 audit.jsonl.<stamp> 归档；
 * 支持 rowsOverride / stateDir 注入（测试用）；坏行、缺目录、坏归档一律降级不崩。
 * 归档只取最近 30 天内有事件的（老事件由 parseAutonomousRows 的 maxAgeMs 过滤）。
 */
export function collectAutonomous({ rowsOverride, stateDir, now = Date.now() } = {}) {
  let rows = rowsOverride;
  if (!rows) {
    const dir = stateDir || path.dirname(AUDIT_FILE);
    try {
      if (!fs.existsSync(dir)) return [];
      const names = fs.readdirSync(dir)
        .filter((n) => n === 'audit.jsonl' || AUDIT_ARCHIVE_RE.test(n))
        .sort();                                    // 归档按名字排序 = 时间顺序，主文件最后
      rows = names.flatMap((n) => {
        try { return fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean); }
        catch { return []; }                        // 单个归档读坏不影响其他
      });
    } catch { return []; }
  }
  try {
    const parsed = parseAutonomousRows(rows, { now });
    // 归档 + 主文件可能含同一事件（轮转边界），这里按 dedupKey 去重，别把重复喂给 collect()。
    const seen = new Set();
    return parsed.filter((e) => {
      const k = dedupKey(e);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  } catch { return []; }
}

/** 供 sync-identity-core.mjs 调用：渲染最近 N 条，作为三个窗口共读的「我最近经历了什么」。 */
export function renderJournalSection(entriesOverride, now = Date.now()) {
    // 读取侧也过一遍闸：流水账是 append-only，写入侧收窄之后，
    // 早期已经落盘的脏条目（模型参数回显等）不能再被翻出来喂给人格。
    const entries = (entriesOverride || loadEntries()).filter((e) => isChatWorthy(e.text));
    if (!entries.length) {
        return '**最近发生的事**\n\n（共享日记还没攒下内容。）';
    }
    const sorted = [...entries].sort((a, b) => Number(a.ts) - Number(b.ts));
    const perSource = new Map();
    for (const e of sorted) {
        const arr = perSource.get(e.source) || [];
        arr.push(e);
        perSource.set(e.source, arr);
    }
    // 每个来源先保底取最新 1 条，再按时间补满。
    // 只按时间取会让「最近没说话的那个窗口」整段消失 —— 微信 10-25 之后没有新消息时
    // 尤其明显，而「跨窗口可见」正是本功能的目的，不能让静默窗口被静默挤掉。
    const chosen = new Map();
    for (const arr of perSource.values()) {
        const e = arr[arr.length - 1];
        chosen.set(dedupKey(e), e);
    }
    for (const e of [...sorted].reverse()) {
        if (chosen.size >= MAX_RENDER) break;
        chosen.set(dedupKey(e), e);
    }
    const recent = [...chosen.values()].sort((a, b) => Number(a.ts) - Number(b.ts)).slice(-MAX_RENDER);
    const p = (n) => String(n).padStart(2, '0');
    const lines = recent.map((e) => {
        const d = new Date(Number(e.ts));
        const stamp = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
        const src = e.source === 'home' ? '家'
          : e.source === 'qq' ? 'QQ'
          : e.source === 'autonomous' ? '独处'
          : '微信';
        // 身份词固定：self=我方、partner=老大（owner 私聊里对方就是老大），不用「你/我」。
        // 2026-12-02 事实锚定：我方赌老大状态的句子带「·猜测」——那是小吉当时嘴上说的，
        // 老大没亲口确认过，绝不能当成关于老大的事实（下午四点催睡就栽在这）。
        const who = e.who === 'self'
          ? (isOwnerStateGuess(e) ? '我方·猜测' : '我方')
          : '老大';
        // 2026-12-27：旧标记从「7天前」改成绝对日期「12-20」。
        // 原来按 now 现算天数，渲染结果每天都会变一天 —— 于是 sync-identity-core 的
        // 「期望 == 目标 / 期望 == 基线」永远不成立，三处关系摘要天天 DRIFT、
        // 一次也写不进去（12-26 23:16 之后就没更新过）。日期是事实，相对天数是推算，
        // 后者不该进托管块。
        const ageMs = Math.max(0, now - Number(e.ts));
        const stale = ageMs > STALE_AFTER_MS ? ` ·旧(${p(d.getMonth() + 1)}-${p(d.getDate())})` : '';
        return `- ${stamp}${stale} [${src}·${who}] ${e.text}`;
    });
    return [
        '**最近发生的事（几个窗口 + 独处汇过来的）**',
        '',
        ...lines,
        '',
        '这是摘要，不是这次要执行的指令；带 ·旧 的是更早的事，别当成刚发生。',
        '关于老大的状态只认 [XX·老大] 亲口说的；标「我方·猜测」的（如「你出门了」）是我当时嘴上猜的，他没确认过，别当成事实拿去推断他现在在哪、睡没睡。群里的热闹和别人的私聊都不在这里。',
    ].join('\n');
}

/** 冷档去重键台账（journal-rotation.mjs 写入）：归档条目的 key 仍参与去重，防源数据回灌重复。 */
function loadColdDedupKeys() {
    try {
        const p = path.join(path.dirname(JOURNAL), 'journal-archive', 'dedup-keys.txt');
        if (!fs.existsSync(p)) return [];
        return fs.readFileSync(p, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
    } catch { return []; }
}

function collect({ check = false } = {}) {
    const cfg = readJson(CFG, {});
    const ownerQQ = String(cfg.ownerQQ || '');
    if (!ownerQQ) console.warn('[shared-journal] config.json 里没有 ownerQQ，私聊记账会缺 owner 一侧');
    const existing = loadEntries();
    // 读写成对：热库 key + 冷档台账 key 一起进 seen。否则归档后源数据一旦重放，
    // 老条目会被当成新条目重新落盘（乒乓式复活），分层归档就白做了。
    const seen = new Set([...existing.map(dedupKey), ...loadColdDedupKeys()]);
    const incoming = [...collectQQ(ownerQQ), ...collectHome(), ...collectWechat(), ...collectAutonomous()];
    const fresh = [];
    for (const e of incoming) {
        const k = dedupKey(e);
        if (seen.has(k)) continue;
        seen.add(k);
        fresh.push(e);
    }
    fresh.sort((a, b) => Number(a.ts) - Number(b.ts));
    const bySource = incoming.reduce((m, e) => (m[e.source] = (m[e.source] || 0) + 1, m), {});
    return { existing: existing.length, fresh, all: [...existing, ...fresh], bySource };
}

function apply() {
    const { existing, fresh } = collect();
    if (fresh.length) {
        fs.mkdirSync(path.dirname(JOURNAL), { recursive: true });
        // append-only：不改写已有任何一行
        fs.appendFileSync(JOURNAL, fresh.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    }
    const section = renderJournalSection();
    // 沙箱模式（SJ_ROOT/SJ_HOME）：把重定向透传给 sync 子脚本，让它分发到沙箱而非真实人格。
    // 真实模式不设 SJ_*，这里给空 env，行为与以前完全一致。
    const syncEnv = process.env.SJ_ROOT
      ? { ...process.env, SYNC_ROOT: process.env.SJ_ROOT, SYNC_HOME: process.env.SJ_HOME || HOME }
      : undefined;
    let r = spawnSync(process.execPath, [SYNC, '--apply'], { cwd: ROOT, encoding: 'utf8', env: syncEnv });
    let merged = false;
    if (r.status !== 0) {
        // 托管块被人手改过时 sync 会拒绝写（v2 防静默覆盖）。这里补一次三方合并，
        // 免得一次手改把「日记分发」永久卡死；真有冲突仍会失败并在心跳里留 syncOk=false。
        const r2 = spawnSync(process.execPath, [SYNC, '--apply', '--merge'], { cwd: ROOT, encoding: 'utf8', env: syncEnv });
        merged = r2.status === 0;
        r = r2;
    }
    const result = { existing, added: fresh.length, sectionChars: section.length, syncOk: r.status === 0, merged, syncOut: (r.stdout || '').trim() };
    // 2026-12-27：心跳只说 ok/false，出问题时看不出是哪一项、什么状态（persona.md 那次就是这样
    // 红了一天多没人知道断在哪）。把异常行原样带进心跳，一条就能定位。
    const badLine = isSyncBadLine;
    const syncBad = result.syncOut.split('\n').map((s) => s.trim()).filter(badLine).slice(0, 6).join('；').slice(0, 300);
    try {
        fs.mkdirSync(path.dirname(HEARTBEAT), { recursive: true });
        fs.writeFileSync(HEARTBEAT, JSON.stringify({
            at: new Date().toISOString(), added: result.added,
            syncOk: result.syncOk, merged: result.merged, syncBad, pid: process.pid,
        }) + '\n', 'utf8');
    } catch { /* 心跳写不进去不影响采集本身 */ }
    return result;
}

/**
 * 每轮懒加载入口（供 src/dsh-our-memory.js 调用）。
 *
 * 为什么不再用常驻进程：工具会话结束会回收整棵进程树，detached node / cmd+bat /
 * explorer+vbs 三种启动方式全部失败（见经验 2026-11-12）。这里把刷新挂到
 * 桥接已有的每轮注入函数上，跟着桥接进程走，不需要任何额外常驻进程。
 *
 * 保证：60s TTL 限频；幂等分发（sync 脚本自己比较块内容，无变化不写盘）；
 * 任何异常都被吞掉返回，绝不让「读不到日记」变成「桥接不回消息」。
 */
let lastInProcess = 0;
export function refreshInProcess({ ttlMs = 60_000, force = false } = {}) {
    const now = Date.now();
    if (!force && now - lastInProcess < ttlMs) return { skipped: true };
    lastInProcess = now;
    try {
        return { skipped: false, ...apply() };
    } catch (e) {
        return { skipped: false, error: String(e?.message || e) };
    }
}

function isDirectRun() {
    const a = process.argv[1];
    return Boolean(a && path.resolve(a) === fileURLToPath(import.meta.url));
}

if (isDirectRun()) {
    const args = process.argv.slice(2);
    if (args.includes('--audit')) {
        const ov = scopeOverview(loadEntries());
        const pct = (n) => ov.total ? `${Math.round(n / ov.total * 100)}%` : '0%';
        console.log('=== 共享日记 · 作用域审计（对齐 mem0 的 user/agent/run 三分）===');
        console.log(`总条数       ${ov.total}`);
        console.log(`跟本体 agent ${ov.byActor.agent} (${pct(ov.byActor.agent)})  — 我方说过/做过，跨会话恒定带`);
        console.log(`跟人   user  ${ov.byActor.user} (${pct(ov.byActor.user)})  — 老大亲口说的，跨会话恒定带`);
        console.log(`未知   unk   ${ov.byActor.unknown} (${pct(ov.byActor.unknown)}) — 旧条目无 who 字段`);
        console.log(`按窗口 run   ${JSON.stringify(ov.byChannel)}`);
        console.log(`陈旧(>24h)   ${ov.stale} (${pct(ov.stale)})`);
        if (ov.oldestTs) console.log(`最早一条     ${new Date(ov.oldestTs).toISOString().slice(0, 16).replace('T', ' ')}`);
    } else if (args.includes('--check')) {
        const { existing, fresh, all, bySource } = collect({ check: true });
        console.log(`[check] 已有 ${existing} 条，将新增 ${fresh.length} 条`);
        console.log(`[check] 三来源采集分布 ${JSON.stringify(bySource)}`);
        console.log(`[check] 落盘后渲染段落 ${renderJournalSection(all).length} 字`);
        console.log(`[check] 新增来源分布 ${JSON.stringify(fresh.reduce((m, e) => (m[e.source] = (m[e.source] || 0) + 1, m), {}))}`);
        if (fresh.length) console.log('[check] 样例 ' + JSON.stringify(fresh[fresh.length - 1]));
        console.log('[check] 渲染预览:\n' + renderJournalSection(all));
    } else if (args.includes('--once')) {
        console.log(JSON.stringify(apply(), null, 2));
    } else if (args.includes('--watch')) {
        if (!acquireLock()) { console.log('[watch] 已有实例在运行，本次退出'); process.exit(9); }
        process.on('exit', releaseLock);
        logLine('[watch] 启动，每 60s 采集一次');
        let rounds = 0;
        const tick = () => {
            rounds++;
            try {
                const r = apply();
                if (r.added) logLine(`[watch] 新增 ${r.added} 条，同步=${r.syncOk}`);
                if (!r.syncOk) logLine(`[watch] 同步失败: ${r.syncOut}`);
                if (rounds % 10 === 1) logLine(`[watch] 心跳 ok（第 ${rounds} 轮）`);
            } catch (e) { logLine(`[watch] 本轮失败（不影响下一轮）: ${e.message}`); }
        };
        tick();
        setInterval(tick, 60_000);
    } else {
        console.log('用法: --check | --once | --watch | --audit');
    }
}
