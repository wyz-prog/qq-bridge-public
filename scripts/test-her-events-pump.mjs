// test-her-events-pump — 事件泵的判据回归（2026-12-23，阶段 2）。
// 只跑影子目录 + 假投递模块，不碰真 QQ、不碰真台账。
// 跑法：node scripts/test-her-events-pump.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'events-test-'));
const fakeModule = join(root, 'fake-deliver.mjs');
const sentFile = join(root, 'sent.log');
writeFileSync(fakeModule, [
    'import { appendFileSync } from "node:fs";',
    `export async function sendText(text) {`,
    `    if (String(text).includes('BOOM')) throw new Error('假装通道炸了');`,
    `    appendFileSync(${JSON.stringify(sentFile)}, text + "\\n", 'utf8');`,
    '}',
].join('\n'), 'utf8');

const events = join(root, 'events.jsonl');
const done = join(root, 'done.json');
const lock = join(root, 'pump.lock');
const internalLog = join(root, 'internal.jsonl');

function pump(args) {
    try {
        const out = execFileSync(process.execPath, ['scripts/her-events-pump.mjs', `--events=${events}`, `--done=${done}`, `--lock=${lock}`, `--internal=${internalLog}`, `--deliver=${fakeModule}`, ...args], { encoding: 'utf8' });
        return { code: 0, out };
    }
    catch (error) {
        return { code: error.status ?? -1, out: String(error.stdout ?? '') + String(error.stderr ?? '') };
    }
}

function push(row) {
    writeFileSync(events, `${JSON.stringify(row)}\n`, { flag: 'a' });
}

let pass = 0;
const fails = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass += 1; return; }
    fails.push(`${label}${extra ? ` —— ${extra}` : ''}`);
};
const sentLines = () => (existsSync(sentFile) && readFileSync(sentFile, 'utf8').trim() ? readFileSync(sentFile, 'utf8').trim().split('\n') : []);

try {
    // [1] 首次：两条不同事件，各递一次
    push({ id: 'a', at: '2026-12-23T10:00:00Z', text: '桥接崩了一次' });
    push({ id: 'b', at: '2026-12-23T10:01:00Z', text: '闹表掉线了' });
    let r = pump([]);
    check('[1] 首轮 exit 0', r.code === 0, r.out);
    check('[1] 两条都递出', sentLines().length === 2, `实际 ${sentLines().length}`);

    // [2] 重放同一批：处理完的行已被摘掉，进程是真幂等的
    check('[2] 已处理的行从 events.jsonl 摘掉', readFileSync(events, 'utf8').trim() === '', readFileSync(events, 'utf8'));

    // [3] 消费方仍然把旧行塞回来（模拟上游重放）：同 id 不再发
    push({ id: 'a', at: '2026-12-23T10:00:00Z', text: '桥接崩了一次' });
    r = pump([]);
    check('[3] 幂等：重放不重发', sentLines().length === 2, `实际 ${sentLines().length}`);

    // [4] 已出结论的键超 7 天也不重发（台账不按时间删已 sent 的键）
    const led = JSON.parse(readFileSync(done, 'utf8'));
    led.a.sentAt = Date.now() - 8 * 24 * 3600 * 1000;
    writeFileSync(done, JSON.stringify(led));
    if (!readFileSync(events, 'utf8').includes('"a"')) push({ id: 'a', at: '2026-12-23T10:00:00Z', text: '桥接崩了一次' });
    r = pump([]);
    check('[4] 8 天后同键仍不重发', sentLines().length === 2, `实际 ${sentLines().length}`);

    // [5] 新事件 + 每小时上限 cap=2（本小时已发 1 条：第 [4] 步把 a 的 sentAt 推到 8 天前，只剩 b 在窗内）
    push({ id: 'c', at: '2026-12-23T10:02:00Z', text: '第三条' });
    push({ id: 'd', at: '2026-12-23T10:03:00Z', text: '第四条' });
    r = pump(['--cap=2']);
    check('[5] 限速：只多发出 1 条', sentLines().length === 3, `实际 ${sentLines().length}`);
    check('[5] 排队剩 1 条', /排队 1 条/.test(r.out), r.out.trim());

    // [6] 投递失败：exit 1，记账 attempts=1 且不标 sent（下次还试）
    push({ id: 'boom', at: '2026-12-23T10:04:00Z', text: 'BOOM 测试' });
    r = pump(['--cap=99']);
    check('[6] 失败 exit 1', r.code === 1, r.out.trim());
    const led2 = JSON.parse(readFileSync(done, 'utf8'));
    check('[6] 记账 attempts=1 且未标 sent', led2.boom?.attempts === 1 && !led2.boom?.sentAt, JSON.stringify(led2.boom));

    // [7] 退避期内不猛重试
    r = pump(['--cap=99']);
    check('[7] 退避期内不再打通道', sentLines().length === 4, `实际 ${sentLines().length}`);

    // [8] 台账读坏：exit 2、不重发、留备份（审查 2208727f 的判据）
    push({ id: 'f', at: '2026-12-23T10:06:00Z', text: '台账坏了也不许批量重发' });
    writeFileSync(done, '{"a": {broken');
    r = pump(['--cap=99']);
    check('[8] 坏台账 exit 2', r.code === 2, r.out.trim());
    check('[8] 坏台账时不发任何消息', sentLines().length === 4, `实际 ${sentLines().length}`);
    check('[8] 坏台账已备份', readdirSync(root).some((f) => f.startsWith('done.json.bad-')), readdirSync(root).join(','));

    // [9] 并发锁：另一个活着的 pid 占着锁 → 本轮跳过、不投递
    writeFileSync(done, '{}');
    writeFileSync(lock, String(process.pid));
    r = pump(['--cap=99']);
    check('[9] 有锁时跳过 exit 0', r.code === 0 && /锁在/.test(r.out), r.out.trim());
    check('[9] 有锁时不发消息', sentLines().length === 4, `实际 ${sentLines().length}`);
    rmSync(lock, { force: true });

    // [10] 坏行不炸整表
    writeFileSync(events, '这不是 JSON\n');
    push({ id: 'g', at: '2026-12-23T10:07:00Z', text: '坏行之后还能递' });
    r = pump(['--cap=99']);
    // [11] 系统告警不进 QQ：kind=tick-sla 只落内部文件；标了 channel:internal 的同样只落文件
    writeFileSync(events, '');
    writeFileSync(done, '{}');
    const beforeSent = sentLines().length;
    push({ id: 'sla1', at: '2026-12-23T10:08:00Z', kind: 'tick-sla', text: '【闹表】tick-all 掉线了' });
    push({ id: 'sys1', at: '2026-12-23T10:09:00Z', channel: 'internal', text: '内部件测试' });
    r = pump(['--cap=99']);
    check('[11] 系统件不投 QQ', sentLines().length === beforeSent, `实际 ${sentLines().length}`);
    const internals = existsSync(internalLog) ? readFileSync(internalLog, 'utf8').trim().split('\n') : [];
    check('[11] 系统件落内部文件 2 条', internals.length === 2, internals.join(' | '));
    check('[11] 内部件有正文', internals.some((l) => l.includes('闹表')), internals.join(' | '));
    check('[11] 输出里报出只落文件条数', /只落文件 2 条/.test(r.out), r.out.trim());
    // 重放同一条系统件不重复落盘（台账标了 internalAt）
    push({ id: 'sla1', at: '2026-12-23T10:08:00Z', kind: 'tick-sla', text: '【闹表】tick-all 掉线了' });
    r = pump(['--cap=99']);
    const internals2 = existsSync(internalLog) ? readFileSync(internalLog, 'utf8').trim().split('\n') : [];
    check('[11] 系统件重放不重复落盘', internals2.length === 2, `实际 ${internals2.length}`);

    // [12] 内部文件落不下去时：不投 QQ，也不记「已出结论」（下一轮还得再来）
    writeFileSync(events, '');
    writeFileSync(done, '{}');
    const blocked = join(root, 'blocked');
    writeFileSync(blocked, 'x', 'utf8'); // 拿一个普通文件当「目录」，mkdirSync 必然失败
    push({ id: 'sla2', at: '2026-12-23T10:10:00Z', kind: 'tick-sla', text: '【闹表】又掉线了' });
    const beforeSent12 = sentLines().length;
    const r12 = execFileSync(process.execPath, ['scripts/her-events-pump.mjs', `--events=${events}`, `--done=${done}`, `--lock=${lock}`, `--internal=${join(blocked, 'x.jsonl')}`, `--deliver=${fakeModule}`, '--cap=99'], { encoding: 'utf8' });
    check('[12] 落文件失败仍 exit 0', Boolean(r12), r12);
    check('[12] 落文件失败也不投 QQ', sentLines().length === beforeSent12, `实际 ${sentLines().length}`);
    check('[12] 失败的行不摘（下一轮重来）', readFileSync(events, 'utf8').includes('sla2'), readFileSync(events, 'utf8'));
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

