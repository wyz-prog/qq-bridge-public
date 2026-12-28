// bridge 纯函数工具集直测（2026-12-15 第一刀：从 bridge.js 的 main() 里搬出的 66 个零依赖纯函数）。
//
// 这批函数的共同前提是「判据保证零外部依赖」：自成一片、调用闭包=自身、不引用 main 里的任何名字。
// 所以它们能在脱离桥接运行态的情况下逐个钉输入输出 —— 这正是这批能最先搬走的原因。
// 三个模块各测代表性函数；新增函数时在这里补一条，别让它裸奔。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  serializeRouteDecision, shouldReactToTierFailure, upstreamRetryHintMs,
  upgradeGuardDecision, base64FromMaybe, parseExpireAt, isDirectedAtAi
} from '../src/bridge-pure-utils.js';
import {
  streaksFromEvents, findSplitBoundaryWarning, mimeFromBuffer, normalizePromoTiers,
  lastPeerMessageAtV2, lingxiUidOf, isProbablySafeImageFileRef, promoKindOf, buildFollowUpPrompt
} from '../src/bridge-pure-utils-more.js';
import {
  normalizeInitialPromptText, singleLineForQQ, wakeReasonSeq, emojiIdFromFileName,
  quotaProbeDelayMs, isDailyResetFailure, pad2, topImpressions, canArchiveSession,
  unreadNewerThanReplyV2, clampGapV2
} from '../src/bridge-pure-utils-misc.js';

// ── 模块一 ───────────────────────────────────────────────────────────────

test('serializeRouteDecision：选档决策字段齐全且可复现', () => {
  const r = serializeRouteDecision({
    at: 1700000000000, key: 'private:123', chain: [{ provider: 'a', model: 'x' }, 'b/y'],
    scores: [{ tier: { provider: 'a', model: 'x' }, score: 9 }], selected: { provider: 'a', model: 'x' },
    cur: 0, reason: 'health', trigger: 'routine', mode: 'apply', policyVersion: 'v3'
  });
  assert.equal(r.k, 'route');
  assert.equal(r.key, 'private:123');
  assert.equal(r.scene, 'private');
  assert.deepEqual(r.chain, ['a/x', 'b/y']);
  assert.equal(r.selected, 'a/x');
  assert.equal(r.policyVersion, 'v3');
});

test('shouldReactToTierFailure：只有别的会话也撞过才当场反应', () => {
  // 单一会话连续失败 → 仍按 capN 退避，不跳档
  assert.equal(shouldReactToTierFailure({ badRecent: 5, ownFails: 3, otherKeys: 0 }).react, false);
  // 别的会话也撞过 + 同档近期 2 次失败 → 立即把 capN 压到 1
  const r = shouldReactToTierFailure({ badRecent: 2, ownFails: 1, otherKeys: 2 });
  assert.equal(r.react, true);
  assert.equal(r.effectiveCapN, 1);
  assert.equal(shouldReactToTierFailure({ enabled: false, badRecent: 9, otherKeys: 9 }).react, false);
});

test('upstreamRetryHintMs：认上游给的恢复时间，认不出返回 0', () => {
  assert.equal(upstreamRetryHintMs('搭子账号全部在冷却中，约 36 秒后自动恢复'), 36_000);
  assert.equal(upstreamRetryHintMs('retry-after: 2'), 2_000);
  assert.equal(upstreamRetryHintMs('预计 1.5 分钟 后恢复'), 90_000);
  assert.equal(upstreamRetryHintMs('稍后再说'), 0);
});

test('upgradeGuardDecision：安静期内、并发满都拦住', () => {
  const now = 1_000_000_000;
  assert.equal(upgradeGuardDecision({ lastBadAt: now - 60_000, now }).allow, false);
  assert.equal(upgradeGuardDecision({ lastBadAt: now - 60_000, now, quietAfterFailMs: 1 }).allow, true);
  assert.equal(upgradeGuardDecision({ now, tierLoad: 3, tierCap: 3 }).allow, false);
  assert.equal(upgradeGuardDecision({ now, provLoad: 2, provCap: 2 }).allow, false);
  assert.equal(upgradeGuardDecision({ now, tierLoad: 1, tierCap: 3 }).allow, true);
});

test('base64FromMaybe：三种合法形态，其余 null', () => {
  assert.equal(base64FromMaybe('base64:// QUJD '), 'QUJD');
  assert.equal(base64FromMaybe('data:image/png;base64,QUJD'), 'QUJD');
  assert.equal(base64FromMaybe('QUJD'), 'QUJD');
  assert.equal(base64FromMaybe('http://x/y.png'), null);
  assert.equal(base64FromMaybe(null), null);
});

test('parseExpireAt：日期按北京时间当天末，秒级时间戳换算', () => {
  assert.equal(parseExpireAt('2026-12-31'), Date.parse('2026-12-31T23:59:59+08:00'));
  assert.equal(parseExpireAt(1700000000), 1700000000000);
  assert.equal(parseExpireAt(1700000000000), 1700000000000);
  assert.equal(parseExpireAt(''), 0);
});

test('isDirectedAtAi：直接问 AI 才算，普通闲聊不算', () => {
  assert.equal(isDirectedAtAi('你和 claude 比谁强'), true);
  assert.equal(isDirectedAtAi('你是真人吗'), true);
  assert.equal(isDirectedAtAi('咋不回我'), true);
  assert.equal(isDirectedAtAi('今天天气不错'), false);
});

// ── 模块二 ───────────────────────────────────────────────────────────────

test('streaksFromEvents：连击只从窗口尾部派生，不看历史累计', () => {
  assert.deepEqual(streaksFromEvents([]), { streakOk: 0, streakBad: 0 });
  assert.deepEqual(
    streaksFromEvents([{ kind: 'bad', t: 1 }, { kind: 'ok', t: 2 }, { kind: 'ok', t: 3 }]),
    { streakOk: 2, streakBad: 0 }
  );
  assert.deepEqual(
    streaksFromEvents([{ kind: 'ok', t: 1 }, { kind: 'bad', t: 2 }, { kind: 'bad', t: 3 }]),
    { streakOk: 0, streakBad: 2 }
  );
});

test('findSplitBoundaryWarning：只有逗号收尾才提醒，短句不劝合并', () => {
  assert.equal(findSplitBoundaryWarning(['你好']), null);
  assert.equal(findSplitBoundaryWarning(['好的。', '我马上到']), null);
  const w = findSplitBoundaryWarning(['我想说的是，', '其实也没啥']);
  assert.match(w, /第 1、2 条/);
  assert.match(w, /只是提醒，不拦/);
});

test('mimeFromBuffer：四类图片魔数', () => {
  assert.equal(mimeFromBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8])), 'image/png');
  assert.equal(mimeFromBuffer(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9])), 'image/jpeg');
  assert.equal(mimeFromBuffer(Buffer.from('GIF89a000000', 'ascii')), 'image/gif');
  assert.equal(mimeFromBuffer(Buffer.from('RIFF0000WEBP', 'ascii')), 'image/webp');
});

test('normalizePromoTiers：只留 provider/model 形态', () => {
  assert.deepEqual(normalizePromoTiers(['a/b', 'bad', 'c/d', '', null]), ['a/b', 'c/d']);
  assert.deepEqual(normalizePromoTiers(null), []);
});

test('lastPeerMessageAtV2：优先 lastIncomingAt，否则回扫非自己的最近一条', () => {
  assert.equal(lastPeerMessageAtV2({ lastIncomingAt: 99 }), 99);
  assert.equal(lastPeerMessageAtV2({
    recentMessages: [{ time: 5, isSelf: true }, { time: 7, isSelf: false }, { time: 9, isSelf: true }]
  }), 7);
  assert.equal(lastPeerMessageAtV2({}), 0);
});

test('lingxiUidOf：只从 cookie 的 uid= 段取', () => {
  assert.equal(lingxiUidOf('a=1; uid=U123 ; b=2'), 'U123');
  assert.equal(lingxiUidOf('a=1'), '');
});

test('isProbablySafeImageFileRef：拒绝路径/URL/协议/上跳', () => {
  assert.equal(isProbablySafeImageFileRef('abc123.jpg'), true);
  assert.equal(isProbablySafeImageFileRef('../etc/passwd'), false);
  assert.equal(isProbablySafeImageFileRef('C:/x.jpg'), false);
  assert.equal(isProbablySafeImageFileRef('http://evil/x.jpg'), false);
  assert.equal(isProbablySafeImageFileRef('file:///x'), false);
  assert.equal(isProbablySafeImageFileRef(''), false);
});

// ── 模块三 ───────────────────────────────────────────────────────────────

test('normalizeInitialPromptText：统一换行、去 BOM 与控制字符、只裁首尾', () => {
  assert.equal(normalizeInitialPromptText('\uFEFF  第一段\r\n\r\n第二段  '), '第一段\n\n第二段');
  assert.equal(normalizeInitialPromptText('a\u0007b'), 'ab');
});

test('singleLineForQQ：换行压成空格，多空格收一', () => {
  assert.equal(singleLineForQQ('  第一行\n  第二行  '), '第一行 第二行');
  assert.equal(singleLineForQQ(null), '');
});

test('wakeReasonSeq：解析 @seqNNN，非法返回 null', () => {
  assert.equal(wakeReasonSeq('atMention@seq194'), 194);
  assert.equal(wakeReasonSeq('atMention'), null);
  assert.equal(wakeReasonSeq('@seq0'), null);
});

test('emojiIdFromFileName：32 位 hex 才认', () => {
  const hex = 'f9' + 'a'.repeat(30);
  assert.equal(emojiIdFromFileName(`f9-${hex}.gif`), hex);
  assert.equal(emojiIdFromFileName('random.gif'), '');
});

test('quotaProbeDelayMs：从上次完成时刻算下次，最少 60 秒', () => {
  const now = 10_000_000;
  assert.equal(quotaProbeDelayMs(now - 5_000, now, 1_800_000), 1_795_000);
  assert.equal(quotaProbeDelayMs(now - 1_799_000, now, 1_800_000), 60_000);
});

test('isDailyResetFailure：只认按自然日重置的额度', () => {
  assert.equal(isDailyResetFailure('daily requests exceeded'), true);
  assert.equal(isDailyResetFailure('150/150 requests today'), true);
  assert.equal(isDailyResetFailure('今日请求数已用尽'), true);
  assert.equal(isDailyResetFailure('Billing daily count exceeded'), true);
  assert.equal(isDailyResetFailure('LongCat 402 Usage limit'), false);
  assert.equal(isDailyResetFailure('余额不足'), false);
});

test('pad2 / clampGapV2 / promoKindOf / canArchiveSession', () => {
  assert.equal(pad2(3), '03');
  assert.equal(pad2(12), '12');
  // clampGapV2 的上下界来自 sendCfg，缺省 min=300 / max=10000
  assert.equal(clampGapV2(999_999, {}), 10_000);
  assert.equal(clampGapV2(1, {}), 300);
  assert.equal(clampGapV2(500, { burstIntervalMinMs: 200, maxGapMs: 800 }), 500);
  assert.equal(promoKindOf('group:1'), 'group');
  assert.equal(promoKindOf('housekeeping:x'), 'housekeeping');
  assert.equal(promoKindOf('other'), '');
  assert.match(buildFollowUpPrompt('group:<group-id>', '话题'), /刚才群里/);
  assert.match(buildFollowUpPrompt('private:<qq-id>', '话题'), /刚才对方/);
  assert.match(buildFollowUpPrompt('session-xyz', '话题'), /刚才对方/);
  assert.equal(canArchiveSession('group:1'), true);
  assert.equal(canArchiveSession('private:1'), false);
  assert.equal(canArchiveSession(''), false);
});

test('topImpressions：按 lastSeenAt 取最近的 N 条（不是按插入顺序）', () => {
  const imps = {
    a: { lastSeenAt: 1 }, b: { lastSeenAt: 300 }, c: { lastSeenAt: 200 }, bad: null
  };
  const top = topImpressions(imps, 2).map(([k]) => k);
  assert.deepEqual(top, ['c', 'b']);
});

test('unreadNewerThanReplyV2：只留最后一次我方发言之后到达的', () => {
  const st = { lastAiReplyAt: 100, unread: [{ time: 50 }, { time: 150 }, { time: 120 }] };
  assert.deepEqual(unreadNewerThanReplyV2(st).map((m) => m.time), [150, 120]);
  assert.deepEqual(unreadNewerThanReplyV2({ lastAiReplyAt: 200, unread: [{ time: 1 }] }), []);
});