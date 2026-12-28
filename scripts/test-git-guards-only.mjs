// test-git-guards-only — 防止 --only 参数写错时静默退化成跑全量五道闸。
//
// 为什么要有这条：2026-12-26 审查 bd0a387 指出，`--only=`（空值）或裸写 `--only`（漏等号）
// 时 only 为 ''，原 `if (only && ...)` 跳过校验，picked 退化为全部五道闸——调用者以为只跑单道，
// 实际被其他闸拦下。参数错误应当按退出码 2 报错，而不是偷偷跑全量。
//
// 三条用例都在「跑闸之前」就 exit 2，不会真的 spawn 下游闸脚本：
//   ① `--only=` 空值 → exit 2，提示缺少闸名
//   ② 裸 `--only` → exit 2，提示缺少闸名
//   ③ `--only=<不存在>` → exit 2，提示没有这道闸

import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const GATE = path.join(import.meta.dirname, 'git-guards.mjs');

const run = (args) => spawnSync(process.execPath, [GATE, ...args], {
  cwd: path.dirname(import.meta.dirname),
  encoding: 'utf8',
  windowsHide: true,
});

// 三条用例同构（传参 → exit 2 → 提示里要有某句话），改数组驱动：
// 再加一条参数形态只加一行，不用复制一段 test()
const cases = [
  ['`--only=` 空值 → exit 2，提示缺少闸名', ['--only='], /缺少闸名/],
  ['裸 `--only`（漏等号）→ exit 2，提示缺少闸名', ['--only'], /缺少闸名/],
  ['`--only=<不存在的闸名>` → exit 2，提示没有这道闸', ['--only=nope'], /没有这道闸/],
  // 2026-12-26 加：publish-guard 在发 git-guards@0.1.8 时抓到「未知参数静默当没看见」。
  // 敲错一个字母（--onlyy=json）原来会退化成跑全五道，用户以为只跑一道。
  ['未知参数（敲错字母的 `--onlyy=json`）→ exit 2，不能静默跑全量', ['--onlyy=json'], /不认识的参数/],
];

for (const [name, args, expect] of cases) {
  test(name, () => {
    const r = run(args);
    assert.equal(r.status, 2);
    assert.match((r.stderr || '') + (r.stdout || ''), expect);
  });
}
