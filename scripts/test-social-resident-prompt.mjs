/**
 * social-resident-prompt.js：给模型看的三段文案。
 *
 * 这些字直接决定她的行为：多一个字都在花钱，少一句就可能是「回一句就下班」
 * 或者「反复 wait 空转」。所以断言写到「片段必须在、片段必须不在」这一层，
 * 不是只测「函数没抛错」。
 *
 * 搬迁等价性另有一次性验证：同一组输入下，新版输出与搬迁前从 bridge.js 抽出来
 * 的旧实现逐字符相等（16/16），见交接单 20261213-resident-prompt.json 的 verify。
 */
import assert from 'node:assert/strict';
import {
  describePreSleepBlock, buildResidentLine, buildPreSleepLine
} from '../src/social/social-resident-prompt.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}

const NOW = 1_800_000_000_000;
const close = (s) => `CLOSE(${s ?? 'short'})`;

console.log('\n[1] describePreSleepBlock：按原因给出可行动的下一步');

t('从没观察过 → 让她去做一次完整观察', () => {
  const got = describePreSleepBlock({ lastIncomingAt: NOW, sendTimes: [] }, 'group:1', { now: NOW });
  assert.ok(got.includes('这一轮还没做过一次完整的沉睡前观察'), got);
  assert.ok(got.includes('就直接接话'), '必须点明观察期间有人找就接话');
});

t('观察之后又发言 → 说清「不能用来收尾」但「不是你做错了」', () => {
  const got = describePreSleepBlock(
    { lastIncomingAt: NOW, preSleepWaitObservedAt: NOW - 10000, sendTimes: [NOW - 1000] }, 'group:1', { now: NOW });
  assert.ok(got.includes('这次观察不能用来收尾'), got);
  assert.ok(got.includes('不是你做错了'), '旧文案把接话说成做错事，会把她逼成只等不说');
  assert.ok(got.includes('重试不会改变结果'), '必须明示重试无效，否则她会反复试探');
});

t('已经放行 → 一个字都不给（返回空串，别占提示词）', () => {
  const got = describePreSleepBlock({ lastIncomingAt: NOW - 600000, sendTimes: [] }, 'group:1', { now: NOW });
  assert.equal(got, '');
});

t('观察过但没发言、还在有效期内 → 空串', () => {
  const got = describePreSleepBlock(
    { lastIncomingAt: NOW - 1000, preSleepWaitObservedAt: NOW - 60000, sendTimes: [] }, 'group:1', { now: NOW });
  assert.equal(got, '');
});

t('默认观察窗口是 3 分钟：安静 6 秒要拦，安静 181 秒放行', () => {
  const st = { lastIncomingAt: NOW - 6000, sendTimes: [] };
  assert.notEqual(describePreSleepBlock(st, 'group:1', { now: NOW }), '', '6 秒远没到 3 分钟窗口');
  assert.equal(describePreSleepBlock({ lastIncomingAt: NOW - 181000, sendTimes: [] }, 'group:1', { now: NOW }), '');
});

t('私聊窗口只能更长不能更短（privatePreSleepWaitMs 抬高，不会被压到基线以下）', () => {
  const st = { lastIncomingAt: NOW - 100000, sendTimes: [] };
  // 基线 180 秒时，100 秒仍要拦；私聊配 300 秒更该拦
  assert.notEqual(describePreSleepBlock(st, 'private:123', { now: NOW, wake: { privatePreSleepWaitMs: 300000 } }), '');
  // 配 30 秒（小于基线）不该把窗口压短
  assert.notEqual(describePreSleepBlock(st, 'private:123', { now: NOW, wake: { privatePreSleepWaitMs: 30000 } }), '');
});

t('完整等过观察窗口、之后没有新消息 → 放行（satisfied 锚点真的被读进去）', () => {
  const got = describePreSleepBlock(
    { lastIncomingAt: NOW - 5000, preSleepWaitSatisfiedAt: NOW - 1000, sendTimes: [] }, 'group:1', { now: NOW });
  assert.equal(got, '', '等满窗口且之后没新消息，不该再给任何拦截文案');
});

t('自己说完之后安静满窗口 → 也放行（lastSentAt 锚点）', () => {
  const got = describePreSleepBlock(
    { lastIncomingAt: NOW - 1000, preSleepWaitSatisfiedAt: 0, preSleepWaitObservedAt: 0, sendTimes: [NOW - 200000] },
    'group:1', { now: NOW });
  assert.equal(got, '');
});

t('观察过期（超过 30 分钟 TTL）→ 要求重新观察', () => {
  const got = describePreSleepBlock(
    { lastIncomingAt: NOW - 1000, preSleepWaitObservedAt: NOW - 40 * 60 * 1000, sendTimes: [] }, 'group:1', { now: NOW });
  assert.ok(got.includes('观察已过期或状态异常'), got);
});

t('wake 里的 preSleepWaitMs 会真的生效（不是只认默认值）', () => {
  const st = { lastIncomingAt: NOW - 6000, sendTimes: [] };
  assert.equal(describePreSleepBlock(st, 'group:1', { now: NOW, wake: { preSleepWaitMs: 5000 } }), '');
});

console.log('\n[2] buildResidentLine：把「这一轮怎么算结束」摆出来');

const BUDGET = {
  enabled: true, maxSent: 30, maxIncoming: 300, maxMs: 1500000, hardMaxMs: 2400000, idleMs: 45000,
  incoming: 12, sent: 3, quotaHit: false, timeHit: false, hardHit: false, sentHit: false, canClose: false
};

t('关闭时为空串', () => {
  assert.equal(buildResidentLine({ ...BUDGET, enabled: false }, { closingTools: close }), '');
});

t('四条硬阈值都要写进去，且顺序从沉默开始', () => {
  const got = buildResidentLine(BUDGET, { closingTools: close });
  assert.ok(got.includes('沉默满 45 秒没人说话'), got);
  assert.ok(got.includes('本轮回满 30 条（已回 3 条）'), got);
  assert.ok(got.includes('本轮消息收满 300 条（现在 12 条）'), got);
  assert.ok(got.includes('醒够 25 分钟'), got);
  assert.ok(got.includes('本轮已待满 40 分钟（兜底防挂死）'), got);
  assert.ok(got.indexOf('沉默满') < got.indexOf('本轮回满'), '顺序必须是沉默在最前');
});

t('额度行给出剩余条数（30 - 3 = 27）', () => {
  assert.ok(buildResidentLine(BUDGET, { closingTools: close }).includes('还能回 27 条'));
});

t('不限条数时换成「没有上限」的说法，不写「收满 Infinity 条」', () => {
  const got = buildResidentLine({ ...BUDGET, maxSent: Infinity }, { closingTools: close });
  assert.ok(got.includes('没有条数上限，也没有时长上限'), got);
  assert.ok(!got.includes('Infinity'), '不能把 Infinity 直接写给模型看');
  assert.ok(!got.includes('本轮回满'), '不限时不该出现「回满 N 条」');
});

t('收尾原因按命中项分别说清（兜底 / 回满 / 醒够 / 收满 / 没人说话）', () => {
  const withC = (p) => buildResidentLine({ ...BUDGET, canClose: true, ...p }, { closingTools: close });
  assert.ok(withC({ hardHit: true }).includes('到兜底时间了'));
  assert.ok(withC({ sentHit: true }).includes('本轮回满 30 条了'));
  assert.ok(withC({ timeHit: true }).includes('醒够时间了'));
  assert.ok(withC({ quotaHit: true }).includes('消息收满了'));
  assert.ok(withC({}).includes('没人说话了'));
});

t('没到量时明确「别急着收尾」', () => {
  assert.ok(buildResidentLine(BUDGET, { closingTools: close }).includes('现在还没到收尾的时候'));
});

t('收尾工具必须按 withConfig 档位取（否则会给她「两个都调」的错误暗示）', () => {
  const seen = [];
  buildResidentLine(BUDGET, { closingTools: (s) => { seen.push(s); return 'X'; } });
  assert.deepEqual(seen, ['withConfig']);
});

t('段落以两个换行结尾（和后面段落之间要留空行）', () => {
  assert.ok(buildResidentLine(BUDGET, { closingTools: close }).endsWith('\n\n'));
});

t('先发后等的顺序提示必须在（实测这条能省两三分钟）', () => {
  assert.ok(buildResidentLine(BUDGET, { closingTools: close }).includes('别一醒来就先去等'));
});

console.log('\n[3] buildPreSleepLine：软结束关闭时一个字都不占');

t('关闭时为空串', () => {
  assert.equal(buildPreSleepLine({ preSleepMs: 5000, enabled: false, closingTools: close }), '');
});

t('观察窗口分钟数按桥接计时写进文案（不再写等待工具的 timeoutMs）', () => {
  assert.ok(buildPreSleepLine({ preSleepMs: 5000, closingTools: close }).includes('观察窗口（0 分钟，桥接在计时）'));
  assert.ok(buildPreSleepLine({ preSleepMs: 180000, closingTools: close }).includes('观察窗口（3 分钟，桥接在计时）'));
});

t('分钟数是四舍五入后的整数（5 秒→0 分钟，90 秒→2 分钟，3 分钟→3）', () => {
  assert.ok(buildPreSleepLine({ preSleepMs: 5000, closingTools: close }).includes('（0 分钟，桥接在计时）'));
  assert.ok(buildPreSleepLine({ preSleepMs: 90000, closingTools: close }).includes('（2 分钟，桥接在计时）'));
  assert.ok(buildPreSleepLine({ preSleepMs: 180000, closingTools: close }).includes('（3 分钟，桥接在计时）'));
});

t('closingTools 用默认档位（不带 withConfig）', () => {
  const seen = [];
  buildPreSleepLine({ preSleepMs: 5000, closingTools: (s) => { seen.push(s); return 'Y'; } });
  assert.deepEqual(seen, [undefined]);
});

t('核心口径不能被删：有人找你说话就接话、别反复空转短等待', () => {
  const got = buildPreSleepLine({ preSleepMs: 90000, closingTools: close });
  assert.ok(got.includes('有人找你说话就直接接话'), got);
  assert.ok(got.includes('更短的静默不算观察'), '短静默不算观察，否则她会靠碎片等待刷过去');
  assert.ok(got.includes('闸门状态由桥接判定'), '要告诉她闸门状态由桥接判定，不靠模型自己猜');
});

t('以两个换行结尾', () => {
  assert.ok(buildPreSleepLine({ preSleepMs: 90000, closingTools: close }).endsWith('\n\n'));
});

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);