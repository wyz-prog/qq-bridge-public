/**
 * 验证「沉睡前观察」闸门的错误文案与日志辅助函数（2026-10-29 修复）。
 *
 * 背景：原错误文案固定 `Math.ceil(remaining / 60000)` 向上取整到「分钟」，
 * 线上 `preSleepWaitMs=5000`（5 秒）被说成「还需等待约 1 分钟」，模型信以为真，
 * 转去调 wait_for_messages 做「更长的观察」，一次收尾被放大成 6 次工具调用。
 *
 * 2026-12-13：formatRemainingMs 与 describePreSleepBlock 都已搬进 src/ 下的模块，
 * 这里从「抽 bridge.js 源码 + vm 沙箱」改成直接 import 生产实现——测的仍是生产代码，
 * 但不再依赖函数在哪个文件第几行。
 */
import { formatRemainingMs, preSleepWaitMs } from '../src/social/social-wake-rules.js';
import { describePreSleepBlock as _describePreSleepBlock } from '../src/social/social-resident-prompt.js';

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) { pass++; console.log('✓', name, '→', JSON.stringify(actual)); }
  else { fail++; console.log('✗', name, '\n    期望:', JSON.stringify(expected), '\n    实际:', JSON.stringify(actual)); }
}

// 线上真实配置：观察窗口 5 秒（改前被说成「约 1 分钟」的元凶）
const WAKE = { preSleepWaitMs: 5000 };
const describePreSleepBlock = (st, key = 'group:1') => _describePreSleepBlock(st, key, { now: Date.now(), wake: WAKE });

console.log('=== formatRemainingMs：时长文案自适应 ===\n');
check('5000ms（线上真实窗口）', formatRemainingMs(5000), '约 5 秒');
check('0ms', formatRemainingMs(0), '不到 1 秒');
check('999ms', formatRemainingMs(999), '不到 1 秒');
check('1000ms', formatRemainingMs(1000), '约 1 秒');
check('30000ms', formatRemainingMs(30000), '约 30 秒');
check('59999ms', formatRemainingMs(59999), '约 60 秒');
check('60000ms 整分钟不带秒', formatRemainingMs(60000), '约 1 分钟');
check('90000ms（历史配置值）', formatRemainingMs(90000), '约 1 分 30 秒');
check('180000ms（代码默认 3 分钟）', formatRemainingMs(180000), '约 3 分钟');
check('负数不炸', formatRemainingMs(-5000), '不到 1 秒');
check('NaN 不炸', formatRemainingMs(NaN), '不到 1 秒');
check('undefined 不炸', formatRemainingMs(undefined), '不到 1 秒');

console.log('\n=== preSleepWaitMs：窗口取值（群聊基线 / 私聊只能抬高）===\n');
check('默认窗口 3 分钟', preSleepWaitMs('group:1', {}), 180000);
check('配置的 5 秒生效', preSleepWaitMs('group:1', WAKE), 5000);
check('私聊配更长的 300 秒', preSleepWaitMs('private:123', { preSleepWaitMs: 5000, privatePreSleepWaitMs: 300000 }), 300000);
check('私聊配更短的 1 秒不被采纳（不能比群聊短）', preSleepWaitMs('private:123', { preSleepWaitMs: 5000, privatePreSleepWaitMs: 1000 }), 5000);

console.log('\n=== describePreSleepBlock：给出可行动的原因 ===\n');

const now = Date.now();

// 场景 1：刚来过消息，从未观察 → never_observed
const stNever = {
  lastIncomingAt: now,
  preSleepWaitSatisfiedAt: 0,
  preSleepWaitObservedAt: 0,
  sendTimes: []
};
const whyNever = describePreSleepBlock(stNever);
// 2026-12-21：文案已从「还没有做过一次完整的沉睡前观察」改口径为「这一轮还没做过…」，
// 断言跟着现行文案走（语义不变：从未观察时必须点名要去做一次完整观察）。
check('从未观察 → 指明要去做观察', whyNever.includes('还没做过一次完整的沉睡前观察'), true);
check('从未观察 → 明确观察期间有人找你就接话', whyNever.includes('就直接接话'), true);

// 场景 2：观察过、但观察之后又发言 → spoke_after_observation（这是循环的主路径）
const stSpoke = {
  lastIncomingAt: now,
  preSleepWaitSatisfiedAt: 0,
  preSleepWaitObservedAt: now - 10_000,
  sendTimes: [now - 1000]
};
const whySpoke = describePreSleepBlock(stSpoke);
// 2026-10-30 措辞纠偏：旧文案「观察已作废」把「接了话」说成做错事，模型据此理解成
// 「必须只等、不说话」，于是热点群里反复空转观察。新文案改成「不能用来收尾 + 接话是对的」。
check('观察后发言 → 点明这次观察不能用来收尾', whySpoke.includes('这次观察不能用来收尾'), true);
check('观察后发言 → 不把接话说成做错事', whySpoke.includes('不是你做错了'), true);
check('观察后发言 → 指明该接话就接话', whySpoke.includes('该接话就继续接话'), true);
check('观察后发言 → 明示重试无效', whySpoke.includes('重试不会改变结果'), true);

// 场景 3：闸门其实放行（不该给模型任何指引文案）
const stAllowed = {
  lastIncomingAt: now - 600_000, // 10 分钟没消息，远超 5 秒窗口
  preSleepWaitSatisfiedAt: 0,
  preSleepWaitObservedAt: 0,
  sendTimes: []
};
check('已放行 → 返回空串', describePreSleepBlock(stAllowed), '');

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);