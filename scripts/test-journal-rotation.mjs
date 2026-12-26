/**
 * 判据：共享日记冷热分层轮转（根治底层沉淀持续增长）。
 * 门禁：记忆改动必须有反向用例；读写侧成对；去重键保留；原子写先冷后热；幂等。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { splitEntries } from './journal-rotation.mjs';

const SCRIPT = path.resolve('scripts/journal-rotation.mjs');
const REPO = path.resolve('.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jr-'));
const home = path.join(tmp, 'home');
const base = path.join(home, '.dsh', 'worlds', 'default');
const hot = path.join(base, 'shared-journal.jsonl');
const coldDir = path.join(base, 'journal-archive');
fs.mkdirSync(base, { recursive: true });

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const row = (ts, text, who = 'self', source = 'qq') => ({
    ts, scope: 'owner-private', who, source, text,
});

let pass = 0;
const t = (name, fn) => {
    try { fn(); console.log('PASS  ' + name); pass++; }
    catch (e) { console.log('FAIL  ' + name + ' :: ' + e.message); process.exitCode = 1; }
};
const run = (...args) => {
    const env = { ...process.env, SJ_HOME: home };
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const writeHot = (rows) => fs.writeFileSync(hot, rows.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

// ---- 纯函数：按龄 + 按量切分 ----
t('按龄切分：超出 hotDays 的进冷档，窗口内的留热库', () => {
    const rows = [row(NOW - 3 * DAY, '新'), row(NOW - 20 * DAY, '旧'), row(NOW - 40 * DAY, '更旧')];
    const { hot: h, cold: c } = splitEntries(rows, NOW, 14, 4000);
    assert.equal(h.length, 1);
    assert.equal(c.length, 2);
});

t('按量硬顶：热库超限把最老的挤进冷档（按龄不按内容）', () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(NOW - i * 1000, `m${i}`));
    const { hot: h, cold: c } = splitEntries(rows, NOW, 14, 3);
    assert.equal(h.length, 3);
    assert.equal(c.length, 5);
    assert.ok(c.every((e) => h.every((x) => Number(e.ts) <= Number(x.ts))), '挤出的都是最老的');
});

t('反向：非法参数收敛到安全下限，不崩', () => {
    const rows = [row(NOW, 'x')];
    const r = splitEntries(rows, NOW, -5, 0);
    // 负数天数 = 全部超龄进冷档；maxHot=0 收敛到 50 下限。不抛错即可。
    assert.equal(r.hot.length + r.cold.length, 1);
    assert.ok(Array.isArray(r.hot) && Array.isArray(r.cold));
});

// ---- dry-run 默认不写盘 ----
t('默认 dry-run：预演不产生任何文件', () => {
    writeHot([row(NOW - 20 * DAY, '旧事'), row(NOW - DAY, '新事')]);
    const r = run();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /归档冷档\s+1 条/);
    assert.ok(!fs.existsSync(path.join(coldDir, 'index.json')), 'dry-run 不写索引');
    assert.equal(fs.readFileSync(hot, 'utf8').split('\n').filter(Boolean).length, 2, '热库未变');
});

// ---- 原子轮转 + 去重键 + 原子顺序 ----
t('--apply：冷档分片落盘、热库只留窗口内、索引与去重键就位', () => {
    const r = run('--apply');
    assert.equal(r.code, 0, r.out);
    const idx = JSON.parse(fs.readFileSync(path.join(coldDir, 'index.json'), 'utf8'));
    assert.equal(idx.shards.length, 1);
    assert.equal(idx.shards[0].count, 1);
    const shard = path.join(coldDir, idx.shards[0].file);
    assert.ok(fs.existsSync(shard), '冷档分片存在');
    const lines = zlib.gunzipSync(fs.readFileSync(shard)).toString('utf8').split('\n').filter(Boolean);
    assert.deepEqual(JSON.parse(lines[0]).text, '旧事');
    const hotLines = fs.readFileSync(hot, 'utf8').split('\n').filter(Boolean);
    assert.equal(hotLines.length, 1);
    assert.equal(JSON.parse(hotLines[0]).text, '新事');
    const keys = fs.readFileSync(path.join(coldDir, 'dedup-keys.txt'), 'utf8').split('\n').filter(Boolean);
    assert.equal(keys.length, 1, '归档条目去重键保留');
    const backups = fs.readdirSync(coldDir).filter((f) => f.startsWith('hot-backup-'));
    assert.ok(backups.length >= 1, '写前整份热库留底');
});

t('冷档可查：--recall 命中归档原文（读写成对）', () => {
    const r = run('--recall', '旧事');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /旧事/);
    assert.match(r.out, /冷档命中 1 条/);
});

t('--audit：列出分片与去重键', () => {
    const r = run('--audit');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /分片数: 1/);
    assert.match(r.out, /归档去重键: 1 条/);
});

t('幂等：再跑一次 --apply 不重复归档、不重复分片', () => {
    const r = run('--apply');
    assert.equal(r.code, 0, r.out);
    const idx = JSON.parse(fs.readFileSync(path.join(coldDir, 'index.json'), 'utf8'));
    assert.equal(idx.shards.length, 1, '分片不重复');
    const keys = fs.readFileSync(path.join(coldDir, 'dedup-keys.txt'), 'utf8').split('\n').filter(Boolean);
    assert.equal(keys.length, 1, '去重键不重复');
});

// ---- 反向用例：脏数据不崩、不误归档 ----
t('反向：热库含坏行/无效 ts 不崩，坏行被丢弃', () => {
    fs.appendFileSync(hot, '{bad json\n' + JSON.stringify(row(0, '无效ts')) + '\n', 'utf8');
    const r = run('--apply');
    assert.equal(r.code, 0, r.out);
    const hotLines = fs.readFileSync(hot, 'utf8').split('\n').filter(Boolean);
    assert.ok(!hotLines.some((l) => l.includes('无效ts')), '无效 ts 条目不进热库');
});

t('反向：空热库不崩、不产生分片', () => {
    fs.writeFileSync(hot, '', 'utf8');
    const r = run('--apply');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /skipped/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果 ${pass}/${pass + (process.exitCode ? 1 : 0)} 通过`);
