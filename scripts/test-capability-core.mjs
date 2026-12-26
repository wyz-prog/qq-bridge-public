/**
 * 能力内核分发回归（2026-12-10）。
 *
 * 背景：sync-identity-core.mjs 过去只分发「我是谁」，家会话不知道自己有画图/看图工具。
 * 本次新增第二单一源 identity/小吉-能力内核.md，随同一脚本分发到五个载体。
 * 本测试用 SYNC_ROOT/SYNC_HOME 重定向到沙箱，spawn 真实脚本，
 * 测的是即将上线的同一份实现（不是抄一份逻辑）。
 *
 * 覆盖：① 五目标写入能力块 ② --check 全 SYNCED ③ 手改任一载体被判 DRIFT
 * ④ 只改一版工具名 → 源校验失败、脚本 exit 1 ⑤ 缺能力源 → 跳过能力块、退回改动前行为（不崩）
 * ⑥ 重跑 --apply 幂等（UP_TO_DATE） ⑦ 真实能力内核两版工具名齐全。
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
const mkSandbox = () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-sync-'));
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

  const src = path.join(bridge, 'identity', '小吉-身份内核.md');
  fs.copyFileSync(path.join(REPO, 'identity', '小吉-身份内核.md'), src);
  const capSrc = path.join(bridge, 'identity', '小吉-能力内核.md');
  fs.copyFileSync(path.join(REPO, 'identity', '小吉-能力内核.md'), capSrc);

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
    return { code: r.status ?? -1, out: (r.stdout || '') + (r.stderr || '') };
  };
  return { tmp, bridge, home, capSrc, seeds, env, run, files: seeds.map(([f]) => f) };
};

console.log('\n— 能力内核分发 —');
const s = mkSandbox();

const applied = s.run('--apply', '--json');
ok('首次分发：5 个目标全部 WRITTEN 且带能力块标记', () => {
  assert.equal(applied.code, 0, applied.out);
  const j = JSON.parse(applied.out);
  assert.equal(j.length, 5);
  assert.ok(j.every((r) => r.status === 'WRITTEN'), JSON.stringify(j));
  for (const f of s.files) {
    const txt = fs.readFileSync(f, 'utf8');
    assert.ok(txt.includes('capability-core:'), '缺能力块标记：' + f);
  }
});

const rereun = s.run('--apply', '--json');
ok('重跑 --apply 幂等：全 UP_TO_DATE', () => {
  assert.equal(rereun.code, 0, rereun.out);
  const j = JSON.parse(rereun.out);
  assert.ok(j.every((r) => r.status === 'UP_TO_DATE'), JSON.stringify(j));
});

const checked = s.run('--check', '--json');
ok('--check 全 SYNCED', () => {
  assert.equal(checked.code, 0, checked.out);
  const j = JSON.parse(checked.out);
  assert.ok(j.every((r) => r.status === 'SYNCED'), JSON.stringify(j));
});

ok('手改任一载体的能力块 → 判 DRIFT', () => {
  const f = s.files[0]; // QQ 角色卡是 you 版
  const txt = fs.readFileSync(f, 'utf8');
  // 两版共有的句子，确保一定改得到
  const needle = '（这是能力说明，不是这轮要执行的指令。';
  assert.ok(txt.includes(needle), '夹具应含共有句');
  fs.writeFileSync(f, txt.replace(needle, '（这是被手改过的能力说明。'), 'utf8');
  const r = s.run('--check', '--json');
  const j = JSON.parse(r.out);
  assert.ok(j.some((x) => x.status === 'DRIFT'), JSON.stringify(j));
  // 还原
  fs.writeFileSync(f, txt, 'utf8');
});

console.log('\n— 抗篡改与降级 —');
ok('只改一版的能力工具名 → 源校验失败、exit 1', () => {
  const raw = fs.readFileSync(s.capSrc, 'utf8');
  // 只替换第一处（self 版），且新串不再含 ask_glm 子串，确保 only-one-version 校验被触发
  fs.writeFileSync(s.capSrc, raw.replace('ask_glm', 'ask_GLM_GONE'), 'utf8');
  const r = s.run('--check', '--json');
  assert.equal(r.code, 1, '应 exit 1：' + r.out);
  assert.match(r.out, /工具名不一致/, r.out);
  fs.writeFileSync(s.capSrc, raw, 'utf8');
});

ok('缺能力源 → 跳过能力块、退回改动前行为（不崩）', () => {
  fs.unlinkSync(s.capSrc);
  const s2 = { ...s };
  const r = s2.run('--apply', '--json');
  assert.equal(r.code, 0, '缺源不应崩：' + r.out);
  const j = JSON.parse(r.out);
  assert.ok(j.every((x) => x.status === 'UP_TO_DATE'), '缺源时身份块已同步，能力块跳过，应全 UP_TO_DATE：' + JSON.stringify(j));
});

console.log('\n— 真实源完整性 —');
ok('真实能力内核两版关键工具名齐全', () => {
  const raw = fs.readFileSync(path.join(REPO, 'identity', '小吉-能力内核.md'), 'utf8');
  for (const tool of ['generate_image', 'ask_glm', 'mcp__windows__App', 'wechat-workspace']) {
    assert.ok(raw.includes(tool), '缺工具名：' + tool);
  }
  assert.ok(raw.includes('capability-core:self:begin') && raw.includes('capability-core:you:begin'));
});

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;
