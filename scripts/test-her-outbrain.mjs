// test-her-outbrain — 外勤脑骨架的判据（2026-12-23 夜）。
// 只测我们自己这层：宿主在线闭嘴、provider=none 不产出、假 provider 落 outbox 且不真发、
// 读不到人设就退 2、不认识的 provider 退 2。
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';

const root = mkdtempSync(join(tmpdir(), 'outbrain-test-'));
const world = join(root, 'worlds');
mkdirSync(join(world, 'room'), { recursive: true });
const lifeDir = join(root, 'app-life');
mkdirSync(join(lifeDir, 'review'), { recursive: true });
const outbox = join(root, 'outbox.jsonl');
const logFile = join(root, 'outbrain.log');

const env = { ...process.env, DSH_WORLD_DIR: world, DSH_LIFE_DIR: lifeDir, DSH_LIFE_OUTBOX: outbox, DSH_LIFE_LOG: logFile };

function run(extra = [], override = {}) {
    const r = spawnSync(process.execPath, ['scripts/her-outbrain.mjs', `--outbox=${outbox}`, `--log=${logFile}`, ...extra], { encoding: 'utf8', env: { ...env, ...override } });
    return { code: r.status ?? -1, out: String(r.stdout || '') + String(r.stderr || '') };
}

const outboxText = () => (existsSync(outbox) ? readFileSync(outbox, 'utf8') : '');

// 兼容口测试要记下假服务收到了什么
const seen = [];

// 同上，但异步：假 HTTP 服务跑在本进程里，spawnSync 会把事件循环卡死、服务永远接不到请求。
function runAsync(extra = [], override = {}) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, ['scripts/her-outbrain.mjs', `--outbox=${outbox}`, `--log=${logFile}`, ...extra], {
            env: { ...env, ...override },
        });
        let out = '';
        child.stdout.on('data', (c) => { out += c; });
        child.stderr.on('data', (c) => { out += c; });
        child.on('close', (code) => resolve({ code: code ?? -1, out: String(out) }));
    });
}
let pass = 0;
const fails = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass += 1; return; }
    fails.push(`${label}${extra ? ` —— ${extra}` : ''}`);
};

try {
    // 没写人设：必须退 2，不能"没人设也照样说话"
    let r = run(['--host=not-ready', '--provider=fake']);
    check('[1] 读不到人设退 2', r.code === 2, r.out.trim());

    writeFileSync(join(world, 'persona.md'), '人设：我是小吉，只说自己此刻在做什么。', 'utf8');
    writeFileSync(join(world, 'room', '我是谁.md'), '我叫小吉。', 'utf8');

    // 宿主在线：外勤脑闭嘴（不双嘴）
    rmSync(outbox, { force: true });
    r = run(['--host=ready', '--provider=fake']);
    check('[2] 宿主就绪时跳过', r.code === 0 && r.out.includes('跳过'), r.out.trim());
    check('[2] 跳过时不落 outbox', outboxText() === '', outboxText());

    // 宿主要么就绪要么未就绪；查不清时也闭嘴（宁可少说一句，也不双嘴）
    rmSync(outbox, { force: true });
    r = run(['--host=unknown', '--provider=fake']);
    check('[2b] 宿主状态查不清也跳过', r.code === 0 && r.out.includes('查不清'), r.out.trim());
    check('[2b] 跳过时不落 outbox', outboxText() === '', outboxText());

    // provider=none：不思考就不产出
    rmSync(outbox, { force: true });
    r = run(['--host=not-ready', '--provider=none']);
    check('[3] provider=none 静默', r.code === 0 && r.out.includes('静默'), r.out.trim());
    check('[3] 静默时不落 outbox', outboxText() === '', outboxText());

    // 假 provider：生成一句、落 outbox、默认不真发
    rmSync(outbox, { force: true }); // 从干净的发件箱起算，免得上一段的残留把行数判错
    r = run(['--host=not-ready', '--provider=fake']);
    const body = outboxText();
    check('[4] 落且只落一行 outbox', body.trim().split('\n').filter(Boolean).length === 1, `${r.out.trim()} || ${body}`);
    check('[4] 记的是 outbrain 键', body.includes('"kind":"outbrain"') && body.includes('outbrain:'), body);
    check('[4] 没加 --send 就不真发', r.out.includes('只落 outbox'), r.out.trim());

    // 嗓子专用：叫她起床那句允许在宿主就绪时也说（投递另有跨进程锁兜着）
    rmSync(outbox, { force: true });
    r = run(['--host=ready', '--allow-host=1', '--provider=fake']);
    check('[9] 带 --allow-host 时宿主在线也说', outboxText().includes('假 provider'), r.out.trim());
    rmSync(outbox, { force: true });
    r = run(['--host=ready', '--provider=fake']);
    check('[9] 不带这个开关时仍闭嘴', outboxText() === '', r.out.trim());

    // 不认识的 provider：退 2，别静默当成 none
    r = run(['--host=not-ready', '--provider=nope']);
    check('[5] 未知 provider 退 2', r.code === 2, r.out.trim());

    // 日志要留痕，方便事后查"她那天到底说没说话"
    check('[6] 留了日志', existsSync(logFile) && readFileSync(logFile, 'utf8').includes('outbrain'), logFile);

    // 通用 OpenAI 兼容口：用本地假服务验证「真的按协议发了、也真的取回了一句话」，
    // 不联网、不带任何真 key——别人接自己的免费额度只需要换三个环境变量。
    const stub = createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            seen.push({ url: req.url, auth: req.headers.authorization || '', body: raw });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ message: { content: '（兼容口）我在写东西' } }] }));
        });
    });
    await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const port = stub.address().port;
    try {
        // 没配 base/model：应当直接报错退 1，而不是悄悄退回沉默
        r = await runAsync(['--host=not-ready', '--provider=openai'], { HER_OUTBRAIN_BASE: '', HER_OUTBRAIN_MODEL: '' });
        check('[7] 兼容口没配就退 1', r.code === 1, r.out.trim());

        rmSync(outbox, { force: true }); // 从干净的发件箱起算，后面断言的是这次兼容口写的那行
        r = await runAsync(['--host=not-ready', '--provider=openai'], {
            HER_OUTBRAIN_BASE: `http://127.0.0.1:${port}/v1`,
            HER_OUTBRAIN_KEY: 'test-key',
            HER_OUTBRAIN_MODEL: 'test-model',
        });
        const call = seen[0] ?? {};
        check('[8] 打到了 /chat/completions', call.url === '/v1/chat/completions', call.url ?? '(没请求)');
        check('[8] 带了 bearer 头', call.auth === 'Bearer test-key', call.auth ? '(有)' : '(没有)');
        check('[8] 请求里带了人设和素材', String(call.body).includes('test-model') && String(call.body).includes('人设'), '');
        check('[8] 取回了那句话', outboxText().includes('兼容口'), r.out.trim() + ' || ' + outboxText());
    }
    finally {
        await new Promise((resolve) => stub.close(resolve));
    }
}
finally {
    rmSync(root, { recursive: true, force: true });
}

if (fails.length) {
    console.error(`[test] ${pass} 过 / ${fails.length} 挂`);
    for (const f of fails) console.error(`  ✗ ${f}`);
    process.exit(1);
}
console.log(`[test] ${pass} 过 / 0 挂`);

