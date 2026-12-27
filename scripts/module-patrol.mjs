#!/usr/bin/env node
/**
 * 新模块准入每日巡逻 —— 兜底层：module-gate.mjs 判 R1/R2/R3 基线外违规，
 * 本包装把它接进每日巡逻链，结果落盘可追溯（对应 WP1.C）。
 *
 * 为什么要巡逻：规范只有变成退出码才算存在；闸不进 check-all 硬红，但每天
 * 必须有一次读数。骨架共用 lib-patrol.mjs，这里只声明口径。
 *
 * 用法：node scripts/module-patrol.mjs
 * 结果去哪看：
 *   state/module-patrol.log   每次追加一行（OK/WARN/RED），只追加不改
 *   state/MODULE-ALERT.md     有基线外违规才写，绿了自动删除
 */
import { runPatrol } from './lib-patrol.mjs';

runPatrol({
  gateRel: 'module-gate.mjs',
  logRel: 'module-patrol.log',
  alertRel: 'MODULE-ALERT.md',
  title: '新模块准入巡逻报警',
  okNote: '没有基线外的新违规',
  meaning: 'R1 不许反向依赖 bridge.js；R2 单文件 ≤800 行；R3 必须有测试锚点。出现基线外违规说明新模块越界了。',
  action: '按清单修越界；确认是存量债就 `module-gate.mjs --update` 登记，别用改规则绕过。',
  extract: (p) => p.fresh || [],
  render: (f) => `- \`${f.file}\`  ${(f.rules || []).join(', ')}`,
});
