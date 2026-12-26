// 真实动作判据（2026-12-06）：动作名不再只是标签。
// TDD 先红：此前 executeAction 无论 action 是什么都只写一张 markdown 便签，
// 她实际只能「写便签」。本文件钉住四件事：
//   ① 白名单只放真有执行器的动作（ocr 无执行器 → 不进白名单，fail-closed）；
//   ② executeAction 按 action 真分派，且不再偷写便签；
//   ③ list_windows / read_file 是安静动作（不抢窗口鼠标），在场可做；screenshot 仍侵入；
//   ④ 动作轮转由配置决定，默认只写便签（测试环境不外溢真截图）。
// 全部在临时夹具跑，真实 PowerShell 用 runPs 桩替代，绝不真截屏/真枚举。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const policy = await import('../src/autonomous/autonomous-policy-lib.js');
const exec = await import('../src/autonomous/autonomous-exec-lib.js');
const intentLib = await import('../src/autonomous/autonomous-intent-lib.js');
const a2Lib = await import('../src/autonomous/autonomous-a2-exec-lib.js');
const bridge = await import('../src/runtime/runtime-event-bridge.mjs');
const auditLib = await import('../src/autonomous/autonomous-audit-lib.js');
const killLib = await import('../src/autonomous/autonomous-kill-lib.js');

const { actionIntrusiveness, policyAllowsPresence, resolvePolicyConfig } = policy;
const { executeAction, renderWindowsNote } = exec;
const { chooseAction, hashIndex, resolveIntentConfig } = intentLib;
const { A2Runner } = a2Lib;
const { readAudit } = auditLib;
const { createKillSwitch } = killLib;

const T0 = Date.parse('2026-12-06T19:00:00+08:00');

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-real-'));
  fs.mkdirSync(path.join(d, 'playground'), { recursive: true });
  fs.mkdirSync(path.join(d, 'state'), { recursive: true });
  return d;
}
function pg(root) { return path.join(root, 'playground'); }
function cfgFor(root, extra = {}) {
  return {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away', workdirDenied: root },
      whitelist: { roots: [pg(root)], apps: [] },
      enabled: true,
      ...extra
    }
  };
}
function runCtx(root, extra = {}) {
  return {
    cfg: resolvePolicyConfig(cfgFor(root)),
    stateDir: path.join(root, 'state'),
    kill: createKillSwitch(),
    at: T0,
    ...extra
  };
}

// ---------- ① 动作分级：新增的只读动作属于安静档 ----------
test('RA① 动作分级：list_windows/read_file/screenshot 安静，ocr/open_app 侵入', () => {
  assert.equal(actionIntrusiveness('list_windows'), 'quiet');
  assert.equal(actionIntrusiveness('read_file'), 'quiet');
  assert.equal(actionIntrusiveness('write_playground'), 'quiet');
  assert.equal(actionIntrusiveness('screenshot'), 'quiet', '2026-12-14：截图归安静档');
  assert.equal(actionIntrusiveness('ocr'), 'intrusive');
  assert.equal(actionIntrusiveness('open_app'), 'intrusive');
  assert.equal(policyAllowsPresence('PRESENT', 'list_windows'), true, '不抢窗口鼠标，在场可读');
  assert.equal(policyAllowsPresence('PRESENT', 'read_file'), true);
  assert.equal(policyAllowsPresence('PRESENT', 'screenshot'), true, '2026-12-14：看桌面不抢焦点，在场也允许');
});

// ---------- ② 白名单只放有真实执行器的动作 ----------
test('RA② 白名单含真实动作；ocr 无执行器 → 不进白名单', () => {
  const cfg = resolvePolicyConfig(cfgFor(tmp()));
  for (const a of ['write_playground', 'screenshot', 'list_windows', 'read_file', 'open_app']) {
    assert.ok(cfg.allowedActions.includes(a), `${a} 应允许`);
  }
  assert.ok(!cfg.allowedActions.includes('ocr'), 'ocr 没有真实执行器前不得进白名单');
});

// ---------- ③ 分派：注入执行器，不再偷写便签 ----------
test('RA③ executeAction 按 action 分派真实执行器，不再偷写便签', () => {
  const root = tmp();
  const target = path.join(pg(root), 'shot.png');
  const calls = [];
  const executors = {
    screenshot: ({ target: t }) => {
      calls.push(t);
      fs.writeFileSync(t, 'PNGDATA');
      return { target: t, meta: { bytes: 7 } };
    }
  };
  const r = executeAction({
    intent: { action: 'screenshot', target, reason: '看一眼屏幕' },
    executors,
    ...runCtx(root)
  });
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  assert.equal(r.action, 'screenshot');
  assert.deepEqual(calls, [target], '真执行器被调用一次');
  assert.ok(fs.existsSync(target));
  assert.equal(fs.existsSync(path.join(pg(root), `note-${T0}.md`)), false, '不得偷偷写便签冒充截屏');
  const rows = readAudit(path.join(root, 'state'));
  assert.ok(rows.some((x) => x.event === 'EXECUTE' && x.detail.action === 'screenshot'), '审计记真实 action');
});

// ---------- ④ 默认 list_windows 执行器：真读给数据 → 落成可读笔记 ----------
test('RA④ 默认 list_windows 执行器把窗口清单落成笔记', () => {
  const root = tmp();
  const target = path.join(pg(root), 'windows.md');
  const r = executeAction({
    intent: { action: 'list_windows', target, reason: '看看电脑上开着什么' },
    ...runCtx(root),
    runPs: () => JSON.stringify([{ title: '记事本', proc: 'notepad', pid: 7 }])
  });
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  assert.equal(r.meta.windows, 1);
  const md = fs.readFileSync(target, 'utf8');
  assert.match(md, /记事本/);
  assert.match(md, /notepad/);
  assert.match(renderWindowsNote([{ title: 'A', proc: 'p', pid: 1 }], T0), /可见窗口/);
});

// ---------- ⑤ 默认 screenshot 执行器：截图落盘并回报尺寸 ----------
test('RA⑤ 默认 screenshot 执行器：产物落 playground，回报尺寸', () => {
  const root = tmp();
  const target = path.join(pg(root), 'shot.png');
  const r = executeAction({
    intent: { action: 'screenshot', target, reason: '看一眼屏幕' },
    ...runCtx(root),
    runPs: () => { fs.writeFileSync(target, 'PNGDATA'); return '1920x1080'; }
  });
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  assert.equal(r.meta.screen, '1920x1080');
  assert.ok(fs.statSync(target).size > 0);
});

// ---------- ⑥ read_file：读得到就在正文里，读不到就失败 ----------
test('RA⑥ read_file 读白名单内文件；不存在 → failed + EXEC_FAILED', () => {
  const root = tmp();
  const f = path.join(pg(root), 'note-old.md');
  fs.writeFileSync(f, '旧笔记正文', 'utf8');
  const ok = executeAction({ intent: { action: 'read_file', target: f, reason: '翻旧笔记' }, ...runCtx(root) });
  assert.equal(ok.outcome, 'ok', JSON.stringify(ok));
  assert.equal(ok.body, '旧笔记正文');

  const missing = path.join(pg(root), 'nope.md');
  const bad = executeAction({ intent: { action: 'read_file', target: missing, reason: '翻旧笔记' }, ...runCtx(root) });
  assert.equal(bad.outcome, 'failed');
  const rows = readAudit(path.join(root, 'state'));
  assert.ok(rows.some((x) => x.event === 'EXEC_FAILED' && x.detail.action === 'read_file'));
});

// ---------- ⑦ 越界：read_file 不得读白名单外 ----------
// 2026-12-23 修（CI 在 Linux 上红了一次的真根因）：原来写死 'C:\\Windows\\win.ini'。
// 在 Linux 上那不是绝对路径（没有前导 /），保护逻辑先按「目标为相对路径」拒了，
// reason 不再是「越界|白名单」，断言就挂 —— 这不是功能坏了，是测试自己绑死了 Windows。
// 现在用「当前盘/根 的根目录」拼一个项目外的绝对路径：Windows 上是 /srv/__outside_whitelist__\win.ini，
// Linux 上是 /__outside_whitelist__/win.ini，两边都满足「绝对 + 不在白名单」，断言才能验真东西。
const outsideRoot = path.parse(process.cwd()).root;
const outsideTarget = path.join(outsideRoot, '__outside_whitelist__', 'win.ini');
test('RA⑦ read_file 越界（项目外绝对路径）→ denied，不读', () => {
  const root = tmp();
  const r = executeAction({
    intent: { action: 'read_file', target: outsideTarget, reason: 'x' },
    ...runCtx(root)
  });
  assert.equal(r.outcome, 'denied');
  assert.match(r.reason, /越界|白名单/);
  const rows = readAudit(path.join(root, 'state'));
  assert.ok(rows.some((x) => x.event === 'DENY'));
});

// ---------- ⑧ 在场闸门：安静动作（含看桌面）放行，抢窗口的动作拒 ----------
test('RA⑧ 在场：list_windows 与 screenshot 可做，open_app 被拒并留 DENY', () => {
  const root = tmp();
  const target = path.join(pg(root), 'windows.md');
  const ok = executeAction({
    intent: { action: 'list_windows', target, reason: '看看窗口' },
    presence: { state: 'PRESENT' },
    ...runCtx(root),
    runPs: () => JSON.stringify([{ title: 'T', proc: 'p', pid: 1 }])
  });
  assert.equal(ok.outcome, 'ok', '安静动作在场可做');

  const shot = path.join(pg(root), 'shot.png');
  let shotHit = 0;
  const peek = executeAction({
    intent: { action: 'screenshot', target: shot, reason: '看一眼桌面' },
    presence: { state: 'PRESENT' },
    ...runCtx(root),
    executors: { screenshot: ({ target: t }) => { shotHit++; fs.writeFileSync(t, 'PNG'); return { target: t, meta: { bytes: 3 } }; } }
  });
  assert.equal(peek.outcome, 'ok', '2026-12-14：看桌面归安静档，在场也允许');
  assert.equal(shotHit, 1, '看桌面真拍了');

  const denied = executeAction({
    intent: { action: 'open_app', target: 'notepad.exe', reason: '开个程序' },
    presence: { state: 'PRESENT' },
    ...runCtx(root)
  });
  assert.equal(denied.outcome, 'denied');
  assert.match(denied.reason, /在场不可执行侵入动作/);
});

// ---------- ⑨ 动作轮转：确定性 + 兜底 ----------
test('RA⑨ chooseAction 同一时刻可复算，空池兜底 write_playground', () => {
  assert.equal(chooseAction({ actions: ['a', 'b', 'c'], at: T0 }), chooseAction({ actions: ['a', 'b', 'c'], at: T0 }));
  assert.equal(chooseAction({ actions: [], at: T0 }), 'write_playground');
  assert.ok(['a', 'b', 'c'].includes(chooseAction({ actions: ['a', 'b', 'c'], at: T0 + 1 })));
  assert.equal(hashIndex(1, T0), 0, '单元素池永远 0');
  const c = resolveIntentConfig({});
  assert.deepEqual(c.quietActions, ['write_playground'], '默认不外溢真实动作');
  assert.deepEqual(c.deepActions, ['write_playground']);
});

// ---------- ⑩ A2Runner：quiet 池按配置真派活 ----------
test('RA⑩ A2Runner 在场按 quietActions 派 list_windows（注入执行器）', () => {
  const root = tmp();
  const cfg = cfgFor(root, { beat: { quietActions: ['list_windows'], deepActions: ['screenshot'] } });
  let hit = 0;
  const runner = new A2Runner({
    root,
    cfg,
    executors: { list_windows: ({ target }) => { hit++; fs.writeFileSync(target, '# 窗口\n'); return { target, meta: { windows: 0 } }; } }
  });
  const out = runner.runOnce({ presence: { state: 'PRESENT', idleMs: 0 }, at: T0 });
  assert.equal(out.execution.outcome, 'ok', JSON.stringify(out.execution));
  assert.equal(out.execution.action, 'list_windows');
  assert.equal(hit, 1);
});

// ---------- ⑪ A2Runner：deep 池只在离场生效 ----------
test('RA⑪ A2Runner 离场按 deepActions 派 screenshot，在场不用 deep 池', () => {
  const root = tmp();
  const cfg = cfgFor(root, { beat: { quietActions: ['write_playground'], deepActions: ['screenshot'] } });
  let hit = 0;
  const runner = new A2Runner({
    root,
    cfg,
    executors: { screenshot: ({ target }) => { hit++; fs.writeFileSync(target, 'PNGDATA'); return { target, meta: { bytes: 7 } }; } }
  });
  const away = runner.runOnce({ presence: { state: 'AWAY', idleMs: 30 * 60000 }, at: T0 });
  assert.equal(away.execution.action, 'screenshot');
  assert.equal(hit, 1);

  const present = runner.runOnce({ presence: { state: 'PRESENT', idleMs: 0 }, at: T0 + 30 * 60000 });
  assert.equal(present.execution.action, 'write_playground', '在场不碰 deep 池');
});

// ---------- ⑫ 默认池：不配 beat → 只写便签（老行为不破） ----------
test('RA⑫ 默认配置 A2Runner 仍只写便签', () => {
  const root = tmp();
  const runner = new A2Runner({ root, cfg: cfgFor(root) });
  const out = runner.runOnce({ presence: { state: 'PRESENT', idleMs: 0 }, at: T0 });
  assert.equal(out.execution.outcome, 'ok', JSON.stringify(out.execution));
  assert.equal(out.execution.action, 'write_playground');
  assert.ok(fs.existsSync(out.execution.target));
});

// ---------- ⑬ 运行态人话映射：新动作也能被看见 ----------
test('RA⑬ 新动作有人话映射，未知仍 fail-closed', () => {
  assert.equal(bridge.auditActionToText('list_windows'), '看了一眼电脑上开着什么窗口');
  assert.equal(bridge.auditActionToText('read_file'), '翻了翻自己之前的笔记');
  assert.equal(bridge.auditActionToText('unknown_action'), '');
});

// ---------- ⑭ quiet 池含 screenshot（2026-12-14 起合法）→ 在场照派看桌面 ----------
test('RA⑭ 在场 quiet 池含 screenshot → 派发看桌面，不兜底写便签', () => {
  const root = tmp();
  const cfg = cfgFor(root, { beat: { quietActions: ['screenshot'], deepActions: ['screenshot'] } });
  let hit = 0;
  const runner = new A2Runner({
    root,
    cfg,
    executors: { screenshot: ({ target }) => { hit++; fs.writeFileSync(target, 'PNG'); return { target }; } }
  });
  const out = runner.runOnce({ presence: { state: 'PRESENT', idleMs: 0 }, at: T0 });
  assert.equal(out.execution.action, 'screenshot', '在场也能看桌面');
  assert.equal(hit, 1, '看桌面执行器被调用一次');
});
