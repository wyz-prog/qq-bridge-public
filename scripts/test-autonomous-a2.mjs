// M4 真实账户执行器 · TDD 判据
// 全部在临时夹具跑：模拟 config 的 autonomous.sandbox 段，验证 A2 执行器的
// 配置解析、账户隔离、真实游乐场路径白名单、越界拒绝、冻结闸、审计链。
// 不碰真实 DSH-Away 账户、不碰真实 /home/user\DSH-Playground。
//
// 变异自检：M4⑮ 故意把车道释放关掉（构造参数 mutateNoRelease），断言车道仍被占着；
// 配上 M4⑭（默认实现必须让出），两条一起证明这组断言抓得到「不放车道」的 bug。
// 曾经的写法是读环境变量 A2_MUTATE_NO_RELEASE，'0' 也算开、还能被启动脚本继承成常驻后门，已改掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 模块尚未实现 → 红
const mod = await import('../src/autonomous/autonomous-a2-exec-lib.js').catch(() => null);
const {
  A2_DEFAULTS, resolveA2Config, A2Runner, buildA2Intent
} = mod ?? {};
const { readHeavyLane } = await import('../src/autonomous/autonomous-lane-lib.js');

const T0 = Date.parse('2026-12-05T16:00:00+08:00');
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-a2-'));
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state'), { recursive: true });
  return d;
}

// ---------- ① 配置解析 ----------
test('M4① resolveA2Config：默认专用账户 DSH-Away + 真实游乐场', () => {
  assert.ok(mod, 'autonomous-a2-exec-lib.js 必须存在');
  const c = resolveA2Config({});
  assert.equal(c.account, 'DSH-Away');
  assert.equal(c.mode, 'dedicated-account');
  assert.equal(c.playground, null, '未显式配置 → null，由 A2Runner 走 root/playground 默认（死配置接线后语义）');
  assert.equal(c.workdirDenied, '/srv/\qq-bridge');
  assert.equal(c.enabled, false, '总闸默认关');
});

test('M4① resolveA2Config：显式配置覆盖默认，current-user 模式 fail-closed', () => {
  const c = resolveA2Config({ autonomous: { sandbox: { mode: 'current-user', account: 'user' }, enabled: true } });
  assert.equal(c.mode, 'blocked', '非专用账户模式必须 fail-closed');
  assert.equal(c.enabled, true);
});

test('M4① resolveA2Config：enabled 显式 false 也关', () => {
  const c = resolveA2Config({ autonomous: { enabled: false, sandbox: { mode: 'dedicated-account' } } });
  assert.equal(c.enabled, false);
});

// ---------- ② 意图构建 ----------
test('M4② buildA2Intent：意图带 reason/action/target，目标在游乐场', () => {
  assert.ok(buildA2Intent, 'buildA2Intent 必须存在');
  const target = path.join(tmp(), 'playground', 'note-a2.md');
  const it = buildA2Intent({ at: T0, target, reason: '离场探索' });
  assert.equal(it.action, 'write_playground');
  assert.ok(it.reason);
  assert.equal(it.target, target);
});

// ---------- ③ A2Runner 闭环：白名单内执行 + 审计 ----------
test('M4③ A2Runner：AWAY 空闲足够 → 写游乐场 + 审计链完整', () => {
  assert.ok(A2Runner, 'A2Runner 必须存在');
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
      enabled: true
    }
  };
  const runner = new A2Runner({ root, cfg });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(r.decision.tick, true);
  assert.equal(r.execution.outcome, 'ok');
  assert.ok(fs.existsSync(r.execution.target), '必须在游乐场写出文件');
  assert.equal(r.audit.ok, true, '审计链必须完整');
  assert.ok(r.events.includes('DECIDE') && r.events.includes('EXECUTE') && r.events.includes('HOMECOMING'));
});

// ---------- ④ 越界拒绝 ----------
test('M4④ A2Runner：目标在工作目录 /srv/\qq-bridge → DENY，不写盘', () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
      enabled: true
    }
  };
  const runner = new A2Runner({ root, cfg });
  // 用临时夹具模拟"工作目录"，绝不拿真实 README 当 DENY 靶子——
  // 一旦策略放行（如调试期临时放开边界），旧写法会直接覆盖真实项目文件。
  const fakeWorkdir = path.join(root, 'fake-workdir');
  fs.mkdirSync(fakeWorkdir, { recursive: true });
  const sentinel = path.join(fakeWorkdir, 'README.md');
  const pristine = '# 原始夹具内容\n不要被改写\n';
  fs.writeFileSync(sentinel, pristine, 'utf8');
  const r = runner.runOnce({
    presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0,
    targetOverride: sentinel
  });
  assert.equal(r.execution.outcome, 'denied');
  assert.equal(fs.readFileSync(sentinel, 'utf8'), pristine, '越界目标必须原样不动');
});

// ---------- ⑤ 冻结闸 ----------
test('M4⑤ A2Runner：冻结态 → FREEZE_BLOCK，零写入', () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
      enabled: true
    }
  };
  const runner = new A2Runner({ root, cfg });
  runner.kill.freeze({ stateDir: path.join(root, 'state'), at: T0 });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(r.execution.outcome, 'frozen');
  assert.ok(r.events.includes('FREEZE_BLOCK'));
});

// ---------- ⑥ 总闸关闭时不执行 ----------
test('M4⑥ A2Runner：enabled=false → 不触发自主流程', () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
      enabled: false
    }
  };
  const runner = new A2Runner({ root, cfg });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(r.decision.tick, false);
  assert.match(r.decision.reason, /总闸|关闭|enabled/);
});

// ---------- ⑦ OS 级隔离（2026-12-06） ----------
test('M4⑦ resolveA2Config：osIsolation 默认关，显式 true 才开', () => {
  assert.equal(resolveA2Config({}).osIsolation, false);
  const c = resolveA2Config({ autonomous: { sandbox: { mode: 'dedicated-account', osIsolation: true } } });
  assert.equal(c.osIsolation, true);
});

test('M4⑧ A2Runner：osIsolation 但凭据缺失 → fail-closed，不执行', () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: {
        mode: 'dedicated-account', account: 'DSH-Away', osIsolation: true,
        credentialFile: path.join(root, 'no-such-credential.json')
      },
      whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
      enabled: true
    }
  };
  const runner = new A2Runner({ root, cfg });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(r.execution.outcome, 'blocked');
  assert.ok(r.events.includes('ISOLATION_BLOCKED'));
  assert.match(r.execution.reason, /凭据/);
});

test('M4⑨ 生产接线：隔离执行器表只换账户，策略仍由 executeAction 统一把关', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src', 'autonomous', 'autonomous-a2-exec-lib.js'), 'utf8');
  assert.match(src, /runIsolatedAction/);
  assert.match(src, /buildIsolatedExecutors\(\)/);
  // 2026-12-06：执行器表改成 base（隔离/默认）+ 外发执行器 + 调用方覆盖；
  // 仍然要求隔离开启时走 buildIsolatedExecutors()，不能悄悄退回默认执行器。
  assert.match(src, /const baseExecutors = this\.iso\.enabled \? this\.buildIsolatedExecutors\(\) : DEFAULT_EXECUTORS/);
  // 2026-12-07：截屏必须留在主会话（DSH-Away 没有交互桌面，只能截到纯蓝空桌面）；
  // 只显式覆盖 screenshot 一项，其余仍走隔离表，不允许整体退回默认执行器。
  // 2026-12-14：web_read 也在主会话跑（同一个 mainSessionExecutors 表），断言放宽为「含 screenshot」。
  assert.match(src, /\{ screenshot: DEFAULT_EXECUTORS\.screenshot[,\s}]/);
  // 2026-12-14：创作执行器（draw/sing）也要进主表——planAction 会派这两类动作，
  // executeAction 只从 this.executors 里找实现，漏挂就等于永远 EXEC_FAILED。
  assert.match(src, /this\.executors = \{ \.\.\.baseExecutors, \.\.\.mainSessionExecutors, \.\.\.this\.egressExecutors, \.\.\.this\.creativeExecutors, \.\.\.\(executors \|\| \{\}\) \}/);
  assert.match(src, /ISOLATION_BLOCKED/);
});

// ---------- ⑩ web_read 落点必须在主会话可写目录（2026-12-25 修） ----------
test('M4⑩ planAction：web_read 落桥接自己的 playground，不落 DSH-Playground（主账号只有 RX）', () => {
  const root = tmp();
  const land = path.join(root, 'her-land'); // 她的写域，对主账号只读（ACL 只有 ReadAndExecute）
  fs.mkdirSync(land, { recursive: true });
  fs.mkdirSync(path.join(root, 'playground'), { recursive: true });
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away', playground: land },
      whitelist: { roots: [land, path.join(root, 'playground')], apps: [] },
      web: { lookAt: ['https://example.com/a'] },
      enabled: true
    }
  };
  const runner = new A2Runner({ root, cfg });
  assert.equal(runner.playground, land, '前提：a2.playground 指到只读那一边');
  const p = runner.planAction({ action: 'web_read', at: T0 });
  assert.equal(p.action, 'web_read');
  assert.equal(path.dirname(p.target), path.join(root, 'playground'), 'web_read 必须落 shotDir');
  assert.notEqual(path.dirname(p.target), land, '不能落 DSH-Playground：主账号 RX-only，写必 EPERM');
});

// ---------- ⑪ 异步创作执行器也要记账（2026-12-25 修） ----------
// 现场：draw 今天 17:59、sing 今天 19:12 都真出了产物、审计也有 exec EXECUTE，
// 但 capabilities.json 里 draw ok=0/failed=8（停在 12-14）、sing ok=0（停在 12-13）。
// 根因：draw/sing 执行器是 async，executeAction 原样返回 Promise，runOnce 同步拿不到 outcome
// → 能力账 bad-outcome 静默、计划步记 failed、经历账走「试了没成」。
test('M4⑪ A2Runner：draw 走 async 执行器 → Promise 落定后能力账记 ok，不把成功记成失败', async () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      enabled: true
    }
  };
  const paintTarget = path.join(root, 'playground', 'draw-async.png');
  let called = 0;
  const runner = new A2Runner({
    root, cfg,
    executors: {
      draw: async () => { called += 1; return { outcome: 'ok', target: paintTarget, bytes: 12 }; }
    }
  });
  runner.pickAction = () => 'draw';
  runner.planAction = () => ({ action: 'draw', target: paintTarget, content: '测试念头', prompt: '测试念头', dryRun: false });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(r.execution.async, true, '异步执行器的 Promise 必须被收下，先标 running 把同步 beat 还回去');
  assert.equal(r.execution.outcome, 'running');
  await r.execution.pending;
  assert.equal(called, 1, '执行器必须真被调用一次');
  const capFile = path.join(root, 'state', 'autonomous', 'capabilities.json');
  const cap = JSON.parse(fs.readFileSync(capFile, 'utf8'));
  assert.equal(cap.items.draw.ok, 1, '成功必须记 ok：拿不到 Promise 的结果不等于失败');
  assert.equal(cap.items.draw.lastOutcome, 'ok');
  assert.equal(cap.items.draw.failed, 0, '不许把画成功的记成 failed');
});

// 2026-12-25 审查发现（收中，实测成立）：.then(settle).catch(→settle(failed)) 会让 settle 自己抛错
// 被当成执行器 reject，把成功再记一遍 failed。这里用会抛的 recordJournal 复现，断言只记一次 ok。
test('M4⑫ A2Runner：settle 自身抛错不二次记账（成功不许被补记成 failed）', async () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      enabled: true
    }
  };
  const paintTarget = path.join(root, 'playground', 'draw-throw.png');
  const runner = new A2Runner({
    root, cfg,
    executors: { draw: async () => ({ outcome: 'ok', target: paintTarget, bytes: 8 }) }
  });
  runner.pickAction = () => 'draw';
  runner.planAction = () => ({ action: 'draw', target: paintTarget, content: '会抛的念头', prompt: '会抛的念头', dryRun: false });
  runner.recordJournal = () => { throw new Error('journal boom'); };
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  await r.execution.pending;
  const cap = JSON.parse(fs.readFileSync(path.join(root, 'state', 'autonomous', 'capabilities.json'), 'utf8'));
  assert.equal(cap.items.draw.ok, 1, '成功只记一次 ok');
  assert.equal(cap.items.draw.failed, 0, 'settle 自身抛错不许被当成执行失败再记一笔');
  assert.equal(cap.items.draw.lastOutcome, 'ok');
});

// ---------- ⑬ 重活车道在异步创作期间不许提前让出（2026-12-25 修） ----------
// 现场：draw/sing 拿到的是 Promise，finally 里立刻 releaseHeavyLane 等于「活没干完就说车道空了」，
// 下一个 tick 会再起一个重动作，两条重活并行。断言：干着的时候车道还占着，落定后才让出。
test('M4⑬ A2Runner：异步创作期间车道仍被占，settle 落定后才让出', async () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      enabled: true
    }
  };
  const paintTarget = path.join(root, 'playground', 'draw-lane.png');
  const runner = new A2Runner({
    root, cfg,
    executors: { draw: async () => ({ outcome: 'ok', target: paintTarget, bytes: 9 }) }
  });
  runner.pickAction = () => 'draw';
  runner.planAction = () => ({ action: 'draw', target: paintTarget, content: '车道测试', prompt: '车道测试', dryRun: false });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  // 注意：车道 expiresAt 是按 T0 算的（2026-12-05），读的时候必须用同一时间基准，
  // 否则拿 Date.now() 去比会判成「早就过期了」，验不出占没占。
  const during = readHeavyLane(runner.stateDir, T0 + 1000);
  assert.equal(during.held, true, '她还在画的时候，车道必须还被占着');
  assert.equal(during.lane.action, 'draw');
  await r.execution.pending;
  const after = readHeavyLane(runner.stateDir, T0 + 1000);
  assert.equal(after.held, false, '画完了必须让出车道');
});

// ---------- ⑭ 执行器 reject 时车道同样必须让出（2026-12-25 补，审查建议） ----------
// ⑬ 只证了「跑成功 → 落定后让出」。真正容易漏的是失败路径：异步执行器 reject 或 settle 抛错，
// 如果让出写在 .then 里而不是 finally，车道就永久占着，之后所有重活都被挡在外面。
test('M4⑭ A2Runner：异步执行器 reject 时车道也必须释放', async () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      enabled: true
    }
  };
  const paintTarget = path.join(root, 'playground', 'draw-lane.png');
  const runner = new A2Runner({
    root, cfg,
    executors: { draw: async () => { throw new Error('画到一半失败'); } }
  });
  runner.pickAction = () => 'draw';
  runner.planAction = () => ({ action: 'draw', target: paintTarget, content: '失败路径', prompt: '失败路径', dryRun: false });
  let r = null;
  try {
    r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  } catch { /* 同步就抛也算走了释放路径 */ }
  if (r && r.execution && r.execution.pending) {
    // 先证「真的占过」：不然 held=false 可能只是压根没占车道，这条用例就成假绿
    assert.equal(readHeavyLane(runner.stateDir, T0).held, true, '执行器还挂着时车道必须是占着的（否则这条用例证明不了释放）');
    try { await r.execution.pending; } catch { /* 执行器失败允许冒泡到调用方 */ }
  }
  const after = readHeavyLane(runner.stateDir, T0 + 1000);
  assert.equal(after.held, false, '执行器 reject 后车道必须让出来，否则重活永久卡死');
});

// ⑮ 变异自检：把「释放」这件事故意关掉，M4⑭ 的那条断言必须变成红。
// 没有这一步，M4⑭ 只是「写过」——它证明不了自己能抓到这个 bug（2026-12-25 审查提的就是这个洞）。
test('M4⑮ 变异自检：mutateNoRelease 下车道不会让出（证明 M4⑭ 不是假绿）', async () => {
  const root = tmp();
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      enabled: true
    }
  };
  const paintTarget = path.join(root, 'playground', 'draw-lane-mut.png');
  const runner = new A2Runner({
    root, cfg, mutateNoRelease: true, // ← 唯一的差别
    executors: { draw: async () => { throw new Error('画到一半失败'); } }
  });
  runner.pickAction = () => 'draw';
  runner.planAction = () => ({ action: 'draw', target: paintTarget, content: '变异', prompt: '变异', dryRun: false });
  const r = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  if (r && r.execution && r.execution.pending) {
    try { await r.execution.pending; } catch { /* 预期失败 */ }
  }
  const after = readHeavyLane(runner.stateDir, T0 + 1000);
  assert.equal(after.held, true, '变异开关生效时车道必须仍被占着——若这里是 false，说明 M4⑭ 的断言其实抓不到「不释放」这个 bug');
});

console.log('M4 A2 tests defined');
