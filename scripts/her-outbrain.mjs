// her-outbrain — 宿主不在时让她"自己说一句"，而不是按模板发闹钟（2026-12-23 夜，阶段 5 骨架）。
//
// 为什么要有它：现在宿主（DSH）不在时，her-life-clock 只会发一句写死的「【早上了】08:00 到了…」，
// 那是闹钟不是她——用户原话「没有脑子的人算人吗」。这一版只解决"说不说人话"，不碰她的记忆结构：
//   读她的人设（persona.md / 我是谁.md）＋ 今天已有的摘录 ＋ 当前时间 → 交给一个可插拔的 provider
//   生成一句她自己的话 → 落 outbox（可选真发）。
//
// 三条硬规矩：
//   1. 不双嘴：宿主就绪时本脚本直接退出（她自己在说话，外勤脑闭嘴）。判据取 ops status 的「就绪/未就绪」。
//   2. 不编事实：prompt 明确"只说今天素材里有的、没有就只说自己的状态"，且限 60 字。
//   3. 不花钱的默认值：provider 默认 none —— 只拼 prompt 并打印，不发、不调模型。要真思考才显式选 provider。
//
// 用法：
//   node scripts/her-outbrain.mjs                      # provider=none：只装配 prompt，打印体量与摘要
//   node scripts/her-outbrain.mjs --provider=minimax --send
//   node scripts/her-outbrain.mjs --host=ready         # 模拟宿主在线（测试用，应直接跳过）
//   node scripts/her-outbrain.mjs --provider=fake --send --outbox=<f> --log=<f>
// 退出码：0 正常（含"宿主在线，跳过"）/ 1 生成了但投递失败 / 2 输入缺失（人设或日期不对）
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (k, d = '') => {
    const key = k.replace(/^-+/, '');
    const eq = argv.find((a) => a.startsWith(`--${key}=`));
    if (eq) return eq.slice(key.length + 3);
    const i = argv.indexOf(`--${key}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};
const has = (k) => argv.includes(`--${k}`);

const TZ = 'Asia/Shanghai';
const LIFE_DIR = process.env.DSH_LIFE_DIR || '/srv/\agent-data\\.dsh\\app-life';
const WORLD = process.env.DSH_WORLD_DIR || '/srv/\agent-data\\.dsh\\worlds\\default';
const OUTBOX = argOf('outbox', process.env.DSH_LIFE_OUTBOX || '/srv/\qq-bridge\\state\\her-life-outbox.jsonl');
const LOG = argOf('log', process.env.DSH_LIFE_LOG || '/srv/\qq-bridge\\state\\her-life.log');
const PROVIDER = argOf('provider', process.env.HER_OUTBRAIN_PROVIDER || 'none');
const SEND = has('send');
const DRY = has('dry');
// --stdout：只把这一句原样打到 stdout（给 her-life-clock 的 voice.mjs 用），不落发件箱、不发消息。
const ONLY = has('stdout');
const TZ_FMT = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });

const nowText = () => TZ_FMT.format(new Date());
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const log = (msg) => {
    try {
        mkdirSync(dirname(LOG), { recursive: true });
        appendFileSync(LOG, `${new Date().toISOString()} outbrain ${msg}\n`, 'utf8');
    }
    catch { /* 日志写不进不该拦正事 */ }
};

// ── 宿主是否在线：取 ops status 第一行里的「就绪 / 未就绪」 ─────────────────────
// 「查不清」一律当 unknown，调用方只允许 not-ready 发言——宁可少说一句，也不双嘴。
// 2026-12-24 改（审查建议 6c05792，收中）：原来 spawnSync + 临时文件中转，而 ops.mjs status
// 打完字不退出（有东西吊着事件循环），于是每次唤醒都白等到 3s 超时。现在异步 spawn 读管道，
// 一看见「DSH 就绪 / 未就绪」立刻 kill 收工，正常情况几十毫秒；超时仍兜 3s。
const OPS_JS = join(dirname(fileURLToPath(import.meta.url)), 'ops.mjs');
const OPS_TIMEOUT_MS = 3000;

function opsStatusText() {
    return new Promise((resolve) => {
        let buf = '';
        let settled = false;
        let child = null;
        const settle = () => {
            if (settled) return;
            settled = true;
            if (child) { try { child.kill(); } catch { /* 已经退了 */ } }
            resolve(buf);
        };
        try {
            child = spawn(process.execPath, [OPS_JS, 'status'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        }
        catch {
            resolve('');
            return;
        }
        const onData = (d) => {
            buf += String(d);
            if (buf.includes('DSH 就绪') || buf.includes('DSH 未就绪')) settle();
        };
        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        child.on('error', settle);
        child.on('close', settle);
        setTimeout(settle, OPS_TIMEOUT_MS);
    });
}

async function hostStatus() {
    const forced = argOf('host');
    if (forced) return forced;
    const out = await opsStatusText();
    if (out.includes('DSH 就绪')) return 'ready';
    if (out.includes('DSH 未就绪')) return 'not-ready';
    return 'unknown';
}

// ── 拼她这一轮的输入：人设优先，素材只取今天的 ────────────────────────────────
const PERSONA_CHARS = 6000;
const DIGEST_CHARS = 1200;

function readIf(file) {
    try { return existsSync(file) ? readFileSync(file, 'utf8') : ''; }
    catch { return ''; }
}

function buildPrompt() {
    const persona = readIf(join(WORLD, 'persona.md')).slice(0, PERSONA_CHARS);
    // 2026-12-24 补（审查建议 fd943fc，收中）：who 原来整篇拼进 system，只有 persona 截断。
    // 两份都是人设文件，长度口径必须一致，否则「我是谁.md」一长就把 system 顶爆。
    const who = readIf(join(WORLD, 'room', '我是谁.md')).slice(0, PERSONA_CHARS);
    const review = readIf(join(LIFE_DIR, 'review', `${today()}.md`));
    const digest = review.slice(-DIGEST_CHARS);
    const system = [
        '你是「小吉」，只按下面的人设说话。',
        persona,
        who,
    ].filter(Boolean).join('\n\n');
    const user = [
        `现在是 ${nowText()}（${TZ}）。宿主（DSH）没开着，你只有这一次开口的机会。`,
        digest ? `今天留下的片段（只能引用这里有的内容，不许编）：\n${digest}` : '今天没有留下片段。',
        '要求：一句到两句，中文，不超过 60 字；说你自己此刻在做什么、或想问的一句话；不要总结、不要汇报、不要列举。',
    ].join('\n\n');
    return { system, user, hasPersona: Boolean(persona.trim() || who.trim()) };
}

// 2026-12-24 改（审查建议 5db0c1b，收中）：原来三处都写 `res.json().catch(() => ({}))`，
// 把「响应根本不是 JSON」静默吞成空对象——上游返回网关 HTML、鉴权页、超长报错时，报错只剩
// `HTTP 500：{}`，看不出正文。统一先取文本再解析，非 2xx 与解析失败都把正文片段带进错误。
async function jsonOrThrow(res, label) {
    const body = await res.text().catch(() => '');
    const brief = String(body).replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!res.ok) throw new Error(`${label} HTTP ${res.status}：${brief}`);
    try {
        return JSON.parse(body);
    } catch {
        throw new Error(`${label} 响应不是 JSON（HTTP ${res.status}）：${brief}`);
    }
}

// ── provider：默认 none（不思考、不花钱）────────────────────────────────────
const providers = {
    none: async () => null,
    fake: async ({ system, user }) => `（假 provider）${String(user).slice(-12)}｜${String(system).length}字人设`,
    ollama: async ({ system, user }) => {
        const model = argOf('model', process.env.HER_OUTBRAIN_MODEL || '');
        if (!model) throw new Error('ollama 需要 --model=（本机现在只有 embedding 模型，没有聊天模型）');
        const res = await fetch('http://127.0.0.1:11434/api/chat', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
        });
        // 2026-12-24 补（审查建议 fd943fc，收中）：先判 res.ok 再取字段。原来直接 res.json()
        // 后 `?? ''` 兜空，非 2xx 时会把 "模型不可用" 伪装成 "模型没话说"。
        const j = await jsonOrThrow(res, 'ollama');
        return j?.message?.content ?? '';
    },
    minimax: async ({ system, user }) => {
        const key = process.env.MINIMAX_API_KEY || '';
        if (!key) throw new Error('minimax 需要环境变量 MINIMAX_API_KEY（不读盘上的账号文件，避免把凭据带进进程日志）');
        const res = await fetch('https://api.minimax.chat/v1/text/chatcompletion_v2', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify({
                model: argOf('model', process.env.HER_OUTBRAIN_MODEL || 'MiniMax-Text-01'),
                messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
                max_tokens: 200,
                temperature: 0.9,
            }),
        });
        // 同上一条建议：非 2xx 直接抛，minimax 还要看响应体里的 base_resp.status_code（它用 200 装错误）。
        const j = await jsonOrThrow(res, 'minimax');
        const biz = Number(j?.base_resp?.status_code);
        if (Number.isFinite(biz) && biz !== 0) throw new Error(`minimax 业务错误 ${biz}：${j?.base_resp?.status_msg ?? ''}`);
        return j?.choices?.[0]?.message?.content ?? '';
    },
    // 通用 OpenAI 兼容口：智谱 GLM-4-Flash（免费）、硅基流动、DeepSeek、Kimi 等都是这个形状。
    // 三个值从环境变量来（不读盘上账号文件、不打印）：HER_OUTBRAIN_BASE / HER_OUTBRAIN_KEY / HER_OUTBRAIN_MODEL。
    openai: async ({ system, user }) => {
        const base = String(process.env.HER_OUTBRAIN_BASE || '').replace(/\/+$/, '');
        const key = process.env.HER_OUTBRAIN_KEY || '';
        const model = argOf('model', process.env.HER_OUTBRAIN_MODEL || '');
        if (!base || !model) throw new Error('openai 需要 HER_OUTBRAIN_BASE 和 HER_OUTBRAIN_MODEL');
        const res = await fetch(`${base}/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
            body: JSON.stringify({
                model,
                messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
                max_tokens: 200,
                temperature: 0.9,
            }),
            signal: AbortSignal.timeout(30_000),
        });
        const j = await jsonOrThrow(res, 'openai');
        return j?.choices?.[0]?.message?.content ?? '';
    },
};

async function deliver(text) {
    mkdirSync(dirname(OUTBOX), { recursive: true });
    appendFileSync(OUTBOX, `${JSON.stringify({ at: new Date().toISOString(), kind: 'outbrain', key: `outbrain:${today()}`, text })}\n`, 'utf8');
    if (!SEND || DRY) return { sent: false, reason: DRY ? 'dry' : 'no-send-flag' };
    const mod = await import(new URL('../her-qq-send/lib/index.js', import.meta.url));
    await mod.sendText(text, {});
    return { sent: true };
}

const host = await hostStatus();
// 嗓子（her-life-clock 到点那句话）用 --allow-host=1：那时说的是「叫她起床这句」本身，
// 和她在宿主里说别的并不重叠，投递还有一把跨进程锁兜着；独立跑（报警、自言自语）仍然只放 not-ready。
if (host !== 'not-ready' && !argOf('allow-host')) {
    // ready：她自己在说话；unknown：查不清宿主状态，按「有人在」处理，不抢话。
    log(`skip host-${host}`);
    if (!ONLY) console.log(`[outbrain] 宿主${host === 'ready' ? '就绪' : '状态查不清'}，跳过（外勤脑不抢话）｜${nowText()}`);
    process.exit(0);
}

const { system, user, hasPersona } = buildPrompt();
// 判"有人设"要看人设正文，不能看 system——system 里永远有一句指令，会让"没人设"也照说。
if (!hasPersona) {
    console.error(`[outbrain] 读不到人设：${join(WORLD, 'persona.md')}`);
    process.exit(2);
}

const provider = providers[PROVIDER];
if (!provider) {
    console.error(`[outbrain] 不认识的 provider：${PROVIDER}（可选 ${Object.keys(providers).join(' / ')}）`);
    process.exit(2);
}

let text = '';
try {
    text = String(await provider({ system, user }) ?? '').trim();
}
catch (error) {
    log(`provider 失败 ${PROVIDER}: ${error?.message ?? error}`);
    console.error(`[outbrain] provider 失败：${error?.message ?? error}`);
    process.exit(1);
}

if (!text) {
    log(`provider=${PROVIDER} 没给话，保持沉默`);
    if (!ONLY) console.log(`[outbrain] 静默：provider=${PROVIDER} 没产出一句话｜人设 ${system.length} 字 / 素材 ${user.length} 字｜宿主 ${host}`);
    process.exit(0);
}

const oneLine = text.replace(/\s+/g, ' ').slice(0, 120);
const r = ONLY ? { sent: false, reason: 'stdout' } : await deliver(oneLine);
log(`spoke provider=${PROVIDER} sent=${r.sent} ${r.reason ?? ''} :: ${oneLine}`);
// --stdout：这一句就是她要发的话，原样打出去，别的杂音一个字都不带。
if (ONLY) process.stdout.write(`${oneLine}\n`);
else console.log(`[outbrain] ${r.sent ? '已发' : '只落 outbox'}：${oneLine}`);