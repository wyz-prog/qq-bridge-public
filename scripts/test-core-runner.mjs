#!/usr/bin/env node
/**
 * core-runner 的自测：只验"拆得开、跑得动、清单不空"，不重复跑整套测试
 * （整套已在 verify 的 core 步里跑，这里再跑一遍纯属浪费）。
 */
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const run = (args) => spawnSync(process.execPath, ['scripts/core-runner.mjs', ...args], { encoding: 'utf8' });

// 1) --list：必须能列出子测试，且数量合理（check:core 现在是 30+ 条）
const list = run(['--list']);
assert.equal(list.status, 0, `--list 应 exit 0，实际 ${list.status}\n${list.stderr}`);
const lines = list.stdout.trim().split(/\r?\n/);
const count = lines.filter((l) => /^\s*\d+\./.test(l)).length;
assert.ok(count >= 20, `--list 应列出 ≥20 条，实际 ${count}`);

// 2) 真跑一条：--only 命中已有的小测试，应 exit 0 并打出通过汇总
const one = run(['--only=test-gateway-keys']);
assert.equal(one.status, 0, `--only=test-gateway-keys 应 exit 0，实际 ${one.status}\n${one.stdout}`);
assert.match(one.stdout, /✓ 1\/1 通过/, '通过时应打出 "✓ 1/1 通过" 汇总');
assert.match(one.stdout, /\[1\/1\]/, '应显示 1/1 进度');

// 3) --only 命中不存在的东西：不能报错也不能假绿（跑 0 条，汇总里是 0/0）
const none = run(['--only=__no_such_test__']);
assert.equal(none.status, 0, '跑 0 条时应 exit 0（不是失败，是没匹配）');
assert.match(none.stdout, /0\/0 通过/, '跑 0 条要显式说 0/0，不能让人以为测了');

console.log('core-runner 自测通过：list / 单条 / 空匹配');