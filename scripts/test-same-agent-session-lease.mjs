#!/usr/bin/env node
/**
 * test-same-agent-session-lease.mjs — 同 Agent 内不同会话租约互斥的回归判据
 *
 * 现场（2026-12-12）：豆包多个会话共用 ws=doubao、都不传 sid，coord 旧口径
 *   「同 ws = 自己，continue」让它们互相看不见 → 两个会话同时改 experience-lib.js。
 *
 * 修复后口径（coord.js findConflicts / dropOverlappingFiles / release）：
 *   双方都有 sid → 只认 sid（同 ws 不同 sid = 对方，拦）；
 *   任一方无 sid → 退回 ws（兼容老调用）。
 *
 * 判据：
 *   1. 同 ws 不同 sid：B 被 A 的租约拦（exit 2）
 *   2. 同 ws 同 sid：视为自己，放行（exit 0，防「自己锁自己」）
 *   3. 不同 ws 不同 sid：照样拦（原有跨 agent 能力不回退）
 *   4. A 的 release（带 sid）不误删 B 的同 ws 租约
 *   5. 无 sid 的老调用退回 ws 判（向后兼容）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 测试隔离（2026-12-21）：台账指到 tmpdir，绝不碰真台账。
// 不隔离时这个用例会往 ~/.workbuddy/coord 写 doubao/workbuddy 的假会话，
// 并覆盖真 doubao 会话的 task/pid（实测两次）。
process.env.COORD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-samesid-'));

const COORD = path.join(os.homedir(), '.workbuddy', 'coord', 'coord.js');
const F = 'D:/qq-bridge/src/__sameagent_probe__.js';
let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '  ' + extra : ''}`); }
}
function coord(ws, args) {
  return spawnSync(process.execPath, [COORD, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, COORD_WS: ws, COORD_SID: '', NO_COLOR: '1' },
  });
}
function clean(ws, sid) { coord(ws, ['release', F, '--sid', sid]); }

console.log('同 Agent 会话租约回归判据\n' + '='.repeat(60));
clean('doubao', 'sess-A'); clean('doubao', 'sess-B'); clean('workbuddy', 'sess-C');

// 1. 同 ws 不同 sid → 拦
{
  const a = coord('doubao', ['acquire', F, '--sid', 'sess-A', '-d', 'A', '--ttl', '30']);
  ok('A 占用成功', a.status === 0, `exit=${a.status}`);
  const b = coord('doubao', ['check', F, '--sid', 'sess-B']);
  ok('同ws不同sid被拦（核心）', b.status === 2, `exit=${b.status}`);
  ok('被拦信息点名持有者', /sess-A|A/.test(b.stdout || ''));
}
// 2. 同 ws 同 sid → 放行
{
  const a2 = coord('doubao', ['check', F, '--sid', 'sess-A']);
  ok('同ws同sid视为自己放行', a2.status === 0, `exit=${a2.status}`);
}
// 3. 不同 ws 不同 sid → 拦
{
  const c = coord('workbuddy', ['check', F, '--sid', 'sess-C']);
  ok('不同ws不同sid被拦', c.status === 2, `exit=${c.status}`);
}
// 4. release 会话隔离：A 释放不误删 B（先在同文件给 B 也占一条）
{
  coord('doubao', ['release', F, '--sid', 'sess-A']);
  coord('doubao', ['acquire', F, '--sid', 'sess-B', '-d', 'B', '--ttl', '30']);
  // A 再 release（此时 A 已无租约），B 的必须还在
  coord('doubao', ['release', F, '--sid', 'sess-A']);
  const bChk = coord('doubao', ['check', F, '--sid', 'sess-B']);
  ok('A release 不误删 B 租约', bChk.status === 0, `exit=${bChk.status}`);
}
// 5. 无 sid 老调用退回 ws 判（用独立文件，避免与前面 doubao 的占用跨 ws 冲突干扰本条）
//    老口径语义：同 ws = 自己（放行），不同 ws = 对方（拦截）。
{
  const LF = 'D:/qq-bridge/src/__legacy_probe__.js';
  coord('legacy-ws', ['release', LF]);
  const l1 = coord('legacy-ws', ['acquire', LF, '-d', 'legacy', '--ttl', '30']);
  const sameWs = coord('legacy-ws', ['check', LF]);
  const otherWs = coord('legacy-other-ws', ['check', LF]);
  ok('无sid同ws视为自己放行', l1.status === 0 && sameWs.status === 0, `acquire=${l1.status} check=${sameWs.status}`);
  ok('无sid不同ws被拦（向后兼容）', otherWs.status === 2, `exit=${otherWs.status}`);
  coord('legacy-ws', ['release', LF]);
}

clean('doubao', 'sess-A'); clean('doubao', 'sess-B'); clean('workbuddy', 'sess-C');
console.log('='.repeat(60));
console.log(`结果：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
