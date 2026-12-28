// her-life-clock 收口直测：幂等投递 / 成功摘闹钟 / 退避封顶 / 内部备忘不外发 / 单实例锁（2026-12-20）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 这个用例测的是隔壁插件仓里的 her-life / her-life-clock，本仓没有它们的源码。
// 插件根解析顺序：环境变量 HER_LIFE_PLUGIN_ROOT 优先；否则回退本机默认插件目录，
// 默认目录不存在（干净检出 / CI）就 SKIP。本用例只进 localOnly，CI 不跑，不拖累 CI。
const DEFAULT_PLUGIN_ROOT = path.join('D:', 'agent-data', '.dsh', 'plugins');
const pluginRoot = process.env.HER_LIFE_PLUGIN_ROOT
  || (fs.existsSync(DEFAULT_PLUGIN_ROOT) ? DEFAULT_PLUGIN_ROOT : '');
const SKIP = !pluginRoot
  || !fs.existsSync(path.join(pluginRoot, 'her-life', 'lib', 'index.js'))
  || !fs.existsSync(path.join(pluginRoot, 'her-life-clock', 'lib', 'index.js'));
if (SKIP) {
  console.log('SKIP：没给 HER_LIFE_PLUGIN_ROOT 或插件不全（跨仓夹具，本仓不跑）');
  process.exit(0);
}
// 日志/发件箱/嗓子指到临时目录：否则这个用例会把假时间的 `sent wake wake:2026-12-23`
// 写进生产 her-life.log，还会去读生产那份 voice.mjs（2026-12-24 实测被它污染过三条）。
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'her-life-clock-test-'));
process.env.DSH_LIFE_LOG = path.join(tmpRoot, 'her-life.log');
process.env.DSH_LIFE_OUTBOX = path.join(tmpRoot, 'outbox.jsonl');
process.env.DSH_LIFE_DIR = tmpRoot;
process.env.DSH_LIFE_VOICE = 'off';

const life = await import(pathToFileURL(`${pluginRoot}/her-life/lib/index.js`).href);
const clock = await import(pathToFileURL(`${pluginRoot}/her-life-clock/lib/index.js`).href);

// 夹具里的 wake/review 不能写死成某个钟点：'00:01' 在 00:0x 跑会被当成当天该醒的那次，'23:59' 在 23:5x 同理。
// 统一取「6 小时后」，离现在足够远，任何钟点跑都不会意外到点（2026-12-24 00:14 实测被这个坑挂过一次）。
const SAFE = new Date(Date.now() + 6 * 3600_000).toTimeString().slice(0, 5);

let pass = 0;
let fail = 0;
const check = (name, fn) => {
    try { fn(); pass++; console.log(`  ✓ ${name}`); }
    catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'her-life-clock-test-'));
const lifeFile = path.join(dir, 'life.json');
const retryFile = path.join(dir, 'life-retry.json');
const lockFile = path.join(dir, 'life-clock.lock');
const outbox = path.join(dir, 'outbox.jsonl');

const writeLife = (state) => fs.writeFileSync(lifeFile, JSON.stringify(state), 'utf8');
const readLife = () => JSON.parse(fs.readFileSync(lifeFile, 'utf8'));
const readRetry = () => fs.existsSync(retryFile) ? JSON.parse(fs.readFileSync(retryFile, 'utf8')) : {};
const outboxLines = () => fs.existsSync(outbox) ? fs.readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean) : [];
const clearOutbox = () => { try { fs.rmSync(outbox, { force: true }); } catch { /* 本就可能不存在，force 已兜底；测试夹具无需记录 */ } };
// 越过退避窗但保留累计计数：把台账 lastAt 改到 20 分钟前。
const bypassBackoff = () => {
    const r = readRetry();
    for (const k of Object.keys(r)) r[k].lastAt = new Date(Date.now() - 20 * 60_000).toISOString();
    fs.writeFileSync(retryFile, JSON.stringify(r), 'utf8');
};

const past = new Date(Date.now() - 60_000).toISOString();
const ctx = { on: () => ({ dispose: () => {} }) };

// [1] 库纯逻辑：内部备忘识别与模板分层
console.log('[1] 内部备忘判定');
check('【备忘】开头判内部', () => {
    if (!life.isInternalNote('【备忘】去群里补发那句')) throw new Error('应识别为内部');
});
check('[内部] 方括号也判内部', () => {
    if (!life.isInternalNote('[内部] 再失败就不硬试')) throw new Error('应识别为内部');
});
check('普通念头不外判内部', () => {
    if (life.isInternalNote('记得给她带杯奶茶')) throw new Error('不应判内部');
});
check('空备注不判内部', () => {
    if (life.isInternalNote('')) throw new Error('空串应 false');
});

console.log('[2] 投递成功后摘掉闹钟、幂等不重发');
{
    clearOutbox();
    writeLife({ alarm: { at: past, note: '记得回他消息' }, wake: SAFE, review: SAFE, fired: {} });
    const delivered = [];
    const api = clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async (t) => delivered.push(t) });
    await api; // apply 同步返回清理函数；首次 tick 已在内部 await
    // apply 内 void tick() 未 await，等一拍
    await new Promise(r => setTimeout(r, 30));
    check('成功投递 1 次', () => { if (delivered.length !== 1) throw new Error(`delivered=${delivered.length}`); });
    check('成功后 state.alarm 已摘除', () => { if (readLife().alarm !== null) throw new Error('alarm 未清: ' + JSON.stringify(readLife().alarm)); });
    check('台账已清空', () => { if (Object.keys(readRetry()).length) throw new Error('台账残留: ' + JSON.stringify(readRetry())); });
    check('outbox 落 1 条', () => { if (outboxLines().length !== 1) throw new Error(`outbox=${outboxLines().length}`); });

    // 再跑一轮：闹钟已摘、fired 近期，不应再投
    const delivered2 = [];
    clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async (t) => delivered2.push(t) });
    await new Promise(r => setTimeout(r, 30));
    check('第二轮不重复投递', () => { if (delivered2.length !== 0) throw new Error(`重复 ${delivered2.length} 次`); });
}

console.log('[3] 失败退避：3 次封顶，之后死信不再刷');
{
    writeLife({ alarm: { at: past, note: '测试失败重试' }, wake: SAFE, review: SAFE, fired: {} });
    let calls = 0;
    const failing = async () => { calls++; throw new Error('fetch failed'); };
    for (let i = 0; i < 3; i++) {
        bypassBackoff();
        clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: failing });
        await new Promise(r => setTimeout(r, 20));
    }
    const r = readRetry();
    check('3 次失败后记 dead', () => { if (!r[Object.keys(r)[0]]?.dead) throw new Error('未封顶: ' + JSON.stringify(r)); });
    check('失败计数=3', () => { if (r[Object.keys(r)[0]]?.count !== 3) throw new Error('count 不对'); });
    const callsBefore = calls;
    clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: failing });
    await new Promise(r => setTimeout(r, 20));
    check('封顶后第 4 次不再调用投递', () => { if (calls !== callsBefore) throw new Error(`又投了 ${calls - callsBefore} 次`); });
}

console.log('[4] 内部备忘只留本地，不外发');
{
    clearOutbox();
    writeLife({ alarm: { at: past, note: '【备忘】去群里补发那句，再失败不硬试' }, wake: SAFE, review: SAFE, fired: {} });
    const delivered = [];
    clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async (t) => delivered.push(t) });
    await new Promise(r => setTimeout(r, 30));
    check('内部备忘未投递 QQ', () => { if (delivered.length !== 0) throw new Error(`外发了 ${delivered.length} 条`); });
    check('outbox 无内部备忘', () => { if (outboxLines().length !== 0) throw new Error('备忘进了 outbox'); });
    check('内部备忘闹钟已摘除', () => { if (readLife().alarm !== null) throw new Error('alarm 未清'); });
}

console.log('[5] 单实例锁：持有者活着且未过期，第二份让位');
{
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, ts: Date.now() }));
    check('锁被占用时拿不到', () => { if (clock.__test.acquireLock(lockFile)) throw new Error('应让位'); });
    clock.__test.releaseLock(lockFile);
    check('释放后能拿到', () => { if (!clock.__test.acquireLock(lockFile)) throw new Error('应拿到'); });
    clock.__test.releaseLock(lockFile);
}

console.log('[6] 死信按「哪一次」记账，跨天不再被同一格死信永久拦下');
{
    // 现场（2026-12-21→12-23）：wake 投 3 次 401 → dead，之后每天 08:00 都被这格死信 continue 掉。
    const today = new Date();
    today.setHours(8, 5, 0, 0);
    const state = { alarm: null, wake: '08:00', review: '23:59', fired: {} };
    const items = life.dueItems(state, today.getTime(), { timeZone: 'Asia/Shanghai' });
    const wake = items.find(i => i.kind === 'wake');
    check('到点算出 wake', () => { if (!wake) throw new Error('没算出 wake'); });
    check('重试键按天一把钥匙', () => {
        if (!/^wake:\d{4}-\d{2}-\d{2}$/.test(String(wake.retryKey))) throw new Error(`retryKey=${wake.retryKey}`);
    });
    check('fired 键仍是 wake（当天判重不变）', () => { if (wake.key !== 'wake') throw new Error(`key=${wake.key}`); });

    // 模拟「昨天那把钥匙封成死信」，今天这把钥匙不该受牵连。
    // wake 要落在 10 分钟窗内才会到点，所以取「当前本地时间往前 2 分钟」。
    const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    fs.writeFileSync(retryFile, JSON.stringify({ 'wake:2000-01-01': { count: 3, lastAt: new Date().toISOString(), dead: true } }), 'utf8');
    writeLife({ alarm: null, wake: hhmm(new Date(Date.now() - 120_000)), review: '23:59', fired: {} });
    const delivered = [];
    clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async (t) => delivered.push(t) });
    await new Promise(r => setTimeout(r, 30));
    check('旧天死信不拦今天的唤醒', () => { if (delivered.length !== 1) throw new Error(`delivered=${delivered.length}`); });
    check('当天 fired 已落盘', () => { if (!readLife().fired?.wake) throw new Error('fired.wake 未写'); });
}

console.log('[7] 死信半开：冷却期内不刷，24 小时后放一格探针');
{
    writeLife({ alarm: null, wake: SAFE, review: SAFE, fired: {} });
    const stamp = new Date(Date.now() - 60_000).toISOString();
    writeLife({ alarm: { at: stamp, note: '测试半开' }, wake: SAFE, review: SAFE, fired: {} });
    const k2 = 'alarm:' + stamp;
    fs.writeFileSync(retryFile, JSON.stringify({ [k2]: { count: 3, lastAt: new Date().toISOString(), dead: true } }), 'utf8');
    const fresh = [];
    clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async (t) => fresh.push(t) });
    await new Promise(r => setTimeout(r, 30));
    check('冷却期内不投', () => { if (fresh.length !== 0) throw new Error(`投了 ${fresh.length} 次`); });

    fs.writeFileSync(retryFile, JSON.stringify({ [k2]: { count: 3, lastAt: new Date(Date.now() - 25 * 3600_000).toISOString(), dead: true } }), 'utf8');
    const reopened = [];
    clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async (t) => reopened.push(t) });
    await new Promise(r => setTimeout(r, 30));
    check('冷却期满放探针', () => { if (reopened.length !== 1) throw new Error(`投了 ${reopened.length} 次`); });
    check('探针成功后台账清空', () => { if (Object.keys(readRetry()).length) throw new Error('台账残留: ' + JSON.stringify(readRetry())); });
}

console.log('[8] 台账只增不删：7 天没动过的格子被回收');
{
    writeLife({ alarm: null, wake: SAFE, review: SAFE, fired: {} });
    const old = new Date(Date.now() - 8 * 24 * 3600_000).toISOString();
    const mid = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
    fs.writeFileSync(retryFile, JSON.stringify({
        'wake:2000-01-01': { count: 1, lastAt: old, dead: false },
        'wake:2000-01-02': { count: 1, lastAt: mid, dead: false },
    }), 'utf8');
    const api = clock.apply(ctx, { lifeFile, retryFile, lockFile, outbox, deliver: async () => {} });
    await new Promise(r => setTimeout(r, 30));
    const left = Object.keys(readRetry());
    check('超 7 天的被回收', () => { if (left.includes('wake:2000-01-01')) throw new Error('旧格还在: ' + JSON.stringify(left)); });
    check('3 天内的保留', () => { if (!left.includes('wake:2000-01-02')) throw new Error('新格被误删: ' + JSON.stringify(left)); });
    void api;
}

// 清理临时目录
try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); }
catch { console.log('  ⚠ 临时目录清理失败（不影响结论）'); }

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
