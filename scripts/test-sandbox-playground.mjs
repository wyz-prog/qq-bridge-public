// sandbox.playground 死配置接线判据：配置值必须成为实际写盘根，而非只被 resolve 存着。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { A2Runner, resolveA2Config } from '../src/autonomous/autonomous-a2-exec-lib.js';

function fixture(playgroundCfg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
  const pg = path.join(root, 'custom-playground');
  fs.mkdirSync(pg, { recursive: true });
  const cfg = {
    autonomous: {
      enabled: true,
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away', workdirDenied: root, playground: playgroundCfg ?? pg },
      whitelist: { roots: [pg], apps: [] },
      egress: { send_message: false, upload: false, delete_file: false },
      interest: { enabled: false }
    }
  };
  return { root, pg, cfg };
}

const AWAY = { state: 'AWAY', idleMs: 1800000 };

// S①：resolveA2Config 读 sandbox.playground
test('S① resolveA2Config 暴露配置的 playground', () => {
  const { pg, cfg } = fixture();
  const c = resolveA2Config(cfg);
  assert.equal(path.resolve(c.playground), path.resolve(pg));
});

// S②：A2Runner 实际写盘根 = sandbox.playground（不是硬编码 root/playground）
test('S② A2Runner 用 sandbox.playground 作为写盘根', () => {
  const { root, pg, cfg } = fixture();
  const runner = new A2Runner({ root, cfg });
  assert.equal(path.resolve(runner.playground), path.resolve(pg), '写盘根必须来自 sandbox.playground');
  const r = runner.runOnce({ presence: AWAY, at: Date.parse('2026-12-06T14:00:00+08:00') });
  assert.equal(r.execution.outcome, 'ok', '执行应成功');
  assert.ok(fs.readFileSync(r.execution.target, 'utf8').includes('兴趣'), '笔记写到配置根');
  assert.ok(path.resolve(r.execution.target).startsWith(path.resolve(pg) + path.sep), '目标在配置 playground 内');
});

// S③：不配 playground 时回退到默认（兼容）
test('S③ 未配置 playground 走默认', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spd-'));
  const cfg = { autonomous: { sandbox: { mode: 'dedicated-account', account: 'DSH-Away', workdirDenied: root } } };
  const c = resolveA2Config(cfg);
  assert.equal(c.playground, null, '未配置返回 null → A2Runner 走 root/playground 默认');
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'spd2-'));
  const runner = new A2Runner({ root: root2, cfg });
  assert.equal(path.resolve(runner.playground), path.join(root2, 'playground'), '实际根回退到 root/playground');
});
