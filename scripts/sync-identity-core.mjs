#!/usr/bin/env node
// 身份内核分发：把 identity/小吉-身份内核.md 的两个人称变体，幂等同步到各人格载体。
//
// 设计约束（来自本项目经验，别简化掉）：
//  1. 只替换 begin/end 标记块之间的内容，目标文件原有任何一行都不动；
//  2. 保留每个目标自己的换行符（roles/小鲸鱼.md 是 CRLF，其余是 LF）与 UTF-8 无 BOM；
//  3. 人称不能混：角色卡用 you 变体，家/微信/关系摘要用 self 变体；
//  4. 默认是 dry-run，必须显式 --apply 才写盘；--verify 用备份证明「除块外零改动」。
//
// 用法：
//   node scripts/sync-identity-core.mjs                 # 预演，只报告
//   node scripts/sync-identity-core.mjs --apply        # 写盘
//   node scripts/sync-identity-core.mjs --verify <备份目录>
//   node scripts/sync-identity-core.mjs --apply --json # 机器可读结果
//   node scripts/sync-identity-core.mjs --check       # 三处副本一致性体检（只读，漂移即 exit 1）
//   node scripts/sync-identity-core.mjs --apply --merge   # 目标被人手改过时三方合并（冲突不硬写）
//   node scripts/sync-identity-core.mjs --apply --force   # 明知有手改仍用源覆盖（先备份原文）
//   node scripts/sync-identity-core.mjs --adopt           # 把当前目标内容收成新基线，不写目标
//
// v2 写盘判定（2026-12-13）：以 state/identity-sync-base/ 里「上次写入的全文」为基线，
// 目标==基线→WRITTEN；目标!=基线且源没变→LOCAL_EDIT（拒绝写）；两边都变→BOTH_CHANGED（拒绝写）；
// 首次纳入→BASELINE。写前整份备份到 state/backups/identity-auto-<时间戳>/，写盘持 mkdir 锁。
//
// --check 查两件事：① 五个目标的标记块是否仍等于源文件分发结果（防手改串台、漏一处）；
// ② self/you 两版的事实锚点（引号断言 + 日期）是否逐条对齐（防只改了一版口径）。
// SYNC_ROOT / SYNC_HOME 可把源与目标重定向到沙箱，供回归测试用；SYNC_SKIP_JOURNAL=1 去掉动态日记段。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderJournalSection } from './shared-journal.mjs';

const ROOT = process.env.SYNC_ROOT
    ? path.resolve(process.env.SYNC_ROOT)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'identity', '小吉-身份内核.md');
// 2026-12-10：能力内核（第二单一源）。身份内核管「我是谁」，这份管「我能用什么/哪窗口哪只手」。
// 两份各自独立标记块、各自幂等替换，互不覆盖；缺能力源时整段跳过，行为退回改动前。
const CAP_SRC = path.join(ROOT, 'identity', '小吉-能力内核.md');
// 2026-12-10：事实内核（第三单一源）。身份管「我是谁」、能力管「我能用什么」，这份管
// 「我知道什么是真的」——关于老大/我们/机器的稳定事实，跨会话跨工作区恒定（应用级那一层）。
// 与能力块同样独立标记块、幂等替换；缺源时整段跳过，行为退回改动前。
const FACT_SRC = path.join(ROOT, 'identity', '小吉-事实内核.md');

const MARK = {
    self: ['<!-- identity-core:self:begin -->', '<!-- identity-core:self:end -->'],
    you: ['<!-- identity-core:you:begin -->', '<!-- identity-core:you:end -->'],
};
const CAP_MARK = {
    self: ['<!-- capability-core:self:begin -->', '<!-- capability-core:self:end -->'],
    you: ['<!-- capability-core:you:begin -->', '<!-- capability-core:you:end -->'],
};
const FACT_MARK = {
    self: ['<!-- fact-core:self:begin -->', '<!-- fact-core:self:end -->'],
    you: ['<!-- fact-core:you:begin -->', '<!-- fact-core:you:end -->'],
};

const HOME = process.env.SYNC_HOME || process.env.USERPROFILE || process.env.HOME || '/home/user';
// 2026-12-27：原第一项「家 · persona.md」已删。
// 家会话的人设 12-27 起归主体层：personaFile 指到 subject/identity.md（cordis.patch.yml:1362），
// 旧的 worlds/default/persona.md 改名为 persona.md.retired-20261227 后不再存在。
// 留着这一项等于让分发链每轮读一个已退休文件 —— 12-27 起 sync 每次 ENOENT 崩掉，
// 四份人设文件的 mtime 全停在 12-26 23:16，三处一天多没收到新日记。
const TARGETS = [
    {
        // 2026-12-27：文件在 16:00 被重写成人手的新结构（我是谁 / 我和老大 / 性格 …），
        // 旧锚点「## 二、我偏着老大」已不存在，能力块与事实块落到 NO_ANCHOR。
        // 只把落点换成新标题，块内容仍来自 identity/ 三份源。
        name: 'QQ · roles/小鲸鱼.md',
        file: path.join(ROOT, 'roles', '小鲸鱼.md'),
        variant: 'you', anchor: '## 我和老大', where: 'before',
    },
    {
        name: '微信 · AGENTS.md',
        file: path.join(HOME, 'Documents', 'deepseek-harness', 'wechat-workspace', 'AGENTS.md'),
        variant: 'self', anchor: '## 二、我偏心', where: 'before',
    },
    {
        // 块内整段由本脚本按当天日记重新渲染，没有人手写的东西：标 dynamic，
        // 判「块内变了」时按机器变化处理（可覆盖、写前仍整份备份），不按手改拒绝。
        name: '关系摘要 · room（活）',
        file: path.join(HOME, '.dsh', 'worlds', 'default', 'room', '我们的记忆.md'),
        variant: 'self', anchor: null, where: 'end', dynamic: true,
    },
    {
        name: '关系摘要 · 桥接副本',
        file: path.join(ROOT, 'state', 'agents', '我们的记忆.md'),
        variant: 'self', anchor: null, where: 'end', dynamic: true,
    },
];

const BACKUP_NAME = {
    'QQ · roles/小鲸鱼.md': '小鲸鱼.md',
    '微信 · AGENTS.md': 'wechat-AGENTS.md',
    '关系摘要 · room（活）': '我们的记忆-room.md',
    '关系摘要 · 桥接副本': '我们的记忆-bridge.md',
};

// ─────────────────────────────────────────────────────────────────────────────
// v2 防静默覆盖（2026-12-13）。借的社区做法：
//  · Terraform plan/apply：默认只预演，写盘必须显式 --apply（原有行为保留）
//  · Terraform "out-of-band change"：以「上次写入的基线」判定目标是干净还是被人手改
//  · Ansible blockinfile：backup=true 写前带时间戳备份；validate 写前校验
//  · chezmoi / stow --adopt：承认镜像侧的手改，把它收成新基线
//  · git merge-file：base/ours/theirs 三方合并，冲突不硬写（diff3 语义）
//  · proper-lockfile：mkdir 原子锁 + stale 阈值，防两个 agent 同时写同一个目标
// 判据：目标文件 == 基线 → 干净，可覆盖；目标 != 基线 且 期望 == 基线 → 本地被人改过；
//      两边都变 → 拒绝，除非明确 --merge / --force / --adopt。
// ─────────────────────────────────────────────────────────────────────────────
const STATE_DIR = path.join(ROOT, 'state');
const SYNC_STATE = path.join(STATE_DIR, 'identity-sync-state.json');
const BASE_DIR = path.join(STATE_DIR, 'identity-sync-base');
const CONFLICT_DIR = path.join(STATE_DIR, 'identity-sync-conflicts');
const LOCK_DIR = path.join(STATE_DIR, '.identity-sync.lock');
const LOCK_STALE_MS = 10 * 60 * 1000;

function sha256(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }
function slugOf(name) { return (BACKUP_NAME[name] || name).replace(/\.md$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '-'); }

function readJsonSafe(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeFileAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
}

function readBase(name) {
    const f = path.join(BASE_DIR, `${slugOf(name)}.md`);
    try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; }
}

function writeBase(name, text) {
    writeFileAtomic(path.join(BASE_DIR, `${slugOf(name)}.md`), text);
}

// 基线是不是「人工采纳」（--adopt）来的。采纳过、源又没吸收这次改动时，apply 不能再拿源压回去。
function readBaseMeta(name) {
    const st = readJsonSafe(SYNC_STATE, { targets: {} });
    return (st.targets || {})[name] || null;
}

function recordBase(name, text, extra = {}) {
    const st = readJsonSafe(SYNC_STATE, { version: 2, targets: {} });
    st.version = 2;
    st.targets = st.targets || {};
    st.targets[name] = {
        sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8'),
        writtenAt: new Date().toISOString(), ...extra,
    };
    writeFileAtomic(SYNC_STATE, JSON.stringify(st, null, 2) + '\n');
}

function acquireLock() {
    const tryMkdir = () => { try { fs.mkdirSync(LOCK_DIR); return true; } catch (e) { return e.code === 'EEXIST' ? false : (() => { throw e; })(); } };
    if (!tryMkdir()) {
        let ageMs = Infinity, owner = '';
        try { ageMs = Date.now() - fs.statSync(LOCK_DIR).mtimeMs; } catch { /* 刚被释放 */ }
        try { owner = fs.readFileSync(path.join(LOCK_DIR, 'owner.json'), 'utf8'); } catch { /* 无属主文件 */ }
        if (ageMs > LOCK_STALE_MS) {
            // stale 回收：先改名再删，避免两个进程同时抢到同一把 stale 锁
            const grave = `${LOCK_DIR}.stale-${process.pid}-${Date.now()}`;
            try { fs.renameSync(LOCK_DIR, grave); fs.rmSync(grave, { recursive: true, force: true }); } catch { /* 别人先收了 */ }
            if (!tryMkdir()) return { ok: false, reason: `LOCKED（回收 stale 失败，可能有并发写入）${owner}` };
        } else {
            return { ok: false, reason: `LOCKED（${Math.round(ageMs / 1000)}s 前上锁，属主 ${owner || '未知'}）` };
        }
    }
    try {
        fs.writeFileSync(path.join(LOCK_DIR, 'owner.json'), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), argv: process.argv.slice(2) }), 'utf8');
    } catch { /* 属主信息只是给人看的 */ }
    return { ok: true };
}

function releaseLock() {
    try { fs.rmSync(LOCK_DIR, { recursive: true, force: true }); } catch { /* 已释放 */ }
}

// 写前备份（Ansible backup=true 的做法）：整份目标进带时间戳的独立目录，撞不了名。
function backupBeforeWrite(name, rawText, stamp) {
    const dir = path.join(STATE_DIR, 'backups', `identity-auto-${stamp}`);
    const file = path.join(dir, BACKUP_NAME[name] || 'target.md');
    writeFileAtomic(file, rawText);
    return dir;
}

// 三方合并；没有 git 就如实报错，绝不偷偷退回覆盖。
function merge3(baseText, oursText, theirsText) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-merge-'));
    const p = (n) => path.join(dir, n);
    fs.writeFileSync(p('base.md'), baseText, 'utf8');
    fs.writeFileSync(p('ours.md'), oursText, 'utf8');
    fs.writeFileSync(p('theirs.md'), theirsText, 'utf8');
    try {
        const out = execFileSync('git', ['merge-file', '-p', '--marker-size=7', p('ours.md'), p('base.md'), p('theirs.md')], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
        return { ok: true, text: out };
    } catch (e) {
        if (e.status > 0 && typeof e.stdout === 'string') {
            return { ok: false, conflicts: e.status, text: e.stdout };
        }
        return { ok: false, error: e.message };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// 事实锚点：引号里的断言 + 日期。两版只换人称，这些必须逐条一致。
// 用锚点而不是整段比对，是因为 self/you 的措辞本来就不同（「我只有一个我」vs「小吉只有一个」）；
// 但引号里是角色原话、日期是硬事实，改了一版忘了另一版就会在这里露出来。
function extractAnchors(body) {
    const quotes = [...body.matchAll(/[「"]([^」"]{2,})[」"]/g)].map((m) => m[1]);
    const dates = [...body.matchAll(/\d{4}-\d{2}-\d{2}|\b\d{1,2}-\d{1,2}\b/g)].map((m) => m[0]);
    return { quotes: [...new Set(quotes)].sort(), dates: [...new Set(dates)].sort() };
}

function checkVariantParity(bodies) {
    const a = extractAnchors(bodies.self || '');
    const b = extractAnchors(bodies.you || '');
    const missing = (have, want) => want.filter((v) => !have.includes(v));
    const missInSelf = missing(a.quotes, b.quotes);
    const missInYou = missing(b.quotes, a.quotes);
    const dateInSelf = missing(a.dates, b.dates);
    const dateInYou = missing(b.dates, a.dates);
    if (missInSelf.length || missInYou.length || dateInSelf.length || dateInYou.length) {
        throw new Error(
            `self/you 事实锚点不一致：self缺引号=${JSON.stringify(missInSelf)} ` +
            `you缺引号=${JSON.stringify(missInYou)} self缺日期=${JSON.stringify(dateInSelf)} you缺日期=${JSON.stringify(dateInYou)}`
        );
    }
}

function readBodies() {
    const raw = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
    const out = {};
    const journal = process.env.SYNC_SKIP_JOURNAL === '1' ? '' : renderJournalSection();
    for (const [variant, [b, e]] of Object.entries(MARK)) {
        const re = new RegExp(`${esc(b)}\\n([\\s\\S]*?)\\n${esc(e)}`);
        const m = raw.match(re);
        if (!m) throw new Error(`源文件缺少 ${variant} 变体标记块`);
        // 身份内核是静态的，共享日记摘要是每次运行重新渲染的；两者拼成同一个块，
        // 三处人设文件因此永远读到同一段「我最近经历了什么」。
        out[variant] = m[1].trim() + (journal ? '\n\n' + journal : '');
    }
    // 两个变体的事实段落数必须一致，防止只改了一版造成口径分裂（共享日记段两版共用，不影响差值）。
    const count = (s) => s.split(/\n\s*\n/).filter(Boolean).length;
    if (count(out.self) !== count(out.you)) {
        throw new Error(`两个变体段落数不一致：self=${count(out.self)} you=${count(out.you)}`);
    }
    checkVariantParity(out);
    return out;
}

/**
 * 读能力内核两个变体。与 readBodies 不同：能力块是清单不是事实叙述，
 * 不拼共享日记、不做引号/日期锚点校验（清单里的工具名按窗口本就不同），
 * 只校验两版的段落数一致 + 关键工具名两版都出现（防手改漏一版）。
 * 源文件缺失 → 返回 null，调用方据此跳过能力块，保持改动前行为。
 */
function readCapBodies() {
    let raw;
    try {
        raw = fs.readFileSync(CAP_SRC, 'utf8').replace(/\r\n/g, '\n');
    } catch {
        return null;
    }
    const out = {};
    for (const [variant, [b, e]] of Object.entries(CAP_MARK)) {
        const re = new RegExp(`${esc(b)}\\n([\\s\\S]*?)\\n${esc(e)}`);
        const m = raw.match(re);
        if (!m) throw new Error(`能力内核源文件缺少 ${variant} 变体标记块`);
        out[variant] = m[1].trim();
    }
    const count = (s) => s.split(/\n\s*\n/).filter(Boolean).length;
    if (count(out.self) !== count(out.you)) {
        throw new Error(`能力内核两变体段落数不一致：self=${count(out.self)} you=${count(out.you)}`);
    }
    // 关键工具名两版都要有，少一个说明只改了一版
    const mustHave = ['generate_image', 'ask_glm', 'mcp__windows__App', 'wechat-workspace'];
    for (const tool of mustHave) {
        if (!out.self.includes(tool) || !out.you.includes(tool)) {
            throw new Error(`能力内核两变体工具名不一致：${tool} 未同时出现在 self/you`);
        }
    }
    return out;
}

/**
 * 读事实内核两个变体。与 readCapBodies 同样的轻量校验：事实清单不拼日记、不做引号/日期断言
 * （self/you 措辞本就不同），只校验两版段落数一致 + 关键事实锚点两版都出现（防手改漏一版）。
 * 源文件缺失 → null，调用方跳过事实块，保持改动前行为。
 */
function readFactBodies() {
    let raw;
    try {
        raw = fs.readFileSync(FACT_SRC, 'utf8').replace(/\r\n/g, '\n');
    } catch {
        return null;
    }
    const out = {};
    for (const [variant, [b, e]] of Object.entries(FACT_MARK)) {
        const re = new RegExp(`${esc(b)}\\n([\\s\\S]*?)\\n${esc(e)}`);
        const m = raw.match(re);
        if (!m) throw new Error(`事实内核源文件缺少 ${variant} 变体标记块`);
        out[variant] = m[1].trim();
    }
    const count = (s) => s.split(/\n\s*\n/).filter(Boolean).length;
    if (count(out.self) !== count(out.you)) {
        throw new Error(`事实内核两变体段落数不一致：self=${count(out.self)} you=${count(out.you)}`);
    }
    // 应用级硬事实锚点两版都要有（措辞可不同，这些专名/事实必须逐字一致）
    const mustHave = ['小吉', '小鲸鲸', 'DeepSeek', 'WorkBuddy', '/srv/\360Downloads\\WorkBuddy', '2026-10-24'];
    for (const anchor of mustHave) {
        if (!out.self.includes(anchor) || !out.you.includes(anchor)) {
            throw new Error(`事实内核两变体锚点不一致：${anchor} 未同时出现在 self/you`);
        }
    }
    return out;
}

function normalizeForCompare(s) {
    return s.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

function firstDiffLine(expected, actual) {
    const x = expected.split('\n');
    const y = actual.split('\n');
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
        if (x[i] !== y[i]) {
            const cut = (s) => JSON.stringify((s ?? '').slice(0, 100));
            return `第${i + 1}行 期望=${cut(x[i])} 实际=${cut(y[i])}`;
        }
    }
    return '仅行尾或编码差异';
}

function stripBlock(text, variant) {
    const [b, e] = MARK[variant];
    const re = new RegExp(`\\n?${esc(b)}[\\s\\S]*?${esc(e)}\\n?`, 'g');
    return text.replace(re, '\n');
}

/**
 * 按给定标记块把 body 幂等写进 txt，保留原文件其余任何一行。
 * marks/bodies 缺省时用身份内核（向后兼容既有 import 与测试）。
 */
function buildNext(txt, t, bodies, marks = MARK) {
    const [b, e] = marks[t.variant];
    const block = `${b}\n${bodies[t.variant]}\n${e}`;
    const re = new RegExp(`${esc(b)}[\\s\\S]*?${esc(e)}`);
    if (re.test(txt)) return { next: txt.replace(re, block), existed: true };

    if (t.where === 'before') {
        const idx = txt.indexOf(t.anchor);
        if (idx < 0) return { error: `缺少锚点：${t.anchor}` };
        return { next: txt.slice(0, idx) + block + '\n\n' + txt.slice(idx), existed: false };
    }
    return { next: txt.replace(/\n*$/, '\n') + '\n' + block + '\n', existed: false };
}

// 依次替换身份块、能力块、事实块；三块各自的锚点都在原文里，互不干扰。
// 任一失败即返回 error，整份文件不写。缺能力/事实源时对应块跳过（existed=null）。
function buildNextAll(txt, t, bodies, capBodies, factBodies) {
    const r1 = buildNext(txt, t, bodies, MARK);
    if (r1.error) return r1;
    let out = r1.next;
    let capExisted = null, capAdded = 0;
    if (capBodies) {
        const r2 = buildNext(out, t, capBodies, CAP_MARK);
        if (r2.error) return r2;
        out = r2.next;
        capExisted = r2.existed;
        capAdded = r2.existed ? 0 : capBodies[t.variant].length + CAP_MARK[t.variant][0].length + CAP_MARK[t.variant][1].length + 4;
    }
    let factExisted = null, factAdded = 0;
    if (factBodies) {
        const r3 = buildNext(out, t, factBodies, FACT_MARK);
        if (r3.error) return r3;
        out = r3.next;
        factExisted = r3.existed;
        factAdded = r3.existed ? 0 : factBodies[t.variant].length + FACT_MARK[t.variant][0].length + FACT_MARK[t.variant][1].length + 4;
    }
    return {
        next: out, existed: r1.existed,
        capExisted, capAdded, factExisted, factAdded,
    };
}

// 兼容别名：老测试只传 4 参（无事实源），行为与改动前一致。
function buildNextBoth(txt, t, bodies, capBodies) {
    return buildNextAll(txt, t, bodies, capBodies, null);
}

function main() {
    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const check = args.includes('--check');
    const json = args.includes('--json');
    const force = args.includes('--force');
    const doMerge = args.includes('--merge');
    const adopt = args.includes('--adopt');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const vi = args.indexOf('--verify');
    const verifyDir = vi >= 0 ? args[vi + 1] : null;

    // 写路径上锁：两个 agent 同时 --apply 时，后来者拿到 LOCKED 而不是交叉覆盖。
    if ((apply || adopt) && !check && !verifyDir) {
        const lock = acquireLock();
        if (!lock.ok) {
            const msg = [{ name: '（全局）', status: 'LOCKED', detail: lock.reason }];
            if (json) console.log(JSON.stringify(msg, null, 2));
            else console.log(`=== 身份内核 · 分发结果 ===\nLOCKED       ${lock.reason}`);
            process.exitCode = 1;
            return;
        }
        process.on('exit', releaseLock);
    }
    const bodies = readBodies();
    const capBodies = readCapBodies(); // 缺能力源 → null，能力块分发自动跳过，退回改动前行为
    const factBodies = readFactBodies(); // 缺事实源 → null，事实块分发自动跳过，退回改动前行为
    const results = [];

    for (const t of TARGETS) {
        // 目标文件不在就跳过这一项，不让整条分发链死在一个文件上。
        // 2026-12-27 的事故就是这一步没有兜底：persona.md 退休后每次 sync 都在 :427 抛 ENOENT，
        // 采集照跑、分发全灭，四处人设一天多没更新，而 --check 也崩得看不出是哪一项。
        let rawBuf;
        try {
            rawBuf = fs.readFileSync(t.file);
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
            results.push({ name: t.name, status: 'SKIPPED_MISSING', variant: t.variant, detail: String(t.file) });
            continue;
        }
        const raw = rawBuf.toString('utf8');
        const eol = raw.includes('\r\n') ? '\r\n' : '\n';
        const hadBom = rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf;
        const txt = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

        if (check) {
            // 只读体检：expected 完全等于当前文本才算一致；任何手改/漏同步都是 DRIFT。
            // 身份/能力/事实三块分别判，合成一个状态；任一块漂移都算整体 DRIFT。
            const r = buildNextAll(txt, t, bodies, capBodies, factBodies);
            let status;
            if (r.error) status = 'NO_ANCHOR';
            else if (!r.existed || (capBodies && !r.capExisted) || (factBodies && !r.factExisted)) status = 'MISSING_BLOCK';
            else status = r.next === txt ? 'SYNCED' : 'DRIFT';
            results.push({
                name: t.name, status, variant: t.variant,
                detail: r.error || (status === 'DRIFT' ? firstDiffLine(r.next, txt) : ''),
            });
            continue;
        }

        if (verifyDir) {
            const bak = path.join(verifyDir, BACKUP_NAME[t.name]);
            if (!fs.existsSync(bak)) {
                results.push({ name: t.name, status: 'NO_BACKUP' });
                continue;
            }
            const before = fs.readFileSync(bak, 'utf8').replace(/^\uFEFF/, '');
            // 两份都剥掉身份块+能力块+事实块再比：证明除这三块外原文零改动。
            const stripAll = (s) => {
                let out = stripBlock(s, t.variant);
                if (capBodies) {
                    const [cb, ce] = CAP_MARK[t.variant];
                    out = out.replace(new RegExp(`\\n?${esc(cb)}[\\s\\S]*?${esc(ce)}\\n?`, 'g'), '\n');
                }
                if (factBodies) {
                    const [fb, fe] = FACT_MARK[t.variant];
                    out = out.replace(new RegExp(`\\n?${esc(fb)}[\\s\\S]*?${esc(fe)}\\n?`, 'g'), '\n');
                }
                return out;
            };
            const stripped = stripAll(txt);
            const ok = normalizeForCompare(stripped) === normalizeForCompare(stripAll(before));
            const hasBlock = new RegExp(esc(MARK[t.variant][0])).test(txt);
            const hasCap = !capBodies || new RegExp(esc(CAP_MARK[t.variant][0])).test(txt);
            const hasFact = !factBodies || new RegExp(esc(FACT_MARK[t.variant][0])).test(txt);
            results.push({
                name: t.name,
                status: ok && hasBlock && hasCap && hasFact ? 'PASS' : 'FAIL',
                unchangedExceptBlock: ok,
                blockPresent: hasBlock,
                capBlockPresent: hasCap,
                factBlockPresent: hasFact,
                eol, bomPreserved: hadBom === (rawBuf[0] === 0xef),
            });
            continue;
        }

        const r = buildNextAll(txt, t, bodies, capBodies, factBodies);
        if (r.error) {
            results.push({ name: t.name, status: 'NO_ANCHOR', detail: r.error });
            continue;
        }
        const theirs0 = r.next;                  // 期望内容（\n 归一）
        const ours = txt;                        // 目标当前内容（\n 归一）
        const base = readBase(t.name);            // 上次写入的基线（没有则 null）
        const same = (a, b) => normalizeForCompare(a) === normalizeForCompare(b);

        // --adopt：承认镜像侧的手改，把当前内容收成新基线（不写目标、不动源）
        if (adopt) {
            writeBase(t.name, ours);
            recordBase(t.name, ours, { adopted: true });
            results.push({ name: t.name, status: 'ADOPTED', variant: t.variant, detail: '已把当前内容记为基线' });
            continue;
        }

        // 只比「托管块」：块外是目标自己的地盘，手改块外不算冲突（Ansible blockinfile 语义）。
        const blockSig = (text) => {
            const grab = (marks) => {
                const re = new RegExp(esc(marks[t.variant][0]) + '[^]*?' + esc(marks[t.variant][1]));
                const m = String(text ?? '').match(re);
                return m ? m[0] : '';
            };
            return [grab(MARK), capBodies ? grab(CAP_MARK) : '', factBodies ? grab(FACT_MARK) : ''].join('@@BLOCK@@');
        };

        // 审查 6755ffd 建议：UP_TO_DATE / BASELINE 这两个判据与 dynamic 无关，
        // 原先在 dynamic 分支里又抄了一遍，两处口径将来容易漂。现在只判一次：
        //   相同 → UP_TO_DATE；无基线 → BASELINE；dynamic → CLEAN（可覆盖）；其余再按块签名细分。
        let verdict;
        if (same(ours, theirs0)) verdict = 'UP_TO_DATE';
        else if (base === null) verdict = 'BASELINE';           // 第一次纳入管理，没有历史可比
        else if (t.dynamic) {
            // 托管块内容由程序按当天日记重渲染，块内变化不是「人手改」：可覆盖，写前照旧整份备份。
            verdict = 'CLEAN';
        } else {
            const go = blockSig(ours), gt = blockSig(theirs0), gb = blockSig(base);
            const meta = readBaseMeta(t.name);
            if (same(go, gt)) verdict = 'OUTSIDE_EDIT';         // 块内一致，差异只在块外
            else if (meta && meta.adopted && !same(gt, gb)) verdict = 'ADOPT_PENDING'; // 采纳过的改动还没搬进源
            else if (same(go, gb)) verdict = 'CLEAN';           // 块内没被动过，可安全覆盖
            else if (same(gt, gb)) verdict = 'LOCAL_EDIT';      // 块内被手改、源没变
            else verdict = 'BOTH_CHANGED';                      // 块内两边都改了
        }

        if (verdict === 'UP_TO_DATE' || verdict === 'OUTSIDE_EDIT') {
            if (base === null) { writeBase(t.name, ours); recordBase(t.name, ours); }
            results.push({ name: t.name, status: verdict, variant: t.variant, detail: verdict === 'OUTSIDE_EDIT' ? '块内已同步，差异只在块外（未动）' : '' });
            continue;
        }

        // 脏目标（块内被人动过 / 采纳未回流）：预演阶段只报告，不写
        const dirty = verdict === 'LOCAL_EDIT' || verdict === 'BOTH_CHANGED' || verdict === 'ADOPT_PENDING';
        if (dirty && !apply) {
            results.push({
                name: t.name, status: verdict, variant: t.variant,
                detail: `目标与基线不一致（${firstDiffLine(base ?? '', ours)}）——改源，或 --merge / --force / --adopt`,
            });
            continue;
        }

        let effective = theirs0;
        let merged = false;
        let forced = false;

        if (dirty && apply) {
            if (doMerge) {
                const m = merge3(base ?? '', ours, theirs0);
                if (!m.ok) {
                    const cf = path.join(CONFLICT_DIR, `${slugOf(t.name)}.${stamp}.md`);
                    writeFileAtomic(cf, m.text || m.error || '');
                    results.push({
                        name: t.name, status: 'CONFLICT', variant: t.variant,
                        detail: `${m.conflicts ?? '?'} 处冲突，未写目标；合并稿在 ${cf}`,
                    });
                    continue;
                }
                effective = m.text;
                merged = true;
            } else if (!force) {
                results.push({
                    name: t.name, status: verdict, variant: t.variant,
                    detail: verdict === 'ADOPT_PENDING'
                    ? '这次 --adopt 的改动还没搬进 identity/ 源——先改源再 apply，或 --force 丢弃采纳'
                    : `拒绝覆盖本地改动（${firstDiffLine(base ?? '', ours)}）——改源，或 --merge / --force / --adopt`,
                });
                continue;
            } else {
                forced = true;
            }
        }

        if (apply) {
            const out = eol === '\r\n' ? effective.replace(/\n/g, '\r\n') : effective;
            const payload = hadBom ? `\uFEFF${out}` : out;   // 原文件有 BOM 就还它 BOM
            const bakDir = backupBeforeWrite(t.name, raw, stamp);
            // 原子写，避免写一半被 DSH 读到
            const tmp = t.file + '.identity-tmp';
            fs.writeFileSync(tmp, Buffer.from(payload, 'utf8'));
            fs.renameSync(tmp, t.file);
            writeBase(t.name, effective);
            recordBase(t.name, effective, { backup: bakDir, forced, merged, verdict });
        }
        const capAdded = r.capAdded || 0;
        const factAdded = r.factAdded || 0;
        const idAdded = !r.existed ? bodies[t.variant].length + MARK[t.variant][0].length + MARK[t.variant][1].length + 4 : 0;
        const statusMap = { CLEAN: 'WRITTEN', BASELINE: 'WRITTEN', MERGED: 'MERGED' };
        const status = forced ? 'FORCED' : merged ? 'MERGED' : (apply ? (statusMap[verdict] || 'WRITTEN') : 'WOULD_WRITE');
        results.push({
            name: t.name,
            status,
            variant: t.variant, eol: eol === '\r\n' ? 'CRLF' : 'LF',
            blockExisted: r.existed,
            capBlockExisted: r.capExisted,
            factBlockExisted: r.factExisted,
            charsAdded: idAdded + capAdded + factAdded,
            detail: forced ? `已覆盖本地改动，原文备份在 state/backups/identity-auto-${stamp}` : (verdict === 'BASELINE' ? '首次纳管：已建基线' : ''),
        });
    }

    const bad = results.filter((r) => ['FAIL', 'NO_ANCHOR', 'NO_BACKUP', 'DRIFT', 'MISSING_BLOCK', 'LOCAL_EDIT', 'BOTH_CHANGED', 'ADOPT_PENDING', 'CONFLICT', 'LOCKED'].includes(r.status));
    if (bad.length) process.exitCode = 1; // json 模式也要带失败退出码，别让CI静默吞掉

    if (json) {
        console.log(JSON.stringify(results, null, 2));
    } else {
        const label = check ? '三处副本一致性体检（只读）'
            : (verifyDir ? '格式与原文零改动校验'
                : (apply ? '分发结果' : (adopt ? '采纳基线（不写目标）' : '预演（未写盘，加 --apply 才写）')));
        console.log(`=== 身份内核 · ${label} ===`);
        for (const r of results) {
            const extra = r.unchangedExceptBlock !== undefined
                ? ` 零改动=${r.unchangedExceptBlock} 块在位=${r.blockPresent}`
                : ` 变体=${r.variant || '-'} 行尾=${r.eol || '-'}${r.charsAdded ? ` +${r.charsAdded}字` : ''}${r.detail ? ' ' + r.detail : ''}`;
            console.log(`${r.status.padEnd(12)} ${r.name}${extra}`);
        }
        console.log(`--- ${results.length} 个目标，异常 ${bad.length} 个 ---`);
    }
}

export { TARGETS, MARK, CAP_MARK, FACT_MARK, readBodies, readCapBodies, readFactBodies, buildNext, buildNextBoth, buildNextAll, extractAnchors, checkVariantParity, normalizeForCompare };

// 被测试 import 时不跑 main；直接执行时才跑。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    main();
}
