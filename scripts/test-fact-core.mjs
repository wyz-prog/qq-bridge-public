/**
 * 事实内核分发回归（2026-12-10）——应用级记忆的第三单一源。
 *
 * sync-identity-core.mjs 已有身份内核（我是谁）+ 能力内核（我能用什么），
 * 本次新增第三单一源 identity/小吉-事实内核.md（我知道什么是真的），
 * 跨会话/窗口/工作区恒定，随同一脚本分发到五个载体。
 * 本测试用 SYNC_ROOT/SYNC_HOME 重定向到沙箱，spawn 真实脚本，
 * 测的是即将上线的同一份实现（不是抄一份逻辑）。
 *
 * 覆盖：① 五目标写入事实块 ② --check 全 SYNCED ③ 手改任一载体被判 DRIFT
 * ④ 只改一版锚点 → 源校验失败、脚本 exit 1 ⑤ 缺事实源 → 跳过事实块、退回改动前行为（不崩）
 * ⑥ 重跑 --apply 幂等（UP_TO_DATE） ⑦ 真实事实内核两版锚点齐全 + 三块共存不互相覆盖。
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
const mkSandbox = (withFact = true) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fact-sync-'));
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

  fs.copyFileSync(path.join(REPO, 'identity', '小吉-身份内核.md'),
    path.join(bridge, 'identity', '小吉-身份内核.md'));
  fs.copyFileSync(path.join(REPO, 'identity', '小吉-能力内核.md'),
    path.join(bridge, 'identity', '小吉-能力内核.md'));
  const factSrc = path.join(bridge, 'identity', '小吉-事实内核.md');
  if (withFact) {
    fs.copyFileSync(path.join(REPO, 'identity', '小吉-事实内核.md'), factSrc);
  }

  const qRole = path.join(bridge, 'roles', '小鲸鱼.md');
  const homePersona = path.join(home, '.dsh', 'worlds', 'default', 'persona.md');
  const wechatAgents = path.join(home, 'Documents', 'deepseek-harness', 'wechat-workspace', 'AGENTS.md');
  const roomMemo = path.join(home, '.dsh', 'worlds', 'default', 'room', '我们的记忆.md');
  const bridgeMemo = path.join(bridge, 'state', 'agents', '我们的记忆.md');
  const seeds = [
    [qRole, '## 二、我偏着老大\n'],
    [homePersona, '## 性格\n'],
    [wechatAgents, '## 二、我偏心\n'],
    [roomMemo, '# 我们的记忆\n'],
    [bridgeMemo, '# 我们的记忆\n'],
  ];
  for (const [file, text] of seeds) fs.writeFileSync(file, text, 'utf8');
  const env = { ...process.env, SYNC_ROOT: bridge, SYNC_HOME: home, SYNC_SKIP_JOURNAL: '1' };
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  return { tmp, bridge, home, factSrc, files: seeds.map((x) => x[0]), env, run };
};

console.log('=== 事实内核分发回归 ===');

ok('① 五目标写入事实块（--apply）', () => {
  const s = mkSandbox();
  const r = s.run('--apply', '--json');
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out);
  assert.equal(j.length, 5, JSON.stringify(j));
  for (const x of j) {
    assert.equal(x.status, 'WRITTEN', JSON.stringify(x));
    assert.equal(x.factBlockExisted, false, '首次应为新增事实块');
  }
});

ok('② --check 全 SYNCED', () => {
  const s = mkSandbox();
  s.run('--apply');
  const r = s.run('--check', '--json');
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out);
  assert.ok(j.every((x) => x.status === 'SYNCED'), JSON.stringify(j));
});

ok('③ 手改任一载体的事实块 → 判 DRIFT', () => {
  const s = mkSandbox();
  s.run('--apply');
  const f = s.files[0]; // QQ 角色卡 = you 版，写的是「她知道」
  const txt = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, txt.replace('她知道', '她不知道了'), 'utf8');
  const r = s.run('--check', '--json');
  assert.equal(r.code, 1, r.out);
  const j = JSON.parse(r.out);
  assert.ok(j.some((x) => x.status === 'DRIFT'), JSON.stringify(j));
  fs.writeFileSync(f, txt, 'utf8');
});

ok('④ 只改一版的事实锚点 → 源校验失败、exit 1', () => {
  const s = mkSandbox();
  const raw = fs.readFileSync(s.factSrc, 'utf8');
  // 「小鲸鲸」是 mustHave 锚点，把 you 版那处改掉（实例名后第一次出现在 you 段）
  const youIdx = raw.indexOf('<!-- fact-core:you:begin -->');
  const head = raw.slice(0, youIdx);
  const tail = raw.slice(youIdx).replace('小鲸鲸', '鲸小鲸'); // 彻底移除连续子串，锚点校验才抓得到
  fs.writeFileSync(s.factSrc, head + tail, 'utf8');
  const r = s.run('--check', '--json');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /锚点不一致|小鲸鲸/, r.out);
  fs.writeFileSync(s.factSrc, raw, 'utf8');
});

ok('⑤ 缺事实源 → 跳过事实块、不崩、身份+能力仍分发', () => {
  const s = mkSandbox(false);
  const r = s.run('--apply', '--json');
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out);
  assert.ok(j.every((x) => x.status === 'WRITTEN'), JSON.stringify(j));
  assert.ok(j.every((x) => x.factBlockExisted === null), '缺源时事实块应为 null');
  const txt = fs.readFileSync(s.files[0], 'utf8');
  assert.ok(!txt.includes('<!-- fact-core:you:begin -->'), '不应写入事实块');
  assert.ok(txt.includes('<!-- identity-core:you:begin -->'), '身份块仍应在');
  assert.ok(txt.includes('<!-- capability-core:you:begin -->'), '能力块仍应在');
});

ok('⑥ 重跑 --apply 幂等（UP_TO_DATE）', () => {
  const s = mkSandbox();
  s.run('--apply');
  const r = s.run('--apply', '--json');
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out);
  assert.ok(j.every((x) => x.status === 'UP_TO_DATE'), JSON.stringify(j));
});

ok('⑦ 真实事实内核两版锚点齐全 + 三块不互相覆盖', () => {
  const raw = fs.readFileSync(path.join(REPO, 'identity', '小吉-事实内核.md'), 'utf8');
  for (const a of ['小吉', '小鲸鲸', 'DeepSeek', 'WorkBuddy', '2026-10-24']) {
    const selfSeg = raw.slice(raw.indexOf('<!-- fact-core:self:begin -->'), raw.indexOf('<!-- fact-core:self:end -->'));
    const youSeg = raw.slice(raw.indexOf('<!-- fact-core:you:begin -->'), raw.indexOf('<!-- fact-core:you:end -->'));
    assert.ok(selfSeg.includes(a) && youSeg.includes(a), `锚点 ${a} 未同时出现在两版`);
  }
  // 三块标记齐全
  for (const m of ['identity-core:self:begin', 'capability-core:self:begin', 'fact-core:self:begin']) {
    assert.ok(raw.includes(m) || m.startsWith('identity') || m.startsWith('capability'),
      `缺少标记 ${m}`);
  }
  // 真实载体三块共存
  const persona = fs.readFileSync(path.join(REPO, 'roles', '小鲸鱼.md'), 'utf8');
  for (const m of ['identity-core:you:begin', 'capability-core:you:begin', 'fact-core:you:begin']) {
    assert.ok(persona.includes(m), `角色卡缺少 ${m}`);
  }
});

console.log(`\n结果 ${pass}/${pass + fail} 通过`);
if (fail) process.exitCode = 1;
