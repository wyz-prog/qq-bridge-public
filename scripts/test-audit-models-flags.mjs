// test-audit-models-flags — 锁死 --align 与 --json 互斥。
//
// 为什么要有这条：2026-12-26 审查 ae4878f 指出，--align 先往 stdout 打「自动对齐计划」
// 及 soft/plan 行，--json 再打 JSON；两者同时开时 stdout 被计划文本污染，机器消费方
// JSON.parse 直接失败。参数组合应按退出码 2 报错，而不是吐出半截 JSON。
//
// 互斥校验在「建 DSH 客户端之前」就 exit 2，所以用例只造一份最小 config 副本、
// 不真连 DSH（127.0.0.1:1 不可达也不影响断言）。

import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.join(import.meta.dirname, 'audit-models-live.mjs');

function runWithConfig(args) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-models-flags-'));
  try {
    const cfg = path.join(tmp, 'config.json');
    fs.writeFileSync(cfg, JSON.stringify({ dsh: { baseUrl: 'http://127.0.0.1:1' } }));
    return spawnSync(process.execPath, [SCRIPT, '--config', cfg, ...args], {
      cwd: path.dirname(import.meta.dirname),
      encoding: 'utf8',
      windowsHide: true,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('--align 与 --json 同时传 → exit 2，提示不能同时使用', () => {
  const r = runWithConfig(['--align', '--json']);
  assert.equal(r.status, 2);
  assert.match((r.stderr || '') + (r.stdout || ''), /不能同时/);
});
