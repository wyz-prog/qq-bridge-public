// 真实输入判定判据：让 --loop 从写死 AWAY 变成真读本机输入/锁屏/桥回合。
// 先红：模块不存在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ok ${name}`); }
  catch (e) { fail++; console.log(`  not ok ${name}\n    ${String(e.message).slice(0, 240)}`); }
}

const mod = await import('../src/autonomous/autonomous-presence-input-lib.js').catch(() => null);

await test('P1① 模块导出核心 API', () => {
  assert.ok(mod, '模块存在');
  for (const k of ['collectPresenceSignals', 'classifyPresenceWithInput', 'registerPresenceHeartbeat', 'PRESENCE_INPUT_DEFAULTS']) {
    assert.ok(mod[k] !== undefined, `导出 ${k}`);
  }
});

await test('P2① 真实信号采集：三路信号合成一份 signals', async () => {
  const at = 1_000_000;
  const deps = {
    readWindowsInput: () => ({ ok: true, lastInputAt: at - 25 * 60_000, locked: false, source: 'GetLastInputInfo' }),
    readBridgeRound: () => ({ ok: true, gapMin: 26, roundActive: false, source: 'busySnapshot' }),
    now: () => at,
  };
  const r = await mod.collectPresenceSignals({ cfg: {}, deps, at });
  assert.equal(r.signals.lastInputAt, at - 25 * 60_000);
  assert.equal(r.signals.locked, false);
  assert.equal(r.signals.roundActive, false);
  assert.equal(r.signals.busyGapMin, 26);
  assert.ok(r.sources.includes('输入'), '来源含输入');
  assert.ok(r.sources.includes('桥日志'), '来源含桥日志');
});

await test('P2② Windows 信号失败降级：不污染其它信号', async () => {
  const at = 1_000_000;
  const deps = {
    readWindowsInput: () => ({ ok: false, error: 'python missing' }),
    readBridgeRound: () => ({ ok: true, gapMin: 3, roundActive: false, source: 'busySnapshot' }),
    now: () => at,
  };
  const r = await mod.collectPresenceSignals({ cfg: {}, deps, at });
  assert.equal(r.signals.lastInputAt, null, '输入信号缺失不伪造');
  assert.equal(r.signals.busyGapMin, 3, '桥日志信号照常');
});

await test('P2③ 回合在途 + 键鼠空闲 2h → 仍判 AWAY（机器忙 ≠ 人在）', async () => {
  const at = 1_000_000;
  const deps = {
    readWindowsInput: () => ({ ok: true, lastInputAt: at - 120 * 60_000, locked: true, source: 'GetLastInputInfo' }),
    readBridgeRound: () => ({ ok: true, gapMin: 0.5, roundActive: true, source: 'busySnapshot' }),
    now: () => at,
  };
  const r = await mod.collectPresenceSignals({ cfg: {}, deps, at });
  assert.equal(r.signals.roundActive, true);
  const p = mod.classifyPresenceWithInput({ signals: r.signals, cfg: {}, at });
  assert.equal(p.state, 'AWAY', 'QQ 有消息不代表人在电脑前（2026-12-07 用户指出）');
});

await test('P2④ 回合在途 + 刚有输入 → PRESENT（防误触发）', async () => {
  const at = 1_000_000;
  const deps = {
    readWindowsInput: () => ({ ok: true, lastInputAt: at - 5_000, locked: false, source: 'GetLastInputInfo' }),
    readBridgeRound: () => ({ ok: true, gapMin: 0.1, roundActive: true, source: 'busySnapshot' }),
    now: () => at,
  };
  const r = await mod.collectPresenceSignals({ cfg: {}, deps, at });
  const p = mod.classifyPresenceWithInput({ signals: r.signals, cfg: {}, at });
  assert.equal(p.state, 'PRESENT', '人还在敲键鼠，不判离开');
});

await test('P3① 真实空闲 25min → AWAY', () => {
  const at = 1_000_000;
  const cfg = { autonomous: { presence: { awayMs: 20 * 60_000, suspectMs: 3 * 60_000 } } };
  const r = mod.classifyPresenceWithInput({
    signals: { lastInputAt: at - 25 * 60_000, locked: false, roundActive: false, busyGapMin: null },
    cfg, at,
  });
  assert.equal(r.state, 'AWAY');
  assert.match(r.why, /确认离开/);
});

await test('P3② 信号全缺 → 保守 PRESENT', () => {
  const at = 1_000_000;
  const r = mod.classifyPresenceWithInput({ signals: {}, cfg: {}, at });
  assert.equal(r.state, 'PRESENT');
  assert.match(r.why, /信号不足/);
});

await test('P3③ 从 AWAY 回来 → RETURNED 归位窗口', () => {
  const at = 1_000_000;
  const cfg = { autonomous: { presence: { awayMs: 20 * 60_000, returnGraceMs: 5000 } } };
  const r = mod.classifyPresenceWithInput({
    signals: { lastInputAt: at - 1000, locked: false, roundActive: false, busyGapMin: null },
    prev: { state: 'AWAY', since: at - 30 * 60_000, why: '之前离开' },
    cfg, at,
  });
  assert.equal(r.state, 'RETURNED');
});

await test('P4① 心跳状态持久化：prev 跨心跳保留，RETURNED 窗口有效', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'presence-state-'));
  const file = path.join(d, 'presence.json');
  const at = 1_000_000;
  const prev = { state: 'AWAY', since: at - 30 * 60_000, why: '之前离开' };
  const r = mod.registerPresenceHeartbeat({ file, prev, at, signals: { lastInputAt: at - 1000, locked: false, roundActive: false }, cfg: {} });
  assert.equal(r.state, 'RETURNED');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.state, 'RETURNED');
  assert.equal(disk.since, at, '状态写入磁盘供下个心跳读');
});

await test('P4② dry-run 零写盘', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'presence-dry-'));
  const file = path.join(d, 'presence.json');
  const r = mod.registerPresenceHeartbeat({ file, prev: null, at: 1, signals: { lastInputAt: 1 - 25 * 60_000 }, cfg: {}, dry: true });
  assert.equal(r.state, 'AWAY');
  assert.equal(fs.existsSync(file), false, 'dry 不写状态文件');
});

await test('P5① CLI 真实判定：--loop 不再写死 AWAY', () => {
  const cli = fs.readFileSync(path.join(ROOT, 'scripts/autonomous-scheduler.mjs'), 'utf8');
  assert.match(cli, /presenceForHeartbeat|collectPresenceSignals|classifyPresenceWithInput/, 'CLI 接真实信号');
  assert.match(cli, /presenceForHeartbeat|registerPresenceHeartbeat/, 'CLI 持久化状态');
  assert.doesNotMatch(cli, /forceAway \? 'AWAY' : \(cfg\?\.autonomous\?\.scheduler\?\.presence \?\? 'AWAY'\)/, '写死 AWAY 的旧行已移除');
});

await test('P5② CLI 保留 --away 强制测试口', () => {
  const cli = fs.readFileSync(path.join(ROOT, 'scripts/autonomous-scheduler.mjs'), 'utf8');
  assert.match(cli, /--away/, '保留强制 AWAY');
});

await test('P5③ --away 强制推演禁止真写审计', () => {
  const cli = fs.readFileSync(path.join(ROOT, 'scripts/autonomous-scheduler.mjs'), 'utf8');
  assert.match(cli, /pv\.forced/, '识别强制标记');
  assert.match(cli, /强制推演.*不写盘|不写盘.*强制/, '强制口明确不写盘');
  // 强制判断必须在 dry 判断之前，否则假信号会绕过红线
  const forcedAt = cli.indexOf('if (pv.forced)');
  const dryAt = cli.indexOf('if (dry)');
  assert.ok(forcedAt > -1 && dryAt > -1 && forcedAt < dryAt, '强制红线在 dry 判断之前');
});

console.log(`\n结果：${pass}/${pass + fail} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
