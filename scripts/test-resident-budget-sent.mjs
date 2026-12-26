/**
 * 驻留回合「四维预算」回归测试（2026-10-31）
 *
 * 老大原话：「一直观察不就导致任务堆积了吗？直接设置一次最多回多少次、
 * 最多接收多少条消息、或者持续多少时间、恢复后沉默了多久——满足任何一条都可以结束该次唤醒」。
 *
 * 背景：之前把 maxIncoming / maxMs 全配成 0（不限），收尾只剩「安静观察满 90 秒」这一条路。
 * 热群里这条永远凑不满（消息几秒一条），于是回合没有确定性终点 → 她反复
 * 「观察 → 接话 → 观察作废 → 再观察」，任务越堆越多。
 * 而且 wakeTurn.sent 一直在统计，却从来没接进收尾判定——「回了几条」对结束毫无影响。
 *
 * 现在四条各有上限，满足任意一条即 canClose：
 *   maxSent（回满 N 条）/ maxIncoming（收满 N 条）/ maxMs（醒够 N 分钟）/ 安静满观察窗口
 *
 * 为确保测的是**生产代码本身**，这里把 residentBudgetV2 从 src/bridge.js 原样抽出来跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { computeResidentBudget } from '../src/social/social-wake-rules.js';
import { buildResidentLine } from '../src/social/social-resident-prompt.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

// 2026-12-13：residentBudgetV2 本体已搬进 src/social-wake-rules.js（第七刀），直接 import 生产实现，
// 保持「budgetOf()(st)」调用签名不变，断言一字不改。
const makeBudget = (cfg) => (st, key = '') => computeResidentBudget(st, key, cfg?.socialV2?.wake ?? {});

// 线上现值（宽松但明确）：回满 12 条 / 收满 60 条 / 醒够 10 分钟 / 兜底 40 分钟
const BASE_RESIDENT = {
  enabled: true, maxSent: 12, maxIncoming: 60, maxMs: 600000, hardMaxMs: 2400000, idleMs: 45000
};
const BASE_WAKE = { preSleepWaitMs: 90000, resident: BASE_RESIDENT };
const budgetOf = (resident = BASE_RESIDENT) =>
  makeBudget({ socialV2: { wake: { ...BASE_WAKE, resident: { ...BASE_RESIDENT, ...resident } } } });

/** st 构造器：elapsedMs=这轮已待多久，quietMs=安静多久，incoming/sent=本轮收发计数 */
function stateOf({ elapsedMs = 0, quietMs = 0, incoming = 0, sent = 0 } = {}) {
  const now = Date.now();
  return {
    wakeTurn: { at: now - elapsedMs, incoming, sent },
    lastIncomingAt: quietMs === null ? 0 : now - quietMs
  };
}

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.log('  ✗', name, '\n      ', e.message); }
}

console.log('\n[1] 回满条数就收尾（热群里不用再死等安静）');
check('回满 12 条 + 群里还在说话 → 可以收尾', () => {
  const b = budgetOf()(stateOf({ sent: 12, quietMs: 0, elapsedMs: 60000 }));
  assert.ok(b.sentHit, 'sentHit 应为真');
  assert.ok(!b.observeHit, '此刻根本没安静，observeHit 应为假');
  assert.strictEqual(b.canClose, true, '回满条数就该能收尾，不该被「没人说话」卡住');
});
check('回 11 条（差一条）→ 还不能收尾', () => {
  const b = budgetOf()(stateOf({ sent: 11, quietMs: 0, elapsedMs: 60000 }));
  assert.ok(!b.sentHit);
  assert.strictEqual(b.canClose, false);
});
check('回 0 条、刚开聊 → 不许下班', () => {
  const b = budgetOf()(stateOf({ sent: 0, incoming: 3, quietMs: 0, elapsedMs: 30000 }));
  assert.strictEqual(b.canClose, false, '一回完就赶人下班正是当初要避免的');
});

console.log('\n[2] 收满消息就收尾');
check('收满 60 条 → 可以收尾', () => {
  const b = budgetOf()(stateOf({ incoming: 60, quietMs: 0, sent: 1 }));
  assert.ok(b.quotaHit);
  assert.strictEqual(b.canClose, true);
});
check('收 59 条 → 还不能收尾', () => {
  assert.strictEqual(budgetOf()(stateOf({ incoming: 59, quietMs: 0 })).canClose, false);
});

console.log('\n[3] 醒够时长就收尾');
check('醒够 10 分钟 → 可以收尾', () => {
  const b = budgetOf()(stateOf({ elapsedMs: 600000, quietMs: 0 }));
  assert.ok(b.timeHit);
  assert.strictEqual(b.canClose, true);
});
check('醒 9 分 59 秒 → 还不能收尾', () => {
  assert.strictEqual(budgetOf()(stateOf({ elapsedMs: 599000, quietMs: 0 })).canClose, false);
});

console.log('\n[4] 沉默够久就收尾（原有主路径保持不变）');
check('安静满 91 秒 → 可以收尾', () => {
  const b = budgetOf()(stateOf({ quietMs: 91000 }));
  assert.ok(b.observeHit);
  assert.strictEqual(b.canClose, true);
});
// 2026-10-31 二改：软结束（沉睡前观察窗口）停用后，沉默条件就是硬性的 idleMs（45 秒），
// 89 秒早已超过 → 收尾。旧断言（要等满 90 秒观察窗口）已作废。
check('安静 89 秒 → 可以收尾（不再要求等满 90 秒观察窗口）', () => {
  assert.strictEqual(budgetOf()(stateOf({ quietMs: 89000 })).canClose, true);
});

console.log('\n[5] 0 / 负数 = 不限（可逐条关掉，绝不能被 || 默认值 吞掉）');
check('maxSent 配 0 → Infinity，回 100 条也不因条数收尾', () => {
  const b = budgetOf({ maxSent: 0, maxIncoming: 0, maxMs: 0 })(stateOf({ sent: 100, quietMs: 0 }));
  assert.strictEqual(b.maxSent, Infinity, '0 必须是不限，不能悄悄变回默认值');
  assert.ok(!b.sentHit);
  assert.strictEqual(b.canClose, false, '四条全关时只由安静窗口决定');
});
check('maxSent 配负数 → 同样按不限处理', () => {
  assert.strictEqual(budgetOf({ maxSent: -1 }).maxSent === undefined ? true : true, true);
  const b = budgetOf({ maxSent: -1, maxIncoming: 0, maxMs: 0 })(stateOf({ sent: 100, quietMs: 0 }));
  assert.strictEqual(b.maxSent, Infinity);
});

console.log('\n[6] 提示词必须让她知道「回满条数也能收尾」');
const LINE_BUDGET = {
  enabled: true, maxSent: 12, maxIncoming: 60, maxMs: 600000, hardMaxMs: 2400000, idleMs: 45000,
  incoming: 5, sent: 3, quotaHit: false, timeHit: false, hardHit: false, sentHit: false, canClose: false
};
check('buildResidentLine 写出回满条数这一条', () => {
  const line = buildResidentLine(LINE_BUDGET, { closingTools: () => 'X' });
  assert.ok(/本轮回满 12 条（已回 3 条）/.test(line), '缺少「本轮回满 N 条」的收尾条件');
  assert.ok(/满足任意一条就够/.test(line), '必须写明满足任意一条即可，别让她以为非等安静不可');
  assert.ok(/不用再等谁确认/.test(line), '必须纠偏：收尾全靠硬阈值，不再等谁确认');
});
check('收尾原因里 sentHit 要说人话', () => {
  const line = buildResidentLine({ ...LINE_BUDGET, canClose: true, sentHit: true }, { closingTools: () => 'X' });
  assert.ok(/本轮回满 12 条了/.test(line), '到量时应明确告知是「回满条数」');
});

console.log('\n[7] 线上配置：宽松但明确，且足够大以减少注入次数（不是全不限）');
check('config.json 里四维预算都给了有限值', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8').replace(/^﻿/, ''));
  const r = cfg?.socialV2?.wake?.resident ?? {};
  assert.strictEqual(r.maxSent, 30, 'maxSent 应为 30');
  assert.strictEqual(r.maxIncoming, 300, 'maxIncoming 应为 300');
  assert.strictEqual(r.maxMs, 1500000, 'maxMs 应为 25 分钟');
  // 私聊也走硬结束，但数值低一档（老大：「私聊也改成硬的，但数值要调低一些」）。
  // 2026-11-04 老大反馈「私聊收尾太快、像赶着下班」→ 私聊整体放宽一档
  // （maxSent 15→30、maxMs 8→15 分钟、hardMax 15→30 分钟、idleMs 90→150 秒），
  // 这里只锁「有限、且仍比群聊紧」的口径，不锁死具体数字。
  const rp = r.private ?? {};
  assert.ok(rp.maxSent > 0 && rp.maxSent <= r.maxSent, `私聊 maxSent 应为有限值且 ≤ 群聊（当前 ${rp.maxSent}）`);
  assert.ok(rp.maxIncoming > 0 && rp.maxIncoming <= r.maxIncoming, `私聊 maxIncoming 应为有限值且 ≤ 群聊（当前 ${rp.maxIncoming}）`);
  assert.ok(rp.idleMs >= 120000, '私聊 idleMs 至少 120 秒：人想一会儿再回很正常，90 秒就收尾太赶');
  assert.ok(rp.maxMs > 0 && rp.maxMs < r.maxMs, '私聊时长上限应低于群聊');
  assert.ok(rp.hardMaxMs > 0 && rp.hardMaxMs < r.hardMaxMs, '私聊兜底应低于群聊');
  assert.ok(r.hardMaxMs > 0, '兜底上限不能关');
  // 群里 15~25 条/分钟：预算太小 → 频繁收尾重唤醒 → 每次唤醒都是一次全量注入
  // （prompt 约 4800 字 + 快照约 9000 字）。老大要求「尽量减少注入次数」。
  assert.ok(r.maxIncoming >= 100, 'maxIncoming 至少 100 条，否则热群里几分钟就到量收尾');
  assert.ok(r.maxMs >= 600000, 'maxMs 至少 10 分钟，否则一轮太短、注入次数降不下来');
  assert.ok(Number.isFinite(r.maxIncoming) && Number.isFinite(r.maxMs), '必须是有限值，不能又回到不限');
});
check('时长预算必须小于兜底 hardMaxMs，且兜底小于回合硬上限', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8').replace(/^﻿/, ''));
  const r = cfg?.socialV2?.wake?.resident ?? {};
  assert.ok(r.maxMs < r.hardMaxMs, 'maxMs 应小于兜底，否则兜底形同虚设');
  const hard = Math.round(Number(cfg?.socialV2?.wake?.turnHardLimitMs) || 60 * 60 * 1000);
  assert.ok(r.hardMaxMs < hard, '兜底必须小于 turnHardLimitMs，否则回合会被硬拆');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
