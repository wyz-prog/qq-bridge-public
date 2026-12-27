#!/usr/bin/env node
// tier-fail-breaker 直测：它的价值是"某档刚失败过就别反复撞"，所以断言钉四件事：
// 参数型/内容型拒绝不算档坏、真失败要进冷却、ok 能清、整链 wait 取最早放行的那个。
// 状态文件用临时目录，绝不碰 state/tier-fail.json。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  noteTierFailure,
  tierFailBlockedFor,
  tierFailChainWait,
  tierFailSnapshot,
  configureTierFailBreaker
} from '../src/tier/tier-fail-breaker.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tier-fail-'));
const stateFile = path.join(tmp, 'tier-fail.json');
configureTierFailBreaker(stateFile);

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`✗ ${name}\n    ${e.message}`);
  }
}

const TIER = 'zhipu/glm-4.6';

t('初始状态：该档没被拦', () => assert.equal(tierFailBlockedFor(TIER), 0));

t('没有斜杠的档名不算档（返回 null 且不落盘）', () => {
  assert.equal(noteTierFailure('glm-4.6', 'server'), null);
  assert.equal(tierFailBlockedFor('glm-4.6'), 0);
});

t('client / content 型拒绝不记冷却', () => {
  assert.equal(noteTierFailure(TIER, 'client'), null);
  assert.equal(noteTierFailure(TIER, 'content'), null);
  assert.equal(tierFailBlockedFor(TIER), 0);
});

t('server 失败进冷却，返回剩余毫秒', () => {
  const rec = noteTierFailure(TIER, 'server', 'E500');
  assert.ok(rec && rec.until > Date.now());
  assert.equal(rec.strikes, 1);
  assert.ok(tierFailBlockedFor(TIER) > 0);
});

t('冷却中再失败会加档（strikes 递增、until 更晚）', () => {
  const first = tierFailBlockedFor(TIER);
  const rec2 = noteTierFailure(TIER, 'server', 'E500');
  assert.equal(rec2.strikes, 2);
  assert.ok(tierFailBlockedFor(TIER) >= first);
});

t('ok 清掉该档冷却', () => {
  noteTierFailure(TIER, 'ok');
  assert.equal(tierFailBlockedFor(TIER), 0);
});

t('chainWait 取整条链里最早放行的那个', () => {
  noteTierFailure('a/x', 'throttle');
  noteTierFailure('b/y', 'hard');
  const a = tierFailBlockedFor('a/x');
  const b = tierFailBlockedFor('b/y');
  const wait = tierFailChainWait(['a/x', 'b/y', 'c/never']);
  assert.equal(wait, Math.min(a, b));
});

t('chainWait 全都没拦时返回 0', () => {
  assert.equal(tierFailChainWait(['c/never', 'd/never']), 0);
});

t('snapshot 以档名为键给出剩余冷却（不夹带别的档）', () => {
  const snap = tierFailSnapshot();
  assert.equal(typeof snap, 'object');
  assert.ok(Object.keys(snap).includes('a/x'), JSON.stringify(snap));
  assert.ok(snap['a/x'].leftMs > 0);
  assert.ok(snap['a/x'].strikes >= 1);
  assert.ok(!Object.keys(snap).includes('zhipu/glm-4.6'), '被 ok 清掉的不该还在快照里');
});

t('状态落盘到 configure 指定的文件', () => {
  assert.ok(fs.existsSync(stateFile), stateFile);
  const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.ok(raw && typeof raw.entries === 'object');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n通过 ${pass}，失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);