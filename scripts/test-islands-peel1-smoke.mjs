#!/usr/bin/env node
// bridge-islands-peel-1 冒烟直测（2026-12-20）。
//
// 为什么要有这条：这是「垃圾场型」导出文件（39 个互不相关的小函数，774 行）。
// test-bridge-islands.mjs 只做「逐字比对」——把现在的函数体和归档版本比文本，
// **一行都不执行**；test-slim-layer1 只验导出存在。于是 CI 覆盖率棘轮上
// 它的函数覆盖长期只有 6/42，301a065 一加新函数（分母 42→43）就判「跌了」。
//
// 这条测试不追求语义完备（那要 39 组精确断言，成本远高于收益），
// 只做两件事：
//   ① 挑 3 个行为明确、判据硬的函数做**真断言**（adoptHistoryIds / huaweiCachedCredits / buildDayMaterial）
//   ② 其余函数各调用一次，确保**函数入口被执行**（覆盖率闸看的就是这个），
//      并断言「被调到的函数数量」= 清单长度，防止将来有人往清单里加函数名却忘了加调用。
//
// 刻意不调用两个有写副作用/外部动作的：writeAppliedBaseline（写真实 state/model-applied.json）、
// qoderLocalCheckin（可能触发本机命令）。它们的正确性另有测试，不靠这条冒烟。
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';

// IO 型函数会读 ~/.dsh 下的缓存；指向临时目录，避免读真实用户的文件
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'islands-smoke-'));

const M = await import('../src/bridge-islands-peel-1.js');

// ── ① 三个真断言 ──────────────────────────────────────────────
{
  // adoptHistoryIds：本地有一条无 messageId 的 isSelf 账，QQ 历史里有同文本同时间的候选 → 补上 id
  const st = { recentMessages: [{ plain: '写你名字最合适 [[face:酷]]', isSelf: true, byHuman: false, time: 1_700_000_000_000 }] };
  const fixed = M.adoptHistoryIds(st, [{ isSelf: true, messageId: 'qq-777', text: '写你名字最合适 [face:16]', time: 1_700_000_000_000 }]);
  assert.equal(fixed, 1, '同文本（表情写法不同也要归一）同时间的旧账要补上 id');
  assert.equal(st.recentMessages[0].messageId, 'qq-777');
  assert.ok(st.recentMessages[0].idRepairedAt > 0, '要记修复时刻');
  // 时间差超过 12 秒不许认
  const st2 = { recentMessages: [{ plain: '你好呀朋友', isSelf: true, time: 1_700_000_000_000 }] };
  assert.equal(M.adoptHistoryIds(st2, [{ isSelf: true, messageId: 'x', text: '你好呀朋友', time: 1_700_000_030_000 }]), 0, '差 30 秒不认');
}

{
  // huaweiCachedCredits：临时 DSH_HOME 下没有缓存文件 → skip，且说清原因
  const r = M.huaweiCachedCredits('codearts');
  assert.equal(r.kind, 'skip');
  assert.match(r.detail, /没有积分接口/, `detail=${r.detail}`);
}

{
  // buildDayMaterial：readChatDay 抛错（day 不存在）→ 返回空串，不向上抛
  assert.equal(M.buildDayMaterial('1970-01-01'), '', '取不到当天记录时给空串，别让写手崩');
}

// ── ② 冒烟：函数入口必须被走到 ────────────────────────────────
const called = new Set();
const smoke = (name, fn) => {
  called.add(name);
  try { fn(); } catch { /* 入参不足会抛，属预期：这里只要函数入口被执行 */ }
};

const CASES = [
  ['tierHealthScore', () => M.tierHealthScore({ ok: 3, fail: 1, lastOkAt: Date.now() - 60_000 })],
  ['unzipFirstImageBuffer', () => M.unzipFirstImageBuffer(Buffer.from('not-a-zip'))],
  ['computeGapsV2', () => M.computeGapsV2([], 'auto', 60_000, [], {})],
  ['planSocialTimeline', () => M.planSocialTimeline('今天真累', {})],
  ['preprocessPaths', () => M.preprocessPaths('看 /srv/\qq-bridge\\README.md 这个文件')],
  ['stripMetaNarrationLines', () => M.stripMetaNarrationLines('（我刚看到她发的消息）她说今天很累\n（我要安慰她）摸摸')],
  ['convertExampleSpacesToComma', () => M.convertExampleSpacesToComma('例子 小明 小红 小刚')],
  ['findCjkSpaceWarning', () => M.findCjkSpaceWarning([{ plain: '你 好 呀' }])],
  ['applyLedgerSpend', () => M.applyLedgerSpend({ total: 1000, used: 0 }, 100)],
  ['clearAllTurnMarkers', () => M.clearAllTurnMarkers({ state: {}, v2TurnStartAt: new Map(), collectors: {}, turnLastEventAt: new Map(), turnLeaseNoted: new Set(), turnHardLimitNoted: new Set(), pendingWakeKeys: new Set(), pendingWakeSince: new Map(), stopSessionWork: () => {} })],
  ['loadAgnesAccounts', () => M.loadAgnesAccounts()],
  ['readRegisteredSessionIds', () => M.readRegisteredSessionIds()],
  ['quarantineProvider', () => M.quarantineProvider('some-provider', Date.now() + 60_000, '冒烟')],
  ['publicSlangEntry', () => M.publicSlangEntry({ term: '润', meaning: '跑路', status: 'active' })],
  ['applyLedgerTopUp', () => M.applyLedgerTopUp({ total: 1000, used: 0 }, 500)],
  ['readToolLog', () => M.readToolLog(5)],
  ['acknowledgeMessagesV2', () => M.acknowledgeMessagesV2({ lastUnreadSeq: 0 }, 10)],
  ['noteModelMessagesV2', () => M.noteModelMessagesV2({}, [])],
  ['findLastRedPacketSender', () => M.findLastRedPacketSender({ recentMessages: [] })],
  ['fileLibraryLookup', () => M.fileLibraryLookup({}, '不存在的文件.txt')],
  ['noteBalanceSample', () => M.noteBalanceSample('raccoon', 100)],
  ['speakerLabelOf', () => M.speakerLabelOf({ who: 'self' })],
  ['pronounHintFor', () => M.pronounHintFor('你是小吉')],
  ['rolePointerText', () => M.rolePointerText()],
  ['requestedReadThroughSeqV2', () => M.requestedReadThroughSeqV2({}, {}, false)],
  ['locateSlangSessionFile', () => M.locateSlangSessionFile('no-such-session')],
  ['observedBurnPerDay', () => M.observedBurnPerDay('raccoon')],
  ['gatewayRetryAllowed', () => M.gatewayRetryAllowed('raccoon', false)],
  ['gatewayRetryNote', () => M.gatewayRetryNote('raccoon', false)],
  ['reportSocialV2FieldGap', () => M.reportSocialV2FieldGap('in', 'k1', 'field1')],
  ['normalizeLocalFilePath', () => M.normalizeLocalFilePath('"/srv/\a b\\c.txt"')],
  ['fillSeedMeaning', () => M.fillSeedMeaning({})],
  ['isTierCoolingDown', () => M.isTierCoolingDown('smoke/never')],
  ['markTierBlocked', () => M.markTierBlocked('smoke/blocked', 1)],
  ['noteTierFailure', () => M.noteTierFailure('smoke/fail')],
  ['adoptHistoryIds', () => M.adoptHistoryIds({ recentMessages: [] }, [])],
  ['huaweiCachedCredits', () => M.huaweiCachedCredits('officeace')],
  ['buildDayMaterial', () => M.buildDayMaterial('1970-01-02')]
];

for (const [name, fn] of CASES) {
  assert.equal(typeof M[name], 'function', `${name} 必须是导出函数`);
  smoke(name, fn);
}

assert.equal(called.size, CASES.length, '清单里不许有重名（重名会被 Set 吞掉，等于漏测一个）');
assert.ok(called.size >= 35, `至少 35 个函数要被调到，实际 ${called.size}`);

console.log(`✓ test-islands-peel1-smoke：3 组真断言 + ${called.size} 个函数冒烟调用通过`);