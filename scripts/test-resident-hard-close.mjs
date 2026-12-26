// 硬结束（四维预算）分场景测试
//
// 2026-10-31 老大的两条口径：
//   1. 「软结束那套不要用了」——收尾不再靠「安静满沉睡前观察窗口」（软：要她 wait 等满
//      一个窗口来确认没人说话，热群里永远凑不满 → 回合吊着 → 任务堆积）。现在四条全是
//      硬阈值：回满条数 / 收满消息 / 醒够时长 / 沉默满 idleMs，任意一条到量就收。
//   2. 「私聊也改成硬的，但数值要调低一些」——私聊走同一套硬判定，但用
//      wake.resident.private 覆盖，数值比群聊低一档（群里撑久省注入，私聊赖久像黏人）。
//
// 与 test-resident-observe.mjs 的分工：那边测「不限（0）语义 + 兜底」，这边测
// 「分场景覆盖 + 硬阈值确实生效」。

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { computeResidentBudget } from '../src/social/social-wake-rules.js';
import { buildPreSleepLine, buildResidentLine } from '../src/social/social-resident-prompt.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

// residentBudgetV2 只依赖 cfg（其它都是 Math/Number/Date 内建），注入即可跑真源码。
const makeBudget = (cfg) => (st, key = '') => computeResidentBudget(st, key, cfg?.socialV2?.wake ?? {});

const WAKE = {
  preSleepWaitMs: 90000,
  preSleepWaitEnabled: false,
  resident: {
    enabled: true,
    maxSent: 30,
    maxIncoming: 300,
    maxMs: 1500000,
    hardMaxMs: 3000000,
    idleMs: 45000,
    private: {
      maxSent: 10,
      maxIncoming: 40,
      maxMs: 480000,
      hardMaxMs: 900000,
      idleMs: 60000
    }
  }
};
const budgetOf = (wake = WAKE) => makeBudget({ socialV2: { wake } });

function stateOf({ elapsedMs = 0, quietMs = 0, incoming = 0, sent = 0 } = {}) {
  const now = Date.now();
  return {
    wakeTurn: { at: now - elapsedMs, incoming, sent },
    lastIncomingAt: now - quietMs
  };
}

console.log('\n[1] 分场景覆盖：私聊用低一档的数值');
check('private: 开头的 key 取 resident.private', () => {
  const b = budgetOf()(stateOf(), 'private:<qq-id>');
  assert.strictEqual(b.maxSent, 10, '私聊回满 10 条就该收');
  assert.strictEqual(b.maxIncoming, 40);
  assert.strictEqual(b.maxMs, 480000);
  assert.strictEqual(b.idleMs, 60000);
  assert.strictEqual(b.hardMaxMs, 900000);
});
check('group: 开头的 key 取顶层（未配 group 覆盖时）', () => {
  const b = budgetOf()(stateOf(), 'group:<group-id>');
  assert.strictEqual(b.maxSent, 30);
  assert.strictEqual(b.maxIncoming, 300);
  assert.strictEqual(b.idleMs, 45000);
});
check('不传 key 时回落顶层（兼容旧调用点）', () => {
  const b = budgetOf()(stateOf());
  assert.strictEqual(b.maxSent, 30);
});
check('private 只覆盖给了的字段，其余回落顶层', () => {
  const wake = { ...WAKE, resident: { ...WAKE.resident, private: { maxSent: 6 } } };
  const b = budgetOf(wake)(stateOf(), 'private:<qq-id>');
  assert.strictEqual(b.maxSent, 6, '覆盖字段生效');
  assert.strictEqual(b.maxIncoming, 300, '没给的字段应回落顶层');
  assert.strictEqual(b.idleMs, 45000);
});
check('group 覆盖也可单独配（与 private 互不干扰）', () => {
  const wake = { ...WAKE, resident: { ...WAKE.resident, group: { maxIncoming: 500 } } };
  assert.strictEqual(budgetOf(wake)(stateOf(), 'group:1').maxIncoming, 500);
  assert.strictEqual(budgetOf(wake)(stateOf(), 'private:1').maxIncoming, 40);
});

console.log('\n[2] 硬阈值：到量就收（前提：对方已安静 ≥ idleMs；2026-11-04 热聊豁免）');
check('私聊回满 10 条 + 对方已安静 → 收尾（群聊同样条数还不收）', () => {
  // 对方安静 60 秒（≥ 私聊 idleMs）才轮到「回满条数」收尾
  const st = stateOf({ quietMs: 61000, sent: 10 });
  assert.strictEqual(budgetOf()(st, 'private:<qq-id>').canClose, true, '私聊 10 条到量');
  const g = budgetOf()(stateOf({ quietMs: 40000, sent: 10 }), 'group:<group-id>');
  assert.strictEqual(g.canClose, false, '群聊 30 条才到量，且还没沉默满 45 秒');
});
check('热聊豁免：对方刚回过消息（quietMs < idleMs）→ 到量不收（2026-11-04 老大「像赶着下班」）', () => {
  const st = stateOf({ quietMs: 1000, sent: 10, incoming: 40 });
  const b = budgetOf()(st, 'private:<qq-id>');
  assert.strictEqual(b.canClose, false, '他还在回话，回满 10 条也不能走');
  assert.strictEqual(b.sentHit, false);
  assert.strictEqual(b.quotaHit, false);
});
check('热聊豁免不盖兜底：私聊醒满 hardMax → 即使对方刚说话也收', () => {
  const st = stateOf({ elapsedMs: 16 * 60 * 1000, quietMs: 1000 });
  const b = budgetOf()(st, 'private:<qq-id>');
  assert.strictEqual(b.canClose, true, '兜底防孤儿不豁免');
  assert.strictEqual(b.hardHit, true);
});
check('私聊收满 40 条 + 对方已安静 → 收尾', () => {
  const st = stateOf({ quietMs: 61000, incoming: 40 });
  assert.strictEqual(budgetOf()(st, 'private:<qq-id>').canClose, true);
  const g = budgetOf()(stateOf({ quietMs: 40000, incoming: 40 }), 'group:<group-id>');
  assert.strictEqual(g.canClose, false);
});
check('私聊醒够 8 分钟 + 对方已安静 → 收尾', () => {
  const st = stateOf({ elapsedMs: 9 * 60 * 1000, quietMs: 61000 });
  assert.strictEqual(budgetOf()(st, 'private:<qq-id>').canClose, true);
  const g = budgetOf()(stateOf({ elapsedMs: 9 * 60 * 1000, quietMs: 40000 }), 'group:<group-id>');
  assert.strictEqual(g.canClose, false, '群聊 25 分钟才到量');
});
check('沉默：私聊 60 秒 / 群聊 45 秒各自生效', () => {
  const st50 = stateOf({ quietMs: 50000 });
  assert.strictEqual(budgetOf()(st50, 'group:1').canClose, true, '群聊 45 秒到');
  assert.strictEqual(budgetOf()(st50, 'private:1').canClose, false, '私聊要 60 秒');
  assert.strictEqual(budgetOf()(stateOf({ quietMs: 61000 }), 'private:1').canClose, true);
});

console.log('\n[3] 软结束已停用：不再要求等满观察窗口');
check('config 里 preSleepWaitEnabled 已置 false', () => {
  const cfgRaw = fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8');
  assert.ok(/"preSleepWaitEnabled"\s*:\s*false/.test(cfgRaw), '线上配置应关掉软结束');
});
check('canClose 只看硬阈值（quietMs 没到 idleMs 且都没到量 → 不收）', () => {
  const st = stateOf({ quietMs: 1000 });
  const b = budgetOf()(st, 'group:1');
  assert.strictEqual(b.canClose, false);
  assert.strictEqual(b.observeHit, false);
});
check('提示词不再注入沉睡前观察段（preSleepLine 受开关控制）', () => {
  // 2026-12-13：这行模板已搬进 social-resident-prompt.js，改成直接验行为而不是 grep 源码。
  assert.strictEqual(buildPreSleepLine({ preSleepMs: 90000, enabled: false, closingTools: () => 'X' }), '',
    '软结束关掉时 preSleepLine 必须为空');
  assert.ok(buildPreSleepLine({ preSleepMs: 90000, enabled: true, closingTools: () => 'X' }).includes('沉睡前强制等待'));
});
check('沉睡前观察文案不再出现在收尾提示里', () => {
  const line = buildResidentLine({
    enabled: true, maxSent: 12, maxIncoming: 60, maxMs: 600000, hardMaxMs: 2400000, idleMs: 45000,
    incoming: 0, sent: 0, quotaHit: false, timeHit: false, hardHit: false, sentHit: false, canClose: false
  }, { closingTools: (s) => `CLOSE(${s ?? 'short'})` });
  assert.ok(!/沉睡前观察/.test(line));
  assert.ok(/不用再等谁确认/.test(line));
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
