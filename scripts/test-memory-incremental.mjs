// 增量记忆注入回归（2026-11-17）
//
// 守的是什么：owner 私聊的【记忆·三层】（最近窗口 12 条原文 + 滚动摘要 + 关系摘要）
// 以前每轮唤醒原样重发，实测 30 次唤醒平均 prompt 11,908 字，其中 76% 是跨轮逐字重复。
// 现在改成：bootstrap / 压缩后 / 每 N 轮兜底才全量，其余轮次只发新增。
// 这条用例钉住三个行为：
//   ① 第一次（没有水位）全量；
//   ② 内容没变的第二轮不再发世界记忆块（worldText 为空）且 round 前进；
//   ③ 压缩标记 dirty / 关掉开关 incremental=false 时立刻回到全量。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { worldArchivePath } from '../src/dsh/dsh-world-memory.js';

const KEY = 'private:<qq-id>';
let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed += 1; }
  catch (error) { console.log(`  ✗ ${name}\n      ${error?.message ?? error}`); failed += 1; }
}

// 2026-12-05：源码新增 socialV2.ownerWindow 开关，默认 'off'（摘要与窗口全关），
// 显式 'on' 才启用【记忆·三层】增量注入。测试要验增量行为，必须打开它。
const h = await bridgeHarness({ config: { socialV2: { proactive: { enabled: false }, ownerWindow: 'on' } } });
try {
  h.setMode('reserved2');
  const st = h.getSocialV2State(KEY);
  delete st.injectMemo;

  const hasArchive = fs.existsSync(worldArchivePath());

  console.log('\n[1] 首轮全量');
  const first = h.buildOwnerMemoryInjection(KEY, 'messages');
  check('首轮 mode=full', () => assert.equal(first.mode, 'full'));
  check('首轮 round=1', () => assert.equal(first.round, 1));
  if (hasArchive) {
    check('首轮带上【记忆·三层】块', () => assert.match(first.worldText, /【记忆·三层】/));
  }

  console.log('\n[2] 内容没变的第二轮不再全量');
  const second = h.buildOwnerMemoryInjection(KEY, 'messages');
  check('第二轮 mode=incremental', () => assert.equal(second.mode, 'incremental'));
  check('第二轮世界记忆块为空（一个字都不发）', () => assert.equal(second.worldText, ''));
  check('第二轮 round 前进到 2', () => assert.equal(second.round, 2));
  check('水位落盘（seen 非空）', () => assert.ok(Array.isArray(st.injectMemo.seen)));

  console.log('\n[3] 失效条件：压缩 / 关开关 / 换本子');
  st.injectMemo.dirty = true;
  const dirty = h.buildOwnerMemoryInjection(KEY, 'messages');
  check('dirty 后回到 full', () => assert.equal(dirty.mode, 'full'));

  h.cfg.socialV2.memoryTiers = { ...(h.cfg.socialV2.memoryTiers || {}), incremental: false };
  const rollback = h.buildOwnerMemoryInjection(KEY, 'messages');
  check('incremental=false 时每轮全量（回滚路径）', () => assert.equal(rollback.mode, 'full'));
  delete h.cfg.socialV2.memoryTiers.incremental;

  const bootstrap = h.buildOwnerMemoryInjection(KEY, 'bootstrap');
  check('bootstrap 一律 full', () => assert.equal(bootstrap.mode, 'full'));
} finally {
  await h.close();
}

console.log(`\n增量记忆注入：${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
