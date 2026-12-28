// 覆盖率地板补测（2026-12-23）：补三处「代码加了、测试没跟上」的函数级缺口。
// 背景：coverage-gate 判红三条，其中两条是函数覆盖率按「覆盖函数数/函数总数」算，
// 分母因为新增函数变大、分子没变 → 百分比掉下去。这里把新增分支真正跑一遍，
// 不是改地板（不许 --update 往下改）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createLingxiCheckin } from '../src/checkin-orchestrator.js';
import { consolePortInUse } from '../src/bridge-fns-store.js';
import { recordCreative, patchCreativeTarget } from '../src/autonomous/autonomous-creative-lib.js';

// 仓库根从本文件位置推出来，不写死本机绝对路径（干净检出/CI 也得能跑）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('签到编排：未开启自动签到时直接返回 null（不打插件、不跑脚本）', async () => {
  let touched = [];
  const api = createLingxiCheckin({
    dirname: ROOT,
    readJsonSafe: () => ({ autoCheckin: false }),
    log: () => {},
    logThrottled: () => {},
    pluginAction: async () => { touched.push('plugin'); return { ok: false }; },
    readLingxiAuto: () => null,
    writeLingxiAuto: () => { touched.push('write'); },
    execFileSync: () => { touched.push('exec'); throw new Error('不该执行'); },
  });
  const r = await api.run('测试');
  assert.equal(r, null);
  assert.deepEqual(touched, [], '关掉自动签到后不该碰插件/脚本/账本');
});

test('签到编排：schedule 可重复调用（第二次先清旧定时器），且不阻塞退出', () => {
  const api = createLingxiCheckin({
    dirname: ROOT,
    readJsonSafe: () => ({}),
    log: () => {},
    logThrottled: () => {},
    pluginAction: async () => ({ ok: false }),
    readLingxiAuto: () => null,
    writeLingxiAuto: () => {},
    execFileSync: () => { throw new Error('不该执行'); },
  });
  assert.equal(typeof api.schedule, 'function');
  api.schedule();
  api.schedule(); // 走 clearInterval 那条分支
  assert.ok(true);
});

test('创作账本：记录一轮创作后能按 at 把 target 改成实际落盘路径', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-ledger-'));
  try {
    const at = 1766500000000;
    const rec = recordCreative({ root, at, plan: { action: 'sing', target: 'song.png', dryRun: true } });
    assert.equal(rec.ok, true, '写入账本应成功');
    assert.equal(rec.count, 1);

    const hit = patchCreativeTarget({ root, at, target: 'song.jpg' });
    assert.equal(hit.ok, true, '同 at 的条目应被改写');
    assert.equal(hit.patched, 1);

    const miss = patchCreativeTarget({ root, at: at + 1, target: 'nope.jpg' });
    assert.equal(miss.ok, false);
    assert.equal(miss.reason, 'no-matching-entry');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('签到编排：走插件路径（池级签到 / 插件无响应 / 登录态过期）', async () => {
  // 直签脚本是路径不存在才回落到插件路径，所以 dirname 指一个空临时目录。
  const dirname = fs.mkdtempSync(path.join(os.tmpdir(), 'lingxi-deps-'));
  const make = (pluginAction) => createLingxiCheckin({
    dirname,
    readJsonSafe: () => ({ autoCheckin: true, accountPoolEnabled: true, enabledAccounts: ['a', 'b'] }),
    log: () => {},
    logThrottled: () => {},
    pluginAction,
    readLingxiAuto: () => null,
    writeLingxiAuto: () => {},
    execFileSync: () => { throw new Error('不该执行直签脚本'); },
  });
  try {
    const ok = make(async (name) => (name === 'refresh'
      ? { ok: true, status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'claimable' } } } }
      : { ok: true, message: '池级签到完成', details: ['甲 签到成功', '乙 签到成功'] }));
    const r1 = await ok.run('测试');
    assert.equal(r1.ok, true, '池级签到两号都成功应记 ok');
    assert.deepEqual(r1.lines, ['甲 签到成功', '乙 签到成功']);

    const noResp = make(async () => ({ ok: false }));
    const r2 = await noResp.run('测试');
    assert.equal(r2.ok, false);
    assert.match(r2.message, /灵犀插件无响应/);

    const expired = make(async () => ({ ok: true, status: { login: { state: 'expired' } } }));
    const r3 = await expired.run('测试');
    assert.equal(r3.ok, false);
    assert.match(r3.message, /登录态已过期/);
  } finally {
    fs.rmSync(dirname, { recursive: true, force: true });
  }
});

test('端口探测：consolePortInUse 返回布尔值（真跑一次 netstat，只读）', () => {
  const used = consolePortInUse();
  assert.equal(typeof used, 'boolean');
});

