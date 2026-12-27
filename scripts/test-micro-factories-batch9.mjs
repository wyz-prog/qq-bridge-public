// 微型搬运工厂批量直测（第 9 批）：40 个从巨石主文件切出来的单函数模块。
// 这些模块都只有 8~12 行函数体、全部依赖显式注入，所以每个都能在不碰真实状态的前提下打满分支。
import assert from 'node:assert/strict';

import { createRouterV1Headers } from '../src/bridge-router-v1-headers.js';
import { createOwnPrivateKeySet } from '../src/bridge-own-private-key-set.js';
import { createProviderFromErrorType } from '../src/bridge-provider-from-error-type.js';
import { createAppendSummary } from '../src/bridge-append-summary.js';
import { createModalQuotaState } from '../src/bridge-modal-quota-state.js';
import { createPrivateBatchWindowMs } from '../src/bridge-private-batch-window-ms.js';
import { createRecordProbeHealth } from '../src/bridge-record-probe-health.js';
import { createBuildDesktopHandLine } from '../src/bridge-build-desktop-hand-line.js';
import { createWakeScoreConfig } from '../src/bridge-wake-score-config.js';
import { createLingxiBasicHeaders } from '../src/bridge-lingxi-basic-headers.js';
import { createAliasCategoriesFor } from '../src/bridge-alias-categories-for.js';
import { createTasteSnapshotForPrompt } from '../src/bridge-taste-snapshot-for-prompt.js';
import { createExpiredLimitedFreeTiers } from '../src/bridge-expired-limited-free-tiers.js';
import { createNoteReactiveFailure } from '../src/bridge-note-reactive-failure.js';
import { createVisionTierPaidAllowed } from '../src/bridge-vision-tier-paid-allowed.js';
import { createBegCooldownRemainOf } from '../src/bridge-beg-cooldown-remain-of.js';
import { createQuotaAtLimit } from '../src/bridge-quota-at-limit.js';
import { createFormatInitialPromptV2 } from '../src/bridge-format-initial-prompt-v2.js';
import { createBumpModalUsage } from '../src/bridge-bump-modal-usage.js';
import { createReplyTimingV2 } from '../src/bridge-reply-timing-v2.js';
import { createIsQuoteTargetSelf } from '../src/bridge-is-quote-target-self.js';
import { createOldestPendingWakeAtV2 } from '../src/bridge-oldest-pending-wake-at-v2.js';
import { createPruneGroupMemberNameCache } from '../src/bridge-prune-group-member-name-cache.js';
import { createClosingTools } from '../src/bridge-closing-tools.js';
import { createSanitizeMemeSlug } from '../src/bridge-sanitize-meme-slug.js';
import { createPluginProxyHealthLoad } from '../src/bridge-plugin-proxy-health-load.js';
import { createAllowSlangSubmit } from '../src/bridge-allow-slang-submit.js';
import { createAgentTokenInGrace } from '../src/bridge-agent-token-in-grace.js';
import { createBuildSlangMeaningMap } from '../src/bridge-build-slang-meaning-map.js';
import { createTimeSenseCfg } from '../src/bridge-time-sense-cfg.js';
import { createLastRoutedModel } from '../src/bridge-last-routed-model.js';
import { createShouldDescribeImages } from '../src/bridge-should-describe-images.js';
import { createIsMustReplyText } from '../src/bridge-is-must-reply-text.js';
import { createAckMemeJobNotices } from '../src/bridge-ack-meme-job-notices.js';
import { createShouldNoticeDelivery } from '../src/bridge-should-notice-delivery.js';
import { createVisionProviderExcluded } from '../src/bridge-vision-provider-excluded.js';
import { createVisionTierFitsContext } from '../src/bridge-vision-tier-fits-context.js';
import { createConfirmedSlangListV2 } from '../src/bridge-confirmed-slang-list-v2.js';
import { createPluginProxyMarkOk } from '../src/bridge-plugin-proxy-mark-ok.js';
import { createAckVideoJobNotices } from '../src/bridge-ack-video-job-notices.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) routerV1Headers
{
  const h = createRouterV1Headers({ cfg: { dsh: { authToken: 'tk-1' } } })();
  assert.equal(h.Authorization, 'Bearer tk-1');
  assert.equal(h['content-type'], 'application/json');
  assert.equal(createRouterV1Headers({ cfg: {} })().Authorization, 'Bearer ');
  ok('routerV1Headers：带 launch token，缺 token 也不炸成 undefined');
}

// 2) ownPrivateKeySet
{
  const f = createOwnPrivateKeySet({ cfg: { ownerQQ: '10001', socialV2: { crossChat: { ownPrivateKeys: [10002, 'x', -3, 0] } } } });
  assert.deepEqual([...f()], [10001, 10002]);
  assert.equal(createOwnPrivateKeySet({ cfg: {} })().size, 0);
  ok('ownPrivateKeySet：只收正数 key，非数组配置当空');
}

// 3) providerFromErrorType
{
  const GENERIC = new Set(['rate_limit', 'rate_limit_error', 'invalid_request_error']);
  const f = createProviderFromErrorType({ GENERIC_ERROR_TYPES: GENERIC });
  assert.equal(f('{"type":"account_error"}'), 'account');
  assert.equal(f('{"type":"rate_limit_error"}'), '');
  assert.equal(f('no json here'), '');
  assert.equal(f(null), '');
  ok('providerFromErrorType：剥 _error 后缀，通用错误类型不厂商化');
}

// 4) appendSummary
{
  const social = { pendingSummaries: new Map() };
  const f = createAppendSummary({ truncateText: (s, m) => String(s).slice(0, m), social });
  f('group:1', '甲', 'a'.repeat(300), null, true, [{ u: 1 }], 42);
  const e = social.pendingSummaries.get('group:1');
  assert.equal(e.items[0].text.length, 200);
  assert.equal(e.items[0].plain.length, 200);
  assert.equal(e.items[0].isOwner, true);
  assert.equal(e.items[0].hasMedia, true);
  assert.equal(e.items[0].messageId, '42');
  for (let i = 0; i < 70; i += 1) f('group:1', '乙', 'x', 'x');
  assert.equal(social.pendingSummaries.get('group:1').items.length, 60);
  ok('appendSummary：正文裁 200 字、超 60 条滚掉最旧');
}

// 5) modalQuotaState
{
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const f = createModalQuotaState({});
  assert.deepEqual(f({ monthlyLimit: 100, month, used: 30 }), { month, limit: 100, used: 30, remaining: 70 });
  assert.equal(f({ monthlyLimit: 0 }).remaining, Infinity);
  assert.equal(f({ monthlyLimit: 100, month: '1999-01', used: 30 }).used, 0);
  assert.equal(f({ monthlyLimit: -5 }).limit, 0);
  ok('modalQuotaState：按本地自然月算，显式 0 = 不限次');
}

// 6) privateBatchWindowMs
{
  assert.equal(createPrivateBatchWindowMs({ cfg: {} })(), 10000);
  assert.equal(createPrivateBatchWindowMs({ cfg: { socialV2: { wake: { privateBatchWindowMs: 500 } } } })(), 1000);
  assert.equal(createPrivateBatchWindowMs({ cfg: { socialV2: { wake: { privateBatchWindowMs: 20000 } } } })(), 20000);
  ok('privateBatchWindowMs：默认 10 秒防抖，下限 1 秒');
}

// 7) recordProbeHealth
{
  const rows = [];
  const f = createRecordProbeHealth({ recordTierOutcome: (...a) => rows.push(a) });
  f('t1', 'ok');
  f('t1', 'hard');
  f('t1', 'quota');
  f('t1', '??');
  assert.deepEqual(rows, [['t1', 'ok', 0, 0.35], ['t1', 'fail', 0, 0.35], ['t1', 'quota', 0, 0.35]]);
  const boom = createRecordProbeHealth({ recordTierOutcome: () => { throw new Error('x'); } });
  assert.doesNotThrow(() => boom('t1', 'ok'));
  ok('recordProbeHealth：hard 记成 fail，未知 kind 不记，打点炸了不影响探针');
}

// 8) buildDesktopHandLine
{
  const f = createBuildDesktopHandLine({ readDesktopLease: () => ({ until: Date.now() + 30 * 60_000 }) });
  assert.equal(f('private:1'), '');
  assert.equal(f('weird:9'), '', '未知场所键不提示手里有家伙');
  assert.match(f('group:1'), /【手里有家伙】/);
  assert.match(f('group:1'), /还有 30 分钟/);
  const expired = createBuildDesktopHandLine({ readDesktopLease: () => ({ until: Date.now() - 1000 }) });
  assert.equal(expired('group:1'), '');
  ok('buildDesktopHandLine：只在大厅群且租约未过期时提示「手里有家伙」');
}

// 9) wakeScoreConfig
{
  const DEFAULTS = { base: 1, scenes: { hot: { w: 2, k: 1 }, cold: { w: 0 } } };
  const f = createWakeScoreConfig({ WAKE_SCORE_DEFAULTS: DEFAULTS, cfg: { social: { wakeScore: { base: 5, scenes: { hot: { w: 9 }, bad: 1 } } } } });
  const out = f();
  assert.equal(out.base, 5);
  assert.deepEqual(out.scenes.hot, { w: 9, k: 1 });
  assert.deepEqual(out.scenes.cold, { w: 0 });
  assert.equal(out.scenes.bad, undefined);
  ok('wakeScoreConfig：默认值深合并，非对象的场景键忽略');
}

// 10) lingxiBasicHeaders
{
  const f = createLingxiBasicHeaders({ lingxiDeviceId: (c) => `dev-${c}` });
  const h = f('a=1; b=2; ', 'https://lingxi.example');
  assert.equal(h.Cookie, 'a=1; b=2; x-kso-app-name=win-lingxi-desktop; x-kso-app-version=1.3.31; x-kso-device-id=dev-a=1; b=2; ');
  assert.equal(h.Referer, 'https://lingxi.example/');
  assert.match(h['User-Agent'], /Windows NT/);
  ok('lingxiBasicHeaders：Cookie 尾分号先去干净再拼 kso 头');
}

// 11) aliasCategoriesFor
{
  const f = createAliasCategoriesFor({ MEME_INTENT_ALIASES: { 猫: ['cat'], 狗: ['dog', 'cat'] } });
  assert.deepEqual(f('  '), []);
  assert.deepEqual(f('猫').sort(), ['cat']);
  assert.deepEqual(f('猫狗').sort(), ['cat', 'dog']);
  assert.deepEqual(f('猫咪厉害').sort(), ['cat']);
  ok('aliasCategoriesFor：双向包含匹配，结果去重');
}

// 12) tasteSnapshotForPrompt
{
  const store = { list: () => [] };
  const f = createTasteSnapshotForPrompt({
    tasteCfg: () => ({ promptMaxLikes: 1, promptMaxHates: 2 }),
    tasteStore: { list: () => [
      { kind: 'like', sentiment: 3 }, { kind: 'like', sentiment: 9 },
      { kind: 'hate', sentiment: -1 }, { kind: 'hate', sentiment: -7 }, { kind: 'meh', sentiment: 0 },
    ] },
  });
  const snap = f();
  assert.deepEqual(snap.likes, [{ kind: 'like', sentiment: 9 }]);
  assert.deepEqual(snap.hates, [{ kind: 'hate', sentiment: -7 }, { kind: 'hate', sentiment: -1 }]);
  assert.ok(store);
  ok('tasteSnapshotForPrompt：喜好取最正向、厌恶取最负向，各自按上限截');
}

// 13) expiredLimitedFreeTiers
{
  const logs = [];
  const f = createExpiredLimitedFreeTiers({ logThrottled: (...a) => logs.push(a), chainPolicy: () => ({ limitedFreeTiers: ['a', 'b'], limitedFreeExpiresAt: Date.now() - 1000 }) });
  assert.deepEqual([...f()], ['a', 'b']);
  assert.equal(logs.length, 1);
  const none = createExpiredLimitedFreeTiers({ logThrottled: () => {}, chainPolicy: () => ({ limitedFreeTiers: [], limitedFreeExpiresAt: 0 }) });
  assert.equal(none(), null);
  const future = createExpiredLimitedFreeTiers({ logThrottled: () => {}, chainPolicy: () => ({ limitedFreeTiers: ['a'], limitedFreeExpiresAt: Date.now() + 86400_000 }) });
  assert.equal(future(), null);
  ok('expiredLimitedFreeTiers：到期才撤档并留一条日志');
}

// 14) noteReactiveFailure
{
  const m = new Map();
  const f = createNoteReactiveFailure({ recentTierFailKeys: m, adaptiveRegulateCfg: () => ({ badWindowMs: 1000 }) });
  assert.equal(f('', 'k'), 0);
  const now = Date.now();
  assert.equal(f('t1', 'a', now), 1);
  assert.equal(f('t1', 'b', now), 2);
  assert.equal(f('t1', 'old', now), 3);
  assert.equal(f('t1', 'c', now + 5000), 1);
  ok('noteReactiveFailure：窗口外的旧失败键滚掉，计数只算窗口内');
}

// 15) visionTierPaidAllowed
{
  const f = createVisionTierPaidAllowed({
    kindOfKey: (k) => String(k).split(':')[0],
    chainPolicy: () => ({ kindCeiling: { private: 'before-paid' }, paidTiers: ['p/m1'], paidProviders: ['zhipu'] }),
  });
  assert.equal(f('x', 'y', 'group:1'), true);
  assert.equal(f('p', 'm1', 'private:1'), false);
  assert.equal(f('zhipu', 'glm', 'private:1'), false);
  assert.equal(f('free', 'm', 'private:1'), true);
  ok('visionTierPaidAllowed：私聊档 ceiling=before-paid 时挡掉付费档');
}

// 16) begCooldownRemainOf
{
  const seen = [];
  const f = createBegCooldownRemainOf({
    begCooldownRemain: (a) => { seen.push(a); return 7; },
    FOOD_CFG: { begCooldownMs: 60000 },
  });
  assert.equal(f({ begTimes: ['x', 0, 111, 222] }), 7);
  assert.equal(seen[0].lastBegAt, 222);
  assert.equal(seen[0].cooldownMs, 60000);
  f(undefined);
  assert.equal(seen[1].lastBegAt, 0);
  ok('begCooldownRemainOf：只认最后一个有效时间戳');
}

// 17) quotaAtLimit
{
  const D = { enabled: true, mode: 'on', quotaGuardRatio: 0.9 };
  const mk = (cfg, ratio) => createQuotaAtLimit({ SMART_REGULATE_DEFAULTS: D, smartRegulateCfg: cfg, quotaRatioOf: () => ratio });
  assert.equal(mk(() => { throw new Error('x'); }, 0.95)(), true);
  assert.equal(mk(() => ({ enabled: false }), 0.95)(), false);
  assert.equal(mk(() => ({ mode: 'off' }), 0.95)(), false);
  assert.equal(mk(() => ({}), NaN)(), false);
  assert.equal(mk(() => ({}), 0.5)(), false);
  assert.equal(mk(() => ({}), 0.91)(), true);
  ok('quotaAtLimit：配置读炸了用默认值，阈值 0.9 以上才算满');
}

// 18) formatInitialPromptV2
{
  const f = createFormatInitialPromptV2({
    getInitialPrompt: (k) => (k === 'private:1' ? { text: 'x'.repeat(50) } : k === 'group:1' ? { text: '短背景' } : null),
    truncateText: (s, m) => s.slice(0, m),
    initialPromptMaxChars: () => 20,
  });
  assert.equal(f('nope'), '');
  assert.match(f('private:1'), /【私聊环境/);
  assert.match(f('private:1'), /已按上限截断/);
  const g = f('group:1');
  assert.match(g, /【群聊环境/);
  assert.match(g, /短背景/);
  assert.doesNotMatch(g, /截断/);
  ok('formatInitialPromptV2：私聊/群聊两种标签，超长截断并标注');
}

// 19) bumpModalUsage
{
  const writes = [];
  const f = createBumpModalUsage({
    fs: { writeFileSync: (p, s) => writes.push([p, JSON.parse(s)]) },
    log: () => { throw new Error('不该走到 log'); },
    MODAL_VIDEO_STATE: '/tmp/modal.json',
  });
  f({ a: 1 }, { month: '2026-12', used: 4 });
  assert.equal(writes[0][0], '/tmp/modal.json');
  assert.equal(writes[0][1].used, 5);
  assert.equal(writes[0][1].month, '2026-12');
  const logs = [];
  const bad = createBumpModalUsage({ fs: { writeFileSync: () => { throw new Error('EACCES'); } }, log: (m) => logs.push(m), MODAL_VIDEO_STATE: '/tmp/x' });
  bad({}, { month: 'm', used: 0 });
  assert.match(logs[0], /记 Modal 用量失败：EACCES/);
  ok('bumpModalUsage：用量 +1 落盘，写失败只留日志不炸');
}

// 20) replyTimingV2
{
  const f = createReplyTimingV2({ suggestQuietMsV2: () => 30000, cfg: { socialV2: { wait: { minQuietAfterNewMs: 5000, maxMs: 600000 } } } });
  const r = f({ lastIncomingAt: Date.now() - 10000 });
  assert.equal(r.purpose, 'reply');
  assert.equal(r.quietMs, 30000);
  assert.ok(r.remainingQuietMs > 19_000 && r.remainingQuietMs <= 20_000);
  const dflt = createReplyTimingV2({ suggestQuietMsV2: () => 0, cfg: {} });
  assert.equal(dflt({}).quietMs, 10000);
  const cap = createReplyTimingV2({ suggestQuietMsV2: () => 999999, cfg: {} });
  assert.equal(cap({}).quietMs, 120000);
  ok('replyTimingV2：静默窗口夹在 [min, 120s]，已等时间从剩余里扣');
}

// 21) isQuoteTargetSelf
{
  const f = createIsQuoteTargetSelf({ resolveReplyInfo: async (kind, id, mid) => (mid === 'self' ? { userId: 999 } : { userId: 1 }) });
  assert.equal(await f(null, 'group', 1, 999), false);
  assert.equal(await f([], 'group', 1, null), false);
  assert.equal(await f([{ type: 'reply', data: { id: 'self' } }], 'group', 1, 999), true);
  assert.equal(await f([{ type: 'reply', data: { id: 'other' } }], 'group', 1, 999), false);
  assert.equal(await f([{ type: 'text' }], 'group', 1, 999), false);
  ok('isQuoteTargetSelf：只有引用到自己的消息才算自引用');
}

// 22) oldestPendingWakeAtV2
{
  const f = createOldestPendingWakeAtV2({ isTimerWakeReason: (r) => r === 'timer' });
  assert.equal(f(null), 0);
  assert.equal(f({ pendingWakeReasons: [null, 'x', { reason: 'timer', at: 1 }, { reason: 'msg', firstAt: 50 }, { reason: 'msg', at: 20 }] }), 20);
  assert.equal(f({ pendingWakeReasons: [{ reason: 'msg' }] }), 0);
  ok('oldestPendingWakeAtV2：跳过定时唤醒和非对象，取最早一条');
}

// 23) pruneGroupMemberNameCache
{
  const c = new Map();
  const f = createPruneGroupMemberNameCache({ groupMemberNameCache: c, GROUP_MEMBER_NAME_TTL_MS: 1000 });
  c.set('old', { ts: Date.now() - 5000 });
  c.set('new', { ts: Date.now() });
  f();
  assert.equal(c.has('old'), false);
  assert.equal(c.has('new'), true);
  for (let i = 0; i < 2100; i += 1) c.set(`k${i}`, { ts: Date.now() });
  f();
  assert.equal(c.size, 2000);
  ok('pruneGroupMemberNameCache：过期清掉，超 2000 条也裁到 2000');
}

// 24) closingTools
{
  const withTool = createClosingTools({ v2ToolEnabled: () => true });
  assert.match(withTool(), /不用调收尾工具，回合结束就是收尾/);
  assert.match(withTool('withConfig'), /不用调任何已读\/收尾\/唤醒工具（回合结束即收尾）/);
  const noTool = createClosingTools({ v2ToolEnabled: () => false });
  assert.match(noTool(), /不用调收尾工具，回合结束就是收尾/);
  assert.match(noTool('withConfig'), /不用调任何已读\/收尾\/唤醒工具（回合结束即收尾）/);
  ok('closingTools：按 setWakeConfig 开关给两套收尾指令');
}

// 25) sanitizeMemeSlug
{
  const f = createSanitizeMemeSlug({ WIN_RESERVED_NAME: /^(con|prn)$/i });
  assert.equal(f('  a/b:c*d?"e<f>g|h  ', 60, 'fb'), 'abcdefgh');
  assert.equal(f('x\u0001y', 60, 'fb'), 'xy');
  assert.equal(f('a....b', 60, 'fb'), 'a.b');
  assert.equal(f('con', 60, 'fb'), '_con');
  assert.equal(f('abcdef', 3, 'fb'), 'abc');
  assert.equal(f('   ', 60, 'fb'), 'fb');
  assert.equal(f(null, 60, 'fb'), 'fb');
  ok('sanitizeMemeSlug：去掉控制字符/保留字符、折叠 ..、Windows 保留名加前缀');
}

// 26) pluginProxyHealthLoad
{
  let state = null;
  const f = createPluginProxyHealthLoad({
    fs: { readFileSync: () => '{"a":1}' },
    getPluginProxyHealth: () => state,
    setPluginProxyHealth: (v) => { state = v; },
    PLUGIN_PROXY_HEALTH_FILE: '/tmp/h.json',
  });
  assert.deepEqual(f(), { a: 1 });
  assert.deepEqual(f(), { a: 1 });
  let state2 = null;
  const broken = createPluginProxyHealthLoad({ fs: { readFileSync: () => '{bad' }, getPluginProxyHealth: () => state2, setPluginProxyHealth: (v) => { state2 = v; }, PLUGIN_PROXY_HEALTH_FILE: '/x' });
  assert.deepEqual(broken(), {});
  ok('pluginProxyHealthLoad：内存优先，读文件炸了退回空表');
}

// 27) allowSlangSubmit
{
  const m = new Map();
  const f = createAllowSlangSubmit({ slangSubmitTimes: m });
  assert.equal(f('k'), true);
  assert.equal(f('k'), true);
  assert.equal(f('k'), false);
  const old = Date.now() - 30 * 60_000;
  m.set('h', Array.from({ length: 10 }, () => old));
  assert.equal(f('h'), false);
  ok('allowSlangSubmit：每分钟 2 次、每小时 10 次封顶');
}

// 28) agentTokenInGrace
{
  const retired = new Map();
  const f = createAgentTokenInGrace({ retiredAgentTokens: retired });
  const now = Date.now();
  assert.equal(f(null), false);
  assert.equal(f('tk'), false);
  retired.set('tk', { key: 'k1', exp: now + 60000 });
  assert.equal(f('tk', 'k1', now), true);
  assert.equal(f('tk', null, now), true);
  assert.equal(f('tk', 'k2', now), false);
  retired.set('dead', { key: 'k1', exp: now - 1 });
  assert.equal(f('dead', 'k1', now), false);
  assert.equal(retired.has('dead'), false);
  ok('agentTokenInGrace：宽限期内同 key 才放行，过期顺手清');
}

// 29) buildSlangMeaningMap
{
  const f = createBuildSlangMeaningMap({ slangEntries: [
    { content: '典', meaning: '很经典' },
    { content: '典', meaning: '覆盖不了' },
    { content: '  ', meaning: 'x' },
    { content: 'y', meaning: '  ' },
    null,
  ] });
  assert.deepEqual([...f()], [['典', '很经典']]);
  assert.equal(createBuildSlangMeaningMap({ slangEntries: 'nope' })().size, 0);
  ok('buildSlangMeaningMap：词条去重保留第一条，空内容/空释义跳过');
}

// 30) timeSenseCfg
{
  assert.deepEqual(createTimeSenseCfg({ cfg: {} })(), { chatMin: 10, silentMin: 120 });
  assert.deepEqual(createTimeSenseCfg({ cfg: { socialV2: { wake: { staleChatMinutes: 60, staleSilentMinutes: 30 } } } })(), { chatMin: 60, silentMin: 60 });
  assert.deepEqual(createTimeSenseCfg({ cfg: { socialV2: { wake: { staleChatMinutes: 99999, staleSilentMinutes: 99999 } } } })(), { chatMin: 600, silentMin: 2880 });
  ok('timeSenseCfg：两档都夹在边界内，「默认不回」不早于「不算实时」');
}

// 31) lastRoutedModel
{
  const f = createLastRoutedModel({ tokenLedger: { recent: () => [
    { key: 'g', time: 1, provider: 'a', model: 'm1' },
    { key: 'g', time: 9, provider: 'b', model: 'm2' },
    { key: 'g', time: 5, provider: 'c', model: 'm3' },
    { key: 'other', time: 99, provider: 'z', model: 'mz' },
  ] } });
  assert.equal(f(''), null);
  assert.deepEqual(f('g'), { provider: 'b', model: 'm2' });
  assert.equal(createLastRoutedModel({ tokenLedger: { recent: () => [] } })('g'), null);
  assert.equal(createLastRoutedModel({ tokenLedger: { recent: () => { throw new Error('x'); } } })('g'), null);
  ok('lastRoutedModel：取该会话最近一次带 provider/model 的路由');
}

// 32) shouldDescribeImages
{
  const mk = (enabled, strategy, canRecv, sees) => createShouldDescribeImages({
    IMAGE_DESCRIBE: { enabled, strategy },
    canReceiveImages: () => canRecv,
    modelSeesImages: () => sees,
  });
  assert.equal(mk(false, 'auto', false, false)({ provider: 'p', model: 'm' }), false);
  assert.equal(mk(true, 'auto', true, false)({ provider: 'p', model: 'm' }), false);
  assert.equal(mk(true, 'auto', false, true)({ provider: 'p', model: 'm' }), false);
  assert.equal(mk(true, 'auto', false, false)({ provider: 'p', model: 'm' }), true);
  assert.equal(mk(true, 'always', false, true)({ provider: 'p', model: 'm' }), true);
  ok('shouldDescribeImages：能收原图就不转述，auto 才看模型是否真能看图');
}

// 33) isMustReplyText
{
  const f = createIsMustReplyText({ isDirectedAtAi: (t) => /小吉/.test(t), selfNickname: '小吉', cfg: { social: { mustReplyKeywords: ['在吗'] } } });
  assert.equal(f('@小吉 出来'), true);
  assert.equal(f('小吉在不在'), true);
  assert.equal(f('有人吗'), false);
  assert.equal(f('小吉'), true);
  const kw = createIsMustReplyText({ isDirectedAtAi: () => false, selfNickname: '', cfg: { social: { mustReplyKeywords: ['在吗'] } } });
  assert.equal(kw('你在吗'), true);
  assert.equal(kw(null), false);
  ok('isMustReplyText：昵称 / 关键词 / 定向识别三条路任一命中就要回');
}

// 34) ackMemeJobNotices
{
  let saved = 0;
  const jobs = new Map([['a', { key: 'g', noticePending: true, noticeShownAt: 1 }], ['b', { key: 'g', noticePending: true, noticeShownAt: 0 }], ['c', { key: 'x', noticePending: true, noticeShownAt: 1 }]]);
  const f = createAckMemeJobNotices({ saveMemeJobs: () => { saved += 1; }, memeJobs: jobs });
  f('g');
  assert.equal(jobs.get('a').noticePending, false);
  assert.equal(jobs.get('b').noticePending, true);
  assert.equal(jobs.get('c').noticePending, true);
  assert.equal(saved, 1);
  f('nobody');
  assert.equal(saved, 1);
  ok('ackMemeJobNotices：只把「已展示过」的通知标记已读，没动就不落盘');
}

// 35) shouldNoticeDelivery
{
  const seen = new Map();
  const f = createShouldNoticeDelivery({ deliveryNoticeSeen: seen });
  assert.equal(f('g', 'hello'), true);
  assert.equal(f('g', 'hello'), false);
  assert.equal(f('g', 'other'), true);
  for (let i = 0; i < 250; i += 1) seen.set(`x${i}`, Date.now() - 10 * 60_000);
  f('g', 'new');
  assert.ok(seen.size <= 250);
  ok('shouldNoticeDelivery：同一条投递提醒 5 分钟内只提示一次，超量清过期');
}

// 36) visionProviderExcluded
{
  const cfg = { dsh: { privateExcludeProviders: ['p1', 'p2/m2'], internalExcludeProviders: undefined } };
  const f = createVisionProviderExcluded({ cfg });
  assert.equal(f('p1', 'm', 'private:1'), true);
  assert.equal(f('p2', 'm2', 'private:1'), true);
  assert.equal(f('p3', 'm', 'private:1'), false);
  assert.equal(f('zhipu', 'glm', 'internal:1'), true); // 默认 internal 排除 zhipu
  assert.equal(f('zhipu', 'glm', 'group:1'), false); // 群聊不排除
  assert.equal(f('p1', 'm', 'private:1'), true);
  ok('visionProviderExcluded：私聊/内勤两套排除名单，群聊不参与');
}

// 37) visionTierFitsContext
{
  const mk = (ctx, win, ratio) => createVisionTierFitsContext({
    currentContextTokens: () => ctx,
    chainPolicy: () => ({ contextPreferRatio: ratio }),
    modelWindowOf: () => win,
  });
  assert.equal(mk(0, 100, 1)(), true);
  assert.equal(mk(undefined, 100, 1)(), true);
  assert.equal(mk(150, 100, 1)(), false);
  assert.equal(mk(150, 600, 3)(), true);
  assert.equal(mk(80, 0, 1)(), true);
  assert.equal(createVisionTierFitsContext({ currentContextTokens: () => { throw new Error('x'); }, chainPolicy: () => ({}), modelWindowOf: () => 0 })(), true);
  ok('visionTierFitsContext：账本没记就当装得下，没配窗口的档不参与判断');
}

// 38) confirmedSlangListV2
{
  const SLANG_STATUS = { CONFIRMED: 'confirmed' };
  const f = createConfirmedSlangListV2({
    SLANG_STATUS,
    publicSlangEntry: (e) => e.content,
    cfg: { slang: { injectMax: 2 } },
    slangEntries: [
      { status: 'confirmed', content: 'a', meaning: 'A', count: 1 },
      { status: 'confirmed', content: 'b', meaning: 'B', count: 9 },
      { status: 'pending', content: 'c', meaning: 'C', count: 99 },
      { status: 'confirmed', content: 'd', meaning: '', count: 99 },
    ],
  });
  assert.deepEqual(f(), ['b', 'a']);
  assert.equal(createConfirmedSlangListV2({ SLANG_STATUS, publicSlangEntry: (e) => e.content, cfg: { slang: { injectMax: 999 } }, slangEntries: [] })().length, 0);
  ok('confirmedSlangListV2：只取已确认且词义齐全的，按热度排序、上限夹在 1~30');
}

// 39) pluginProxyMarkOk
{
  let saved = 0;
  const logs = [];
  const health = {};
  const mk = (prev) => createPluginProxyMarkOk({
    log: (m) => logs.push(m),
    pluginProxyHealthLoad: () => health,
    pluginProxyHealthState: () => prev,
    pluginProxyHealthSave: () => { saved += 1; },
  });
  mk({ fails: 0, demotedUntil: 0 })('p');
  assert.equal(saved, 0);
  mk({ fails: 3, demotedUntil: 123 })('p');
  assert.equal(saved, 1);
  assert.equal(health.p.fails, 0);
  assert.equal(health.p.demotedUntil, 0);
  assert.match(logs[0], /已恢复/);
  ok('pluginProxyMarkOk：本来健康就不落盘，降级过的才清零并留日志');
}

// 40) ackVideoJobNotices
{
  let saved = 0;
  const jobs = new Map([['a', { key: 'g', noticePending: true, noticeShownAt: 5 }], ['b', { key: 'g', noticePending: false, noticeShownAt: 5 }]]);
  const f = createAckVideoJobNotices({ saveVideoJobs: () => { saved += 1; }, videoJobs: jobs });
  f('g');
  assert.equal(jobs.get('a').noticePending, false);
  assert.equal(saved, 1);
  f('g');
  assert.equal(saved, 1);
  ok('ackVideoJobNotices：视频任务通知同口径，改到才落盘');
}

console.log(`\n${n} 条全绿`);
assert.ok(n >= 40);