#!/usr/bin/env node
// 睡眠期入站判据的离线回归：她睡着时只有管理员私聊能叫醒（2026-12-28）。
//
// 为什么要有它：这条判据原来只埋在入站流程里，靠「真发一条消息」才验得到，
// 而往她真实的私聊/群里灌测试消息是明令禁止的。判据抽到插件里的 lib/sleep-gate.mjs 后，
// 这里直接 import 它跑八个场景，改判据不用再拿真实账号试。
//
// 插件不在本仓库（它在 DSH 的 profile 目录里），所以路径从 DSH_BRIDGE_PLUGIN_DIR 取；
// 没设就整组 SKIP、不算失败——别的机器/CI 上没这个插件是正常情况。
//
// 用法：
//   $env:DSH_BRIDGE_PLUGIN_DIR='<profile>\local-plugins\dsh-qq-internal-bridge'
//   node scripts/test-her-wakeup-gate.mjs          （exit 0 = 全过或全 SKIP）

import { pathToFileURL } from 'node:url';

const OWNER = '<qq-id>';
const pluginDir = process.env.DSH_BRIDGE_PLUGIN_DIR;
const out = [];
const ok = (name, got, want) => out.push(`${got === want ? 'PASS' : 'FAIL'} ${name}（期望 ${want}，实际 ${got}）`);

if (!pluginDir) {
  console.log(`SKIP 全部 8 个用例（没设 DSH_BRIDGE_PLUGIN_DIR，本机没有她的桥接插件）`);
  process.exit(0);
}

const base = pluginDir.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
const { decideInbound } = await import(pathToFileURL(base + 'lib/sleep-gate.mjs').href);

const asleep = { asleep: true, why: '她自己说的' };
const awake = { asleep: false };

ok('醒着、别人私聊 → 照常处理', decideInbound(awake, { kind: 'private', memberId: '999', ownerQQ: OWNER }).action, 'allow');
ok('醒着、群里 → 照常处理', decideInbound(awake, { kind: 'group', memberId: OWNER, ownerQQ: OWNER }).action, 'allow');
ok('睡着、管理员私聊 → 叫醒', decideInbound(asleep, { kind: 'private', memberId: OWNER, ownerQQ: OWNER }).action, 'wake');
ok('睡着、别人私聊 → 不叫起', decideInbound(asleep, { kind: 'private', memberId: '999', ownerQQ: OWNER }).action, 'skip');
ok('睡着、管理员在群里说话 → 不叫起', decideInbound(asleep, { kind: 'group', memberId: OWNER, ownerQQ: OWNER }).action, 'skip');
ok('睡着、ownerQQ 没配（空串）→ 谁都不叫起', decideInbound(asleep, { kind: 'private', memberId: OWNER, ownerQQ: '' }).action, 'skip');
ok('睡眠信息缺失（判失败）→ 按醒着放行', decideInbound(undefined, { kind: 'group', memberId: '1', ownerQQ: OWNER }).action, 'allow');
ok('叫醒时带原因', decideInbound(asleep, { kind: 'private', memberId: OWNER, ownerQQ: OWNER }).why, '老大私聊叫起');

console.log(out.join('\n'));
const failed = out.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n结果：${out.length - failed} PASS / 0 SKIP / ${failed} FAIL`);
process.exitCode = failed ? 1 : 0;
