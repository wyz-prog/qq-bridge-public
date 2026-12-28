#!/usr/bin/env node
// 系统播报识别回归（2026-11-12）
//
// 病例：state/social-v2.json 里 00:36 抄下的换本子尾巴有三行是别的机器人
// 发进群的故障播报，被标成「对方·一尾」抄了进去：
//   ⚠️ 额度用尽（Insufficient Balance…），已自动切到 hfapi / deepseek-v4.1-flash
//   ⚠️ agent 处理出错：Insufficient Balance (request_id: f3395ca0-…)
//   ⚠️ agent 处理出错：402: {"message":"余额不足：账户余额为 0…"}
// 她读到「余额不足 / agent 处理出错」会把它当成群聊正在聊的话题去接 ——
// 这是「群里说话没逻辑」的直接成因之一。
//
// 这个用例同时守住**不该杀**的那一侧：群友正常带 ⚠️ 的提醒、以及只是提到
// 「余额」但不带 ⚠️ 的调侃，都必须放行。误杀比漏杀更难发现、也更伤人。
import assert from 'node:assert/strict';
import { isSystemNotice, dropSystemNotices, SYSTEM_NOTICE_KEYWORDS } from '../src/system-notice.js';

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

console.log('系统播报识别');

// ── 必须拦下的（线上实测原文）────────────────────────────────────────────
const MUST_BLOCK = [
  '⚠️ 额度用尽（Insufficient Balance (request_id: 92ced6），已自动切到 hfapi / deepseek-v4.1-flash',
  '⚠️ agent 处理出错：Insufficient Balance (request_id: f3395ca0-2713-408b-8836-b6810d10d4f2)',
  '⚠️ agent 处理出错：402: {"message":"余额不足：账户余额为 0，请先充值后调用 deepseek-v4.1-flash","type":"insufficient_quota"}',
  '⚠️ 消息未被接受：send_group_msg 失败',
  '⚠️【管家】主人还没回消息，我先看着',
  '⚠ 这段对话我记太多了，换个新本子',
  '⚠️ 本条回复因疑似包含敏感信息被我拦下了',
  '  ⚠️ 余额不足，请充值'
];
for (const t of MUST_BLOCK) {
  check(`拦下：${t.slice(0, 34)}…`, () => assert.equal(isSystemNotice(t), true));
}

// ── 必须放行的（群友真会这么说）──────────────────────────────────────────
const MUST_PASS = [
  '⚠️ 别把锅烧干了，八点还得吃',
  '⚠️ 小心台阶滑',
  '我这个月余额不足了，点外卖都得看价',
  'agent 处理出错？你说啥呢',
  'request_id 是啥玩意儿',
  '余额为 0 也太惨了哈哈',
  '额度用尽之前先睡吧',
  '【管家】这个词你们也玩',
  '', // 空串
  '嗯', // 短句
  null,
  undefined
];
for (const t of MUST_PASS) {
  check(`放行：${String(t).slice(0, 30) || '(空)'}`, () => assert.equal(isSystemNotice(t), false));
}

// ── 双条件必须同时成立：只有 ⚠️ 没关键词 / 只有关键词没 ⚠️ 都不拦 ─────────
check('只有 ⚠️ 前缀、无机器话术 → 不拦', () => {
  assert.equal(isSystemNotice('⚠️ 我先撤了'), false);
});
check('只有机器话术、无 ⚠️ 前缀 → 不拦', () => {
  assert.equal(isSystemNotice('他刚才说 agent 处理出错，我都懵了'), false);
  assert.equal(isSystemNotice('余额不足就别买了'), false);
});

// ── 关键词表不许被清空（有人图省事删表时立刻炸）──────────────────────────
check('关键词表非空且覆盖核心话术', () => {
  assert.ok(SYSTEM_NOTICE_KEYWORDS.length >= 10, `只有 ${SYSTEM_NOTICE_KEYWORDS.length} 条`);
  for (const kw of ['agent 处理出错', '额度用尽', '余额不足', 'insufficient balance']) {
    assert.ok(SYSTEM_NOTICE_KEYWORDS.includes(kw), `缺关键词：${kw}`);
  }
});

// ── 大小写无关（上游有时回大写）──────────────────────────────────────────
check('大小写无关：INSUFFICIENT BALANCE', () => {
  assert.equal(isSystemNotice('⚠️ INSUFFICIENT BALANCE'), true);
});

// ── dropSystemNotices：顺序不变、非播报原样留下 ──────────────────────────
check('dropSystemNotices 只剔播报、保持顺序', () => {
  const list = [
    { text: '甲：今晚吃啥' },
    { text: '⚠️ 额度用尽（Insufficient Balance），已自动切到 hfapi' },
    { text: '乙：锅巴' },
    { text: '⚠️ agent 处理出错：402 余额不足' },
    { text: '丙：八点见' }
  ];
  const out = dropSystemNotices(list);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((m) => m.text), ['甲：今晚吃啥', '乙：锅巴', '丙：八点见']);
});

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
