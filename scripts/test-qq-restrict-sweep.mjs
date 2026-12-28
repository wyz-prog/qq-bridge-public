#!/usr/bin/env node
// QQ 守卫「装配期收口」的离线钉板：假 ctx 跑真实现，不看 DSH 脸色。
//
// 为什么要有这个：2026-12-28 发现 qq-chat-v2 从 11-21 起就在 preset 里配了 14 个 mnemon_* 要藏，
// 实现却从没读过 config.hide；同一场会话里另有 22 个白名单外的名字（cua_run_code 1174 /
// generate_video 972 / generate_image 680…，共 5,507 token）也没被收起——它们执行期必被 guard 拒，
// 留在 schema 里就是白付 token、还诱导模型去调一个注定被拒的工具。
// 这条用例把「hide 名单 + 白名单外的名字都要收、白名单内的一个都不许动」钉在代码层面，
// 宿主有三种形态（有 view / 只有 getAll / 两样都没有），三种都得成立。
//
// 用法：node scripts/test-qq-restrict-sweep.mjs
import assert from 'node:assert';
import { apply } from '../plugins/qq-agent-presets/qq-tool-restrict.mjs';

const REGISTERED = [
  'qq_say', 'qq_send_message', 'web_look', 'mcp__snowluma__send_private_message',
  'cua_run_code', 'generate_image', 'image_generate', 'video_generate', 'purge_apply', 'x_search',
  'mnemon_recall', 'mnemon_remember',
];
const ALLOWED_NAMES = ['qq_say', 'qq_send_message', 'web_look', 'mcp__snowluma__send_private_message'];

function run(mode) {
  const denied = [];
  const guards = [];
  const ctx = {
    tools: {
      restrict: ({ deny }) => {
        for (const n of deny) {
          if (!REGISTERED.includes(n)) throw new Error(`unknown global tool "${n}"`);
          denied.push(n);
        }
      },
      guard: (fn) => guards.push(fn),
      ...(mode === 'view' ? { view: () => ({ restrictableNames: new Set(REGISTERED) }), getAll: () => REGISTERED.map((name) => ({ name })) } : {}),
      ...(mode === 'getall' ? { getAll: () => REGISTERED.map((name) => ({ name, description: '' })) } : {}),
    },
    on: mode === 'none' ? undefined : () => {},
  };
  apply(ctx, { hide: ['mnemon_recall', 'mnemon_remember'] });
  return { denied: [...new Set(denied)], guards };
}

let fail = 0;
const check = (label, cond, extra = '') => {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`);
  fail += 1;
};

for (const mode of ['view', 'getall', 'none']) {
  console.log(`[${mode}]`);
  const { denied, guards } = run(mode);
  check('配了 hide 的 mnemon_recall / mnemon_remember 被收起', denied.includes('mnemon_recall') && denied.includes('mnemon_remember'), denied.join(','));
  if (mode === 'none') {
    // 连名字都枚举不出来时只能靠已知名单：白名单外的散名字收不到，但不许崩、也不许动白名单内的。
    check('枚举不出名字时退回已知名单（不崩）', denied.length >= 2);
  } else {
    check('白名单外的 cua_run_code / generate_image 也被收起', denied.includes('cua_run_code') && denied.includes('generate_image'));
  }
  check('白名单内的名字一个都没被收', !denied.some((n) => ALLOWED_NAMES.includes(n)));
  check('执行期 guard 仍然装上', guards.length === 1);
  const guard = guards[0];
  check('guard 拒 cua_run_code', /不在 QQ 桥接白名单内/.test(String(guard({ name: 'cua_run_code' }))));
  assert.equal(guard({ name: 'qq_say' }), undefined, 'guard 必须放行 qq_say');
}

console.log(fail ? `\n✗ ${fail} 项没过` : '\n✅ 全过（view / getAll / 两样都没有 三种宿主形态）');
process.exit(fail ? 1 : 0);
