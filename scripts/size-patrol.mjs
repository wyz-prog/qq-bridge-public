#!/usr/bin/env node
/**
 * 函数体量棘轮每日巡逻 —— 兜底层：size-gate.mjs 判跨线函数名单只许变少，
 * 本包装把它接进每日巡逻链，结果落盘可追溯（对应 WP1.C）。
 *
 * 为什么要巡逻：闸不进 check-all 硬红（并行线抖动不该天天拦提交），但每天
 * 必须有一次人/agent 能看到的读数；骨架共用 lib-patrol.mjs，这里只声明口径。
 *
 * 用法：node scripts/size-patrol.mjs
 * 结果去哪看：
 *   state/size-patrol.log   每次追加一行（OK/WARN/RED），只追加不改
 *   state/SIZE-ALERT.md     有基线外跨线函数才写，绿了自动删除
 */
import { runPatrol } from './lib-patrol.mjs';

runPatrol({
  gateRel: 'size-gate.mjs',
  logRel: 'size-patrol.log',
  alertRel: 'SIZE-ALERT.md',
  title: '函数体量棘轮巡逻报警',
  okNote: '跨线函数没比基线变多',
  meaning: '函数体量棘轮：跨线函数名单只许变少不许变多；变多说明又长出大函数了。',
  action: '按清单把跨线函数拆小；确实是存量债就走 `size-gate.mjs --update --accept-new "<理由>"` 认账，别改阈值绕过。',
  extract: (p) => p.worse || [],
  render: (w) => `- \`${w}\` 跨线函数（基线外新增）`,
});
