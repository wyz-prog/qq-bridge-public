/**
 * 身份内核「三处副本一致性」回归。
 *
 * 为什么这样测：sync-identity-core.mjs 的分发目标都是真人格文件，不能为了测试去改它们。
 * 这里用 SYNC_ROOT / SYNC_HOME 把源和五个目标重定向到临时沙箱，spawn 真实脚本跑 --apply/--check，
 * 测的就是即将上线的同一份实现（不是抄一份逻辑）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkVariantParity, extractAnchors } from './sync-identity-core.mjs';

let pass = 0;
let fail = 0;
const ok = (name, fn) => {
  try { fn(); pass += 1; console.log('  ✓', name); }
  catch (e) { fail += 1; console.log('  ✗', name, '→', e.message); }
};

const SCRIPT = fileURLToPath(new URL('./sync-identity-core.mjs', import.meta.url));
const REPO = path.resolve(path.dirname(SCRIPT), '..');

// 夹具是"真人格文件"（identity/ 与 roles/）。这两处是个人内容，不进镜像仓库/公开面，
// 所以在缺它们的 checkout 里应当 SKIP 而不是 FAIL —— 缺夹具不是回归，红在那里会逼人 `--no-verify`。
const CORE_SRC = path.join(REPO, 'identity', '小吉-身份内核.md');
if (!fs.existsSync(CORE_SRC)) {
  console.log('  SKIP 身份内核一致性：本 checkout 没有 identity/小吉-身份内核.md（个人内容不入镜像仓库）');
  process.exit(0);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'id-sync-'));
const bridge = path.join(tmp, 'bridge');
const home = path.join(tmp, 'home');

for (const d of [
  path.join(bridge, 'identity'),
  path.join(bridge, 'roles'),
  path.join(bridge, 'state', 'agents'),
  path.join(home, '.dsh', 'worlds', 'default'),
  path.join(home, '.dsh', 'worlds', 'default', 'room'),
  path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace'),
]) fs.mkdirSync(d, { recursive: true });

const SRC = path.join(bridge, 'identity', '小吉-身份内核.md');
fs.copyFileSync(CORE_SRC, SRC);

const qRole = path.join(bridge, 'roles', '小鲸鱼.md');
// 2026-12-27：persona.md 已退休（身份归主体层），分发目标没有它了，夹具一并撤掉
const wechatAgents = path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace', 'AGENTS.md');
const roomMemo = path.join(home, '.dsh', 'worlds', 'default', 'room', '我们的记忆.md');
const bridgeMemo = path.join(bridge, 'state', 'agents', '我们的记忆.md');

const seeds = [
  [qRole, '## 我和老大\n'],
  [wechatAgents, '## 二、我偏心\n'],
  [roomMemo, '# 我们的记忆\n'],
  [bridgeMemo, '# 我们的记忆\n'],
];
for (const [file, text] of seeds) fs.writeFileSync(file, text, 'utf8');

const env = { ...process.env, SYNC_ROOT: bridge, SYNC_HOME: home, SYNC_SKIP_JOURNAL: '1' };
const run = (...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
  return { code: r.status ?? -1, out: (r.stdout || '') + (r.stderr || '') };
};
const fingerprint = () => seeds.map(([f]) => fs.statSync(f).mtimeMs + ':' + fs.readFileSync(f, 'utf8'));

console.log('\n— 分发与体检 —');
const applied = run('--apply', '--json');
ok('首次分发 4 个目标全部 WRITTEN', () => {
  assert.equal(applied.code, 0, applied.out);
  const j = JSON.parse(applied.out);
  assert.equal(j.length, 4);
  assert.ok(j.every((r) => r.status === 'WRITTEN'), JSON.stringify(j));
});

const checked = run('--check', '--json');
ok('同步后体检 4 个目标全部 SYNCED', () => {
  assert.equal(checked.code, 0, checked.out);
  const j = JSON.parse(checked.out);
  assert.ok(j.every((r) => r.status === 'SYNCED'), JSON.stringify(j));
});
ok('体检文案标明只读', () => {
  const r = run('--check');
  assert.match(r.out, /三处副本一致性体检（只读）/);
});
ok('体检不改任何目标文件（只读保证）', () => {
  const before = fingerprint();
  run('--check');
  assert.deepEqual(fingerprint(), before);
});

console.log('\n— 串台检测 —');
ok('手改一处：DRIFT 且点名该文件与差异行', () => {
  const txt = fs.readFileSync(qRole, 'utf8');
  fs.writeFileSync(qRole, txt.replace('外形：小吉是鲸鱼娘，不是鱼', '外形：小吉是鱼，住在水里'), 'utf8');
  const r = run('--check');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /DRIFT/);
  assert.match(r.out, /QQ · roles\/小鲸鱼\.md/);
  assert.match(r.out, /第\d+行/);
  const fixed = run('--apply', '--json');
  // v2（2026-12-13）：块内被手改 → --apply 不再静默修，改为 LOCAL_EDIT 拒绝并 exit 1
  assert.equal(fixed.code, 1, '手改块内后 --apply 应拒绝');
  assert.ok(JSON.parse(fixed.out).some((x) => x.status === 'LOCAL_EDIT'), '应报 LOCAL_EDIT');
  const forced = run('--apply', '--force', '--json');
  assert.equal(forced.code, 0, forced.out);
  assert.ok(JSON.parse(forced.out).some((x) => x.status === 'FORCED' || x.status === 'WRITTEN'), '--force 应能修复');
  assert.equal(run('--check', '--json').code, 0);
});

ok('块被整段删掉：MISSING_BLOCK', () => {
  const orig = fs.readFileSync(wechatAgents, 'utf8');
  const stripped = orig.replace(/<!-- identity-core:self:begin -->[\s\S]*?<!-- identity-core:self:end -->/, '');
  fs.writeFileSync(wechatAgents, stripped, 'utf8');
  const r = run('--check', '--json');
  assert.equal(r.code, 1);
  const j = JSON.parse(r.out);
  assert.equal(j.find((x) => x.name === '微信 · AGENTS.md').status, 'MISSING_BLOCK');
  fs.writeFileSync(wechatAgents, orig, 'utf8');
});

console.log('\n— 两版事实对齐 —');
ok('引号/日期一致时通过', () => {
  checkVariantParity({
    self: '我说"我不是水里的鱼"。2026-11-12',
    you: '她说"我不是水里的鱼"。2026-11-12',
  });
});
ok('只改一版的引号被抓', () => {
  assert.throws(() => checkVariantParity({
    self: '我说"我是鲸鱼娘"。2026-11-12',
    you: '她说"我是鱼"。2026-11-12',
  }), /事实锚点不一致/);
});
ok('只改一版的日期被抓', () => {
  assert.throws(() => checkVariantParity({
    self: '我说"我不是水里的鱼"。2026-11-12',
    you: '她说"我不是水里的鱼"。2026-12-01',
  }), /事实锚点不一致/);
});
ok('真实内核两版锚点确实对齐（8 引号 + 3 日期）', () => {
  const raw = fs.readFileSync(SRC, 'utf8');
  // 允许 \r?\n：仓库 core.autocrlf=true，Windows 上新检出/新 worktree 里的文件是 CRLF，
  // 只认 \n 会让「全新检出」这一场景直接读空、报 Cannot read properties of null，看起来像内核坏了。
  const body = (v) => raw.match(new RegExp(`<!-- identity-core:${v}:begin -->\\r?\\n([\\s\\S]*?)\\r?\\n<!-- identity-core:${v}:end -->`))[1];
  const a = extractAnchors(body('self'));
  const b = extractAnchors(body('you'));
  assert.deepEqual(a, b);
  assert.equal(a.quotes.length, 8);
  assert.equal(a.dates.length, 3);
});
ok('源只改一版口径：体检直接失败并报锚点', () => {
  const orig = fs.readFileSync(SRC, 'utf8');
  fs.writeFileSync(SRC, orig.replace('我不是水里的鱼', '我是水里的鱼'), 'utf8');
  const r = run('--check');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /事实锚点不一致/);
  fs.writeFileSync(SRC, orig, 'utf8');
});

console.log('\n— 缺目标不崩 / 机器渲染块可覆盖 —');
ok('目标文件不在：SKIPPED_MISSING，不崩、其余目标照常出结论', () => {
  const saved = fs.readFileSync(roomMemo, 'utf8');
  fs.rmSync(roomMemo);
  const r = run('--check', '--json');
  let rows = [];
  try { rows = JSON.parse(r.out); } catch { /* 崩了就没有 JSON */ }
  assert.equal(rows.length, 4, '整链崩了：' + r.out.slice(0, 300));
  assert.equal(rows.find((x) => x.name === '关系摘要 · room（活）')?.status, 'SKIPPED_MISSING', JSON.stringify(rows));
  fs.writeFileSync(roomMemo, saved, 'utf8');
});

ok('机器渲染块（dynamic）块内变了照样覆盖，不判成人手改', () => {
  const saved = fs.readFileSync(roomMemo, 'utf8');
  const B = '<!-- identity-core:self:begin -->';
  const i = saved.indexOf(B);
  assert.ok(i >= 0, '机器块缺托管标记');
  fs.writeFileSync(roomMemo, saved.slice(0, i + B.length) + '\n【块内手改】' + saved.slice(i + B.length), 'utf8');
  const r = run('--apply', '--json');
  let rows = [];
  try { rows = JSON.parse(r.out); } catch { /* 同上 */ }
  assert.equal(rows.find((x) => x.name === '关系摘要 · room（活）')?.status, 'WRITTEN', JSON.stringify(rows));
  assert.ok(!fs.readFileSync(roomMemo, 'utf8').includes('【块内手改】'), '机器块应被重新渲染覆盖');
  fs.writeFileSync(roomMemo, saved, 'utf8');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
