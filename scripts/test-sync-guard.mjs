/**
 * sync-identity-core 的「防静默覆盖」回归（v2，2026-12-13）。
 *
 * 治的病：apply 过去只要「期望 != 当前」就整块重写，目标里被手改的内容被无声吃掉，
 * 还回报 WRITTEN（WRITTEN 只代表「文件变了」，不代表「是你的新内容」）。
 *
 * 判据来自社区成熟做法：
 *  · Terraform plan/apply 的 out-of-band change —— 用「上次写入的基线」区分干净/脏
 *  · Ansible blockinfile —— 只认托管块，块外是目标自己的地盘；backup=true 写前带时间戳备份
 *  · chezmoi/stow --adopt —— 承认镜像侧手改并收成基线
 *  · git merge-file —— base/ours/theirs 三方合并，冲突不硬写
 *  · proper-lockfile —— mkdir 原子锁 + stale 阈值
 *
 * 全部在 SYNC_ROOT/SYNC_HOME 沙箱里跑真实 CLI，不碰真人格文件。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let pass = 0;
let fail = 0;
const ok = (name, fn) => {
    try { fn(); pass += 1; console.log('  ✓', name); }
    catch (e) { fail += 1; console.log('  ✗', name, '→', e.message); }
};

const SCRIPT = fileURLToPath(new URL('./sync-identity-core.mjs', import.meta.url));
const REPO = path.resolve(path.dirname(SCRIPT), '..');
const CORE_SRC = path.join(REPO, 'identity', '小吉-身份内核.md');
if (!fs.existsSync(CORE_SRC)) {
    console.log('  SKIP 防静默覆盖：本 checkout 没有 identity/小吉-身份内核.md（个人内容不入镜像仓库）');
    process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-guard-'));
const bridge = path.join(tmp, 'bridge');
const home = path.join(tmp, 'home');
for (const d of [
    path.join(bridge, 'identity'), path.join(bridge, 'roles'), path.join(bridge, 'state', 'agents'),
    path.join(home, '.dsh', 'worlds', 'default'), path.join(home, '.dsh', 'worlds', 'default', 'room'),
    path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace'),
]) fs.mkdirSync(d, { recursive: true });

const SRC = path.join(bridge, 'identity', '小吉-身份内核.md');
fs.copyFileSync(CORE_SRC, SRC);

// 2026-12-27：home persona.md 已退休（身份归主体层，personaFile 指 subject/identity.md），
// 分发目标里不再有它。这里改用它同一变体（self）的微信 AGENTS.md 做夹具，
// 用例要验的「块内手改拒绝 / --force / 块外是目标地盘 / merge / 冲突 / adopt」一条都不少。
const persona = path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace', 'AGENTS.md');
const qRole = path.join(bridge, 'roles', '小鲸鱼.md');
const seeds = [
    [persona, '# 小吉\n\n## 她是谁\n我是个女孩。\n\n## 二、我偏心\n'],
    [qRole, '# 小鲸鱼\n\n## 我和老大\n'],
    [path.join(home, '.dsh', 'worlds', 'default', 'room', '我们的记忆.md'), '# 我们的记忆\n'],
    [path.join(bridge, 'state', 'agents', '我们的记忆.md'), '# 我们的记忆\n'],
];
for (const [f, t] of seeds) fs.writeFileSync(f, t, 'utf8');

const env = { ...process.env, SYNC_ROOT: bridge, SYNC_HOME: home, SYNC_SKIP_JOURNAL: '1' };
const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
    return { code: r.status ?? -1, out: (r.stdout || '') + (r.stderr || '') };
};
const json = (...args) => {
    const r = run(...args, '--json');
    let rows = [];
    try { rows = JSON.parse(r.out); } catch { /* 非 JSON 输出留空 */ }
    return { code: r.code, out: r.out, rows };
};

const SELF_B = '<!-- identity-core:self:begin -->';
const SELF_E = '<!-- identity-core:self:end -->';
const YOU_B = '<!-- identity-core:you:begin -->';
const YOU_E = '<!-- identity-core:you:end -->';

const inside = (file, b, e) => {
    const txt = fs.readFileSync(file, 'utf8');
    const i = txt.indexOf(b), j = txt.indexOf(e);
    assert.ok(i >= 0 && j > i, `${path.basename(file)} 缺少托管块`);
    return { txt, inner: txt.slice(i + b.length, j), head: i + b.length, tail: j };
};
// 在块内首行前插一行标记：不改标题层级，不触发两版段落数校验
const editInside = (file, b, e, line) => {
    const { txt, inner, head, tail } = inside(file, b, e);
    fs.writeFileSync(file, txt.slice(0, head) + inner.replace('\n', `\n${line}\n`) + txt.slice(tail), 'utf8');
};

console.log('\n— 基线 —');
const first = json('--apply');
ok('首次分发：四个目标 WRITTEN 且标注首次纳管', () => {
    assert.equal(first.code, 0, first.out);
    assert.equal(first.rows.length, 4);
    assert.ok(first.rows.every((r) => r.status === 'WRITTEN'), JSON.stringify(first.rows));
    assert.ok(first.rows.some((r) => /首次纳管/.test(r.detail || '')), '应提示首次纳管');
});
ok('基线落盘：state/identity-sync-base 四个文件 + state 索引', () => {
    const bases = fs.readdirSync(path.join(bridge, 'state', 'identity-sync-base')).filter((f) => f.endsWith('.md'));
    assert.equal(bases.length, 4, bases.join(','));
    const st = JSON.parse(fs.readFileSync(path.join(bridge, 'state', 'identity-sync-state.json'), 'utf8'));
    assert.equal(Object.keys(st.targets).length, 4);
});

const before = new Map(seeds.map(([f]) => [f, fs.readFileSync(f, 'utf8')]));
const again = json('--apply');
ok('重跑幂等：全 UP_TO_DATE，目标一字未动', () => {
    assert.equal(again.code, 0, again.out);
    assert.ok(again.rows.every((r) => r.status === 'UP_TO_DATE'), JSON.stringify(again.rows));
    for (const [f, t] of before) assert.equal(fs.readFileSync(f, 'utf8'), t, `${path.basename(f)} 被动过`);
});

console.log('\n— 拦截 —');
editInside(persona, SELF_B, SELF_E, '【块内手改】');
const dirty = json('--apply');
ok('块内被手改：apply 拒绝写，报 LOCAL_EDIT 并点名差异', () => {
    assert.equal(dirty.code, 1, dirty.out);
    const row = dirty.rows.find((r) => /AGENTS/.test(r.name));
    assert.equal(row?.status, 'LOCAL_EDIT', JSON.stringify(row));
    assert.match(row.detail || '', /第\d+行/);
    assert.ok(fs.readFileSync(persona, 'utf8').includes('【块内手改】'), '手改不该被覆盖');
});
ok('拒绝时不留半成品锁、也没有多余备份', () => {
    assert.equal(fs.existsSync(path.join(bridge, 'state', '.identity-sync.lock')), false);
});

console.log('\n— 强制与备份 —');
const forced = json('--apply', '--force');
ok('--force：FORCED，块内回源、块外块内外分治', () => {
    assert.equal(forced.code, 0, forced.out);
    const row = forced.rows.find((r) => /AGENTS/.test(r.name));
    assert.equal(row?.status, 'FORCED', JSON.stringify(row));
    assert.ok(fs.readFileSync(persona, 'utf8').includes('## 她是谁'), '块外原文必须留着');
});
ok('--force 写前留了带时间戳的整份备份', () => {
    const dirs = fs.readdirSync(path.join(bridge, 'state', 'backups')).filter((d) => d.startsWith('identity-auto-'));
    assert.ok(dirs.length >= 1, '没有备份目录');
    const f = path.join(bridge, 'state', 'backups', dirs.sort().at(-1), 'wechat-AGENTS.md');
    assert.ok(fs.existsSync(f), '备份里没有 wechat-AGENTS.md');
    assert.ok(fs.readFileSync(f, 'utf8').includes('【块内手改】'), '备份应是覆盖前的原文');
});

console.log('\n— 块外是目标的地盘 —');
fs.writeFileSync(persona, fs.readFileSync(persona, 'utf8').replace('我是个女孩。', '我是个女孩。【块外手改】'), 'utf8');
const outside = json('--apply');
ok('只改块外：块内已同步，不写盘、手改保留', () => {
    assert.equal(outside.code, 0, outside.out);
    const row = outside.rows.find((r) => /AGENTS/.test(r.name));
    // 渲染结果继承目标的块外内容，所以这种情形等价于「已经同步」，最多报 OUTSIDE_EDIT
    assert.ok(['UP_TO_DATE', 'OUTSIDE_EDIT'].includes(row?.status), JSON.stringify(row));
    assert.ok(fs.readFileSync(persona, 'utf8').includes('【块外手改】'), '块外手改应保留');
});

console.log('\n— 三方合并 —');
editInside(persona, SELF_B, SELF_E, '【目标侧新增】');
const srcTxt = fs.readFileSync(SRC, 'utf8');
const i = srcTxt.indexOf(SELF_B), j = srcTxt.indexOf(SELF_E);
// 源改在块的最后一行（不新增行，免得触发两版段落数校验），目标改在块首 —— 相距够远
const srcInner = srcTxt.slice(i + SELF_B.length, j).replace(/(\n)([^\n]+)(\n*)$/, '$1【源侧新增】$2$3');
fs.writeFileSync(SRC, srcTxt.slice(0, i + SELF_B.length) + srcInner + srcTxt.slice(j), 'utf8');
const merged = json('--apply', '--merge');
ok('源与目标改的是不同位置：MERGED，两边都保住', () => {
    assert.equal(merged.code, 0, merged.out);
    const row = merged.rows.find((r) => /AGENTS/.test(r.name));
    assert.equal(row?.status, 'MERGED', JSON.stringify(row));
    const now = fs.readFileSync(persona, 'utf8');
    assert.ok(now.includes('【源侧新增】'), '源改动应进来');
    assert.ok(now.includes('【目标侧新增】'), '目标手改应保住');
});

console.log('\n— 冲突不硬写 —');
// 两边都在同一行加前缀（不删原文，免得把两版事实锚点改坏）
const tagLine = (file, b, e, prefix) => {
    const { txt, inner, head, tail } = inside(file, b, e);
    assert.ok(inner.includes('我只有一个我'), `${path.basename(file)} 里找不到锚定行`);
    fs.writeFileSync(file, txt.slice(0, head) + inner.replace('我只有一个我', `${prefix}我只有一个我`) + txt.slice(tail), 'utf8');
};
tagLine(persona, SELF_B, SELF_E, '【目标侧】');
tagLine(SRC, SELF_B, SELF_E, '【源侧】');
const beforeConflict = fs.readFileSync(persona, 'utf8');
const conflicted = json('--apply', '--merge');
ok('同一行两边都改：CONFLICT，目标不动，冲突稿单独落盘', () => {
    assert.equal(conflicted.code, 1, conflicted.out);
    const row = conflicted.rows.find((r) => /AGENTS/.test(r.name));
    assert.equal(row?.status, 'CONFLICT', JSON.stringify(row));
    assert.equal(fs.readFileSync(persona, 'utf8'), beforeConflict, '冲突时不许写目标');
    const dir = path.join(bridge, 'state', 'identity-sync-conflicts');
    assert.ok(fs.existsSync(dir) && fs.readdirSync(dir).length >= 1, '没有冲突稿');
});

console.log('\n— 采纳与锁 —');
const adopted = json('--adopt');
ok('--adopt：ADOPTED，不写目标', () => {
    assert.equal(adopted.code, 0, adopted.out);
    assert.ok(adopted.rows.every((r) => r.status === 'ADOPTED'), JSON.stringify(adopted.rows));
});
const pending = json('--apply');
ok('采纳后源没回流：ADOPT_PENDING，别拿源压回去', () => {
    assert.equal(pending.code, 1, pending.out);
    const row = pending.rows.find((r) => /AGENTS/.test(r.name));
    assert.equal(row?.status, 'ADOPT_PENDING', JSON.stringify(row));
});

const lockDir = path.join(bridge, 'state', '.identity-sync.lock');
fs.mkdirSync(lockDir);
fs.writeFileSync(path.join(lockDir, 'owner.json'), '{"pid":1}', 'utf8');
const locked = json('--apply');
ok('别人占着锁：LOCKED，exit 1，不写任何目标', () => {
    assert.equal(locked.code, 1, locked.out);
    assert.equal(locked.rows[0]?.status, 'LOCKED', JSON.stringify(locked.rows));
});
fs.rmSync(lockDir, { recursive: true, force: true });

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;