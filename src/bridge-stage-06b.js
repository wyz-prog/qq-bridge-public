import { text, face } from '@snowluma/sdk';
import { createBuildSdkOutSegments } from './bridge-build-sdk-out-segments.js';
import { splitFaceText, describeIncomingFace, loadFaceTable } from './qq-face-lib.js';
import { getFaceTable, segmentsToText, setFaceTable } from './message-segments.js';
import { stripUnknownFaceTags, noteOutboundAudit, normalizeSpeakerIdsV2 } from './bridge-islands-peel-2.js';
import { pushSdkSegs, upstreamRetryHintMs, isDirectedAtAi } from './bridge-pure-utils.js';
import { escapeCqText } from './text/text-guards.js';
import { createCleanOutbound } from './bridge-clean-outbound.js';
import { sanitizeOutbound, describeHits } from './outbound/outbound-guard.js';
import { log, logThrottled } from './bridge-log.js';
import { stripMetaNarrationLines, quarantineProvider, tierHealthScore, speakerLabelOf, pronounHintFor, convertExampleSpacesToComma } from './bridge-islands-peel-1.js';
import { createSendBurstToQQ } from './bridge-send-burst.js';
import { focusBusyAt } from './plan/plan-shadow.js';
import { guardEgress, openRecallWindow } from './egress-guard-lib.js';
import { recentSendLedger, lastSendFailed, messageMediaStore, gwProviderRpm, gwProviderInflight, modelTierCooldown, tierThrottleStreak, pluginProxySessions, pluginProxyWaiters, modelTierQuarantine, sessionModelCache, tierHealth, modelChainCursor, tierCapPenalty, providerCapPenalty, initialPrompts, groupMemberIdsCache, groupMemberNameCache, replyInfoCache, modelFailureCooldown, collectors, inboundShield } from './bridge-state.js';
import { randInt, providerOf, normalizeInitialPromptText, atMemberLabel, normalizeAtName, intimacyCurrentOfV2 } from './bridge-pure-utils-misc.js';
import { createRefreshGroupMuteV2 } from './bridge-refresh-group-mute-v2.js';
import { createCacheModelMedia } from './bridge-cache-model-media.js';
import { default as fs } from 'node:fs';
import { default as crypto } from 'node:crypto';
import { default as path } from 'node:path';
import { mediaCacheExt, streaksFromEvents, snapshotReadStateV2, muteStatusText, lastPeerMessageAtV2, proactiveHasReasonV2 } from './bridge-pure-utils-more.js';
import { createToModelMedia } from './bridge-to-model-media.js';
import { sniffImage, normalizeImageForModel } from './media-normalize.js';
import { createWithFaceImages } from './bridge-with-face-images.js';
import { createFetchMediaData } from './bridge-media-fetch.js';
import { createFindMessageMedia } from './bridge-find-message-media.js';
import { createGatewayLimits } from './bridge-gateway-limits.js';
import { createGatewayAcquire } from './bridge-gateway-acquire.js';
import { createCoolDownTier } from './bridge-cool-down-tier.js';
import { createRouterV1Headers } from './bridge-router-v1-headers.js';
import { createPluginSessionChat } from './bridge-plugin-session-chat.js';
import { unwrap } from './dsh/dsh-client.js';
import { flattenPrompt } from './bridge-text-utils.js';
import { createLingxiPluginAction } from './bridge-lingxi-plugin-action.js';
import { default as http } from 'node:http';
import { createQuarantineTierUntil } from './bridge-quarantine-tier-until.js';
import { isRateOnlyFailure as isRateOnly } from './quota-scope-policy.js';
import { createRecordServeSuccessFor } from './bridge-record-serve-success-for.js';
import { createRecordTierOutcome } from './bridge-record-tier-outcome.js';
import { createQuotaAtLimit } from './bridge-quota-at-limit.js';
import { SMART_REGULATE_DEFAULTS } from './bridge-pure.js';
import { createHealthSnapshot } from './bridge-health-snapshot.js';
import { createModelChainIndexOf } from './bridge-model-chain-index-of.js';
import { createConcurrencySnapshot } from './bridge-concurrency-snapshot.js';
import { createModelPickerSnapshot } from './bridge-model-picker-snapshot.js';
import { createReconcileSessionTitles } from './bridge-reconcile-session-titles.js';
import { createRefreshAllDefaultWakeConfigsV2 } from './bridge-refresh-all-default-wake-configs-v2.js';
import { describePreSleepBlock as _describePreSleepBlock } from './social/social-resident-prompt.js';
import { isPreSleepWaitBlockedByState } from './social/social-wake-rules.js';
import { createApplyRepeatGuardV2 } from './bridge-apply-repeat-guard-v2.js';
import { isDuplicateSend } from './repeat-guard.js';
import { createSpeakGateBlockV2 } from './bridge-speak-gate-block-v2.js';
import { resolveSpeakConfig, shouldRequireSpeech, speakBlockMessage } from './wake/wake-speech.js';
import { createEnsureWakeableV2 } from './bridge-ensure-wakeable-v2.js';
import { isWakeableV2 as _isWakeableV2, refreshDefaultWakeConfigV2 as _refreshDefaultWakeConfigV2 } from './social/social-wake-config.js';
import { createSetInitialPrompt } from './bridge-set-initial-prompt.js';
import { createFormatParticipationV2 } from './bridge-format-participation-v2.js';
import { createSuggestQuietMsV2 } from './bridge-suggest-quiet-ms-v2.js';
import { looksLikeUnfinished } from './v2-wait.js';
import { createEnterActive } from './bridge-enter-active.js';
import { createCleanupSocialForModeChange } from './bridge-cleanup-social-for-mode-change.js';
import { createFlushSummaries } from './bridge-flush-summaries.js';
import { createCurrentRoleHintV2 } from './bridge-current-role-hint-v2.js';
import { GEN1_ROLE_LINE_RE } from './role-card.js';
import { createAssertGroupMember } from './bridge-assert-group-member.js';
import { createResolveGroupMemberName } from './bridge-resolve-group-member-name.js';
import { createResolveAtTargetV2 } from './bridge-resolve-at-target-v2.js';
import { createResolveReplyInfo } from './bridge-reply-info.js';
import { createResolveReplyTargetV2 } from './bridge-resolve-reply-target-v2.js';
import { createAppendFeedbackEntry } from './bridge-append-feedback-entry.js';
import { createReplyTimingV2 } from './bridge-reply-timing-v2.js';
import { createSelfIdentityTextV2 } from './bridge-self-identity-text-v2.js';
import { createSendWakePromptV2 } from './bridge-wake-send.js';
import { describeCooldown } from './food-bank.js';
import { shouldSuppressWake, isDeepSleep } from './deep-sleep-lib.js';
import { ambientCooldownMs, shouldSkipAmbientWake, isAmbientWakeReason } from './wake/wake-cooldown.js';
import { createBusyReasonV2 } from './bridge-busy-reason-v2.js';
import { createOldestPendingWakeAtV2 } from './bridge-oldest-pending-wake-at-v2.js';
import { createSetupSleepTimerV2 } from './bridge-setup-sleep-timer-v2.js';
import { createEmotionProactiveFactorV2 } from './bridge-emotion-proactive-factor-v2.js';
import { createScheduleProactiveCheckV2 } from './bridge-proactive-check.js';
import { wakeThrottle } from './group-budget.js';
import { resolveAffinityConfig } from './affinity/affinity-lib.js';
import { createClearAllSocialV2Timers } from './bridge-clear-all-social-v2-timers.js';
import { createQuotaProbeTargets } from './bridge-quota-probe-targets.js';
import { isInboundRedactEnabled, restorePii } from './pii-shield.js';
import { createEnsureFaceTableReadySync } from './bridge-ensure-face-table-ready-sync.js';
import { createPruneMediaCache } from './bridge-prune-media-cache.js';
// 阶段函数：runStage06b（原 D:/qq-bridge-split/src/bridge-stage-06.js L973~L1422，共 450 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage06b(__ctx) {
  const { scope } = __ctx;
function redactKnownTokensOnly(text) {
    let s = String(text ?? '');
    for (const token of scope.KNOWN_AGENT_TOKENS) {
      if (token && s.includes(token)) s = s.split(token).join('***');
    }
    return s;
  }
  scope.redactKnownTokensOnly = redactKnownTokensOnly;
function buildSdkOutSegments(...args) {
    if (!scope.buildSdkOutSegmentsImpl) scope.buildSdkOutSegmentsImpl = createBuildSdkOutSegments({ splitFaceText: splitFaceText, getFaceTable: getFaceTable, stripUnknownFaceTags: stripUnknownFaceTags, pushSdkSegs: pushSdkSegs, face: face, text: text, escapeCqText: escapeCqText, ensureFaceTableReadySync: scope.ensureFaceTableReadySync, FACE_MAX_PER_MSG: scope.FACE_MAX_PER_MSG });
    return scope.buildSdkOutSegmentsImpl(...args);
  }
  scope.buildSdkOutSegments = buildSdkOutSegments;
function cleanOutbound(...args) {
    if (!scope.cleanOutboundImpl) scope.cleanOutboundImpl = createCleanOutbound({ sanitizeOutbound: sanitizeOutbound, log: log, describeHits: describeHits, noteOutboundAudit: noteOutboundAudit, stripMetaNarrationLines: stripMetaNarrationLines, outboundOptions: scope.outboundOptions , appendActivity: scope.appendActivity});
    return scope.cleanOutboundImpl(...args);
  }
  scope.cleanOutbound = cleanOutbound;
function sendBurstToQQ(...args) {
    if (!scope.sendBurstToQQImpl) scope.sendBurstToQQImpl = createSendBurstToQQ({ guardEgress: guardEgress, openRecallWindow: openRecallWindow, recentSendLedger: recentSendLedger, log: log, lastSendFailed: lastSendFailed, randInt: randInt, captureSendGuard: scope.captureSendGuard, cleanOutbound: scope.cleanOutbound, redactKnownTokensOnly: scope.redactKnownTokensOnly, buildSdkOutSegments: scope.buildSdkOutSegments, saveSendLedgerSoon: scope.saveSendLedgerSoon, bot: scope.bot , getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } , STATE_DIR: scope.STATE_DIR, withTimeout: scope.withTimeout, SEND_TIMEOUT_MS: scope.SEND_TIMEOUT_MS, sleep: scope.sleep, cfg: scope.cfg, isDuplicateSend: isDuplicateSend, appendActivity: scope.appendActivity });
    return scope.sendBurstToQQImpl(...args);
  }
  scope.sendBurstToQQ = sendBurstToQQ;
async function refreshGroupMuteV2(...args) {
    if (!scope.refreshGroupMuteV2Impl) scope.refreshGroupMuteV2Impl = createRefreshGroupMuteV2({ log: log, getSocialV2State: scope.getSocialV2State, queryGroupMuteV2: scope.queryGroupMuteV2, saveSocialV2State: scope.saveSocialV2State, MUTE_QUERY_TTL_MS: scope.MUTE_QUERY_TTL_MS });
    return scope.refreshGroupMuteV2Impl(...args);
  }
  scope.refreshGroupMuteV2 = refreshGroupMuteV2;
function cacheModelMedia(...args) {
    if (!scope.cacheModelMediaImpl) scope.cacheModelMediaImpl = createCacheModelMedia({ fs: fs, crypto: crypto, path: path, mediaCacheExt: mediaCacheExt, log: log, pruneMediaCache: scope.pruneMediaCache, MEDIA_CACHE_DIR: scope.MEDIA_CACHE_DIR });
    return scope.cacheModelMediaImpl(...args);
  }
  scope.cacheModelMedia = cacheModelMedia;
async function toModelMedia(...args) {
    if (!scope.toModelMediaImpl) scope.toModelMediaImpl = createToModelMedia({ sniffImage: sniffImage, normalizeImageForModel: normalizeImageForModel, log: log, describeAnimatedForModel: scope.describeAnimatedForModel, cacheModelMedia: scope.cacheModelMedia, VIDEO_DESCRIBE: scope.VIDEO_DESCRIBE, modelMediaLimits: scope.modelMediaLimits });
    return scope.toModelMediaImpl(...args);
  }
  scope.toModelMedia = toModelMedia;
async function withFaceImages(...args) {
    if (!scope.withFaceImagesImpl) scope.withFaceImagesImpl = createWithFaceImages({ describeIncomingFace: describeIncomingFace, getFaceTable: getFaceTable, log: log, fetchFaceMedia: scope.fetchFaceMedia, toModelMedia: scope.toModelMedia, FACE_IMG_BUDGET_BYTES: scope.FACE_IMG_BUDGET_BYTES, FACE_IMG_MAX_PER_CALL: scope.FACE_IMG_MAX_PER_CALL });
    return scope.withFaceImagesImpl(...args);
  }
  scope.withFaceImages = withFaceImages;
async function fetchMediaData(...args) {
    if (!scope.fetchMediaDataImpl) scope.fetchMediaDataImpl = createFetchMediaData({ fetchFaceMedia: scope.fetchFaceMedia, toModelMedia: scope.toModelMedia, fetchOneBotImage: scope.fetchOneBotImage, MAX_MEDIA_COUNT: scope.MAX_MEDIA_COUNT, MAX_MEDIA_BYTES: scope.MAX_MEDIA_BYTES });
    return scope.fetchMediaDataImpl(...args);
  }
  scope.fetchMediaData = fetchMediaData;
function findMessageMedia(...args) {
    if (!scope.findMessageMediaImpl) scope.findMessageMediaImpl = createFindMessageMedia({ messageMediaStore: messageMediaStore, getSocialV2State: scope.getSocialV2State, currentMode: scope.currentMode, socialV2: scope.socialV2 });
    return scope.findMessageMediaImpl(...args);
  }
  scope.findMessageMedia = findMessageMedia;
function effectivePromotion(kind) {
    const p = scope.manualPromotion(kind) || scope.autoPromotion(kind);
    return p && p.tiers.length ? p : null;
  }
  scope.effectivePromotion = effectivePromotion;
function gatewayLimits(...args) {
    if (!scope.gatewayLimitsImpl) scope.gatewayLimitsImpl = createGatewayLimits({ cfg: scope.cfg, GW_DEFAULT_CONCURRENCY: scope.GW_DEFAULT_CONCURRENCY, GW_DEFAULT_RPM: scope.GW_DEFAULT_RPM });
    return scope.gatewayLimitsImpl(...args);
  }
  scope.gatewayLimits = gatewayLimits;
function gatewayAcquire(...args) {
    if (!scope.gatewayAcquireImpl) scope.gatewayAcquireImpl = createGatewayAcquire({ gwProviderRpm: gwProviderRpm, gwProviderInflight: gwProviderInflight, gatewayLimits: scope.gatewayLimits });
    return scope.gatewayAcquireImpl(...args);
  }
  scope.gatewayAcquire = gatewayAcquire;
function isContentRefusal(msg) {
    const s = String(msg ?? '');
    if (scope.TIER_TRANSPORT_RE.test(s)) return false;
    if (scope.TIER_QUOTA_RE.test(s)) return false;
    return scope.TIER_CONTENT_REFUSAL_RE.test(s);
  }
  scope.isContentRefusal = isContentRefusal;
function coolDownTier(...args) {
    if (!scope.coolDownTierImpl) scope.coolDownTierImpl = createCoolDownTier({ modelTierCooldown: modelTierCooldown, tierThrottleStreak: tierThrottleStreak, log: log, upstreamRetryHintMs: upstreamRetryHintMs, providerOf: providerOf, isGatewayChainTier: scope.isGatewayChainTier, tightenTierConcurrency: scope.tightenTierConcurrency, tightenProviderConcurrency: scope.tightenProviderConcurrency, tightenChainRate: scope.tightenChainRate, GATEWAY_TIER_COOLDOWN_MS: scope.GATEWAY_TIER_COOLDOWN_MS, TIER_THROTTLE_MAX_MS: scope.TIER_THROTTLE_MAX_MS, TIER_THROTTLE_BASE_MS: scope.TIER_THROTTLE_BASE_MS });
    return scope.coolDownTierImpl(...args);
  }
  scope.coolDownTier = coolDownTier;
function workbuddyProxyPorts() {
    // 2026-12-18：与 workbuddy-proxy-guard.mjs 口径对齐收成两号。acc2(8788)/acc4(8790)
    // 是旧四号池空壳、上游稳定 401 且无监听，留在池里每轮白跑两次往返。可用 env 覆盖。
    const raw = String(process.env.WORKBUDDY_PROXY_PORTS || '8787,8789');
    return raw
      .split(',')
      .map((s) => Number(String(s).trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  }
  scope.workbuddyProxyPorts = workbuddyProxyPorts;
function routerV1Endpoint() {
    const base = String(scope.cfg?.dsh?.baseUrl || '').replace(/\/+$/, '');
    return base ? `${base}/v1/chat/completions` : '';
  }
  scope.routerV1Endpoint = routerV1Endpoint;
function routerV1Headers(...args) {
    if (!scope.routerV1HeadersImpl) scope.routerV1HeadersImpl = createRouterV1Headers({ cfg: scope.cfg });
    return scope.routerV1HeadersImpl(...args);
  }
  scope.routerV1Headers = routerV1Headers;
async function pluginSessionChat(...args) {
    if (!scope.pluginSessionChatImpl) scope.pluginSessionChatImpl = createPluginSessionChat({ pluginProxySessions: pluginProxySessions, unwrap: unwrap, log: log, pluginProxyWaiters: pluginProxyWaiters, flattenPrompt: flattenPrompt, pluginProxyHealthState: scope.pluginProxyHealthState, pluginProxyWorkspace: scope.pluginProxyWorkspace, pluginProxyMarkOk: scope.pluginProxyMarkOk, pluginProxyMarkFail: scope.pluginProxyMarkFail, api: scope.api, cfg: scope.cfg });
    return scope.pluginSessionChatImpl(...args);
  }
  scope.pluginSessionChat = pluginSessionChat;
function lingxiPluginAction(...args) {
    if (!scope.lingxiPluginActionImpl) scope.lingxiPluginActionImpl = createLingxiPluginAction({ http: http, cfg: scope.cfg });
    return scope.lingxiPluginActionImpl(...args);
  }
  scope.lingxiPluginAction = lingxiPluginAction;
function readLingxiAuto() {
    try { return JSON.parse(fs.readFileSync(scope.LINGXI_AUTO_FILE, 'utf8')); } catch { return null; }
  }
  scope.readLingxiAuto = readLingxiAuto;
function writeLingxiAuto(rec) {
    try { fs.mkdirSync(scope.STATE_DIR, { recursive: true }); fs.writeFileSync(scope.LINGXI_AUTO_FILE, JSON.stringify(rec, null, 2)); } catch { /* 只影响观测 */ }
  }
  scope.writeLingxiAuto = writeLingxiAuto;
function tiersOfProvider(provider) {
    return scope.quotaProbeTargets().filter((t) => t.provider === provider);
  }
  scope.tiersOfProvider = tiersOfProvider;
function quarantineTierUntil(...args) {
    if (!scope.quarantineTierUntilImpl) scope.quarantineTierUntilImpl = createQuarantineTierUntil({ providerOf: providerOf, modelTierQuarantine: modelTierQuarantine, isRateOnly: isRateOnly, quarantineProvider: quarantineProvider, coolDownTier: scope.coolDownTier, resolveQuarantineScope: scope.resolveQuarantineScope, isProtectedProvider: scope.isProtectedProvider , quarantineTier: scope.quarantineTier, saveModelChainState: scope.saveModelChainState});
    return scope.quarantineTierUntilImpl(...args);
  }
  scope.quarantineTierUntil = quarantineTierUntil;
function recordServeSuccessFor(...args) {
    if (!scope.recordServeSuccessForImpl) scope.recordServeSuccessForImpl = createRecordServeSuccessFor({ sessionModelCache: sessionModelCache, recordTierOutcome: scope.recordTierOutcome, SESSION_MODEL_CACHE_TTL_MS: scope.SESSION_MODEL_CACHE_TTL_MS , state: scope.state});
    return scope.recordServeSuccessForImpl(...args);
  }
  scope.recordServeSuccessFor = recordServeSuccessFor;
function recordTierOutcome(...args) {
    if (!scope.recordTierOutcomeImpl) scope.recordTierOutcomeImpl = createRecordTierOutcome({ tierHealth: tierHealth, streaksFromEvents: streaksFromEvents, smartRegulateCfg: scope.smartRegulateCfg, scheduleTierHealthSave: scope.scheduleTierHealthSave });
    return scope.recordTierOutcomeImpl(...args);
  }
  scope.recordTierOutcome = recordTierOutcome;
function quotaAtLimit(...args) {
    if (!scope.quotaAtLimitImpl) scope.quotaAtLimitImpl = createQuotaAtLimit({ SMART_REGULATE_DEFAULTS: SMART_REGULATE_DEFAULTS, smartRegulateCfg: scope.smartRegulateCfg, quotaRatioOf: scope.quotaRatioOf });
    return scope.quotaAtLimitImpl(...args);
  }
  scope.quotaAtLimit = quotaAtLimit;
function healthSnapshot(...args) {
    if (!scope.healthSnapshotImpl) scope.healthSnapshotImpl = createHealthSnapshot({ tierHealth: tierHealth, tierHealthScore: tierHealthScore, modelTierQuarantine: modelTierQuarantine, modelTierCooldown: modelTierCooldown, smartRegulateCfg: scope.smartRegulateCfg, isTierBlocked: scope.isTierBlocked, resolveModelChain: scope.resolveModelChain, quotaRatioOf: scope.quotaRatioOf, effectivePromotion: scope.effectivePromotion, autoPromotionPlan: scope.autoPromotionPlan });
    return scope.healthSnapshotImpl(...args);
  }
  scope.healthSnapshot = healthSnapshot;
function modelChainIndexOf(...args) {
    if (!scope.modelChainIndexOfImpl) scope.modelChainIndexOfImpl = createModelChainIndexOf({ modelChainCursor: modelChainCursor, resolveModelChain: scope.resolveModelChain, isTierBlocked: scope.isTierBlocked });
    return scope.modelChainIndexOfImpl(...args);
  }
  scope.modelChainIndexOf = modelChainIndexOf;
function concurrencySnapshot(...args) {
    if (!scope.concurrencySnapshotImpl) scope.concurrencySnapshotImpl = createConcurrencySnapshot({ tierCapPenalty: tierCapPenalty, providerCapPenalty: providerCapPenalty, tierLoadSnapshot: scope.tierLoadSnapshot, resolveModelChain: scope.resolveModelChain, tierConcurrencyLimit: scope.tierConcurrencyLimit, providerLoadSnapshot: scope.providerLoadSnapshot, providerConcurrencyLimit: scope.providerConcurrencyLimit, TIER_CONCURRENCY_ACTIVE_MS: scope.TIER_CONCURRENCY_ACTIVE_MS });
    return scope.concurrencySnapshotImpl(...args);
  }
  scope.concurrencySnapshot = concurrencySnapshot;
function modelPickerSnapshot(...args) {
    if (!scope.modelPickerSnapshotImpl) scope.modelPickerSnapshotImpl = createModelPickerSnapshot({ tierLoadSnapshot: scope.tierLoadSnapshot, desktopPickerStatus: scope.desktopPickerStatus, providerLoadSnapshot: scope.providerLoadSnapshot, resolveModelChain: scope.resolveModelChain, tierConcurrencyLimit: scope.tierConcurrencyLimit, providerConcurrencyLimit: scope.providerConcurrencyLimit, isTierBlocked: scope.isTierBlocked, TIER_CONCURRENCY_ACTIVE_MS: scope.TIER_CONCURRENCY_ACTIVE_MS, tierCapPenalty: tierCapPenalty });
    return scope.modelPickerSnapshotImpl(...args);
  }
  scope.modelPickerSnapshot = modelPickerSnapshot;
async function reconcileSessionTitles(...args) {
    if (!scope.reconcileSessionTitlesImpl) scope.reconcileSessionTitlesImpl = createReconcileSessionTitles({ unwrap: unwrap, log: log, resolveSessionTitle: scope.resolveSessionTitle, applySessionTitle: scope.applySessionTitle, dshReady: scope.dshReady, api: scope.api, DSH_AUTO_TITLE_RE: scope.DSH_AUTO_TITLE_RE , withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, state: scope.state});
    return scope.reconcileSessionTitlesImpl(...args);
  }
  scope.reconcileSessionTitles = reconcileSessionTitles;
function pickWakeTriggersV2(source, fallback = {}) {
    const out = {};
    const src = source && typeof source === 'object' ? source : {};
    const fb = fallback && typeof fallback === 'object' ? fallback : {};
    for (const name of scope.WAKE_TRIGGER_KEYS) {
      const value = Object.prototype.hasOwnProperty.call(src, name) ? src[name] : fb[name];
      if (value !== undefined) out[name] = value;
    }
    return out;
  }
  scope.pickWakeTriggersV2 = pickWakeTriggersV2;
function refreshAllDefaultWakeConfigsV2(...args) {
    if (!scope.refreshAllDefaultWakeConfigsV2Impl) scope.refreshAllDefaultWakeConfigsV2Impl = createRefreshAllDefaultWakeConfigsV2({ refreshDefaultWakeConfigV2: scope.refreshDefaultWakeConfigV2, saveSocialV2State: scope.saveSocialV2State, socialV2: scope.socialV2 });
    return scope.refreshAllDefaultWakeConfigsV2Impl(...args);
  }
  scope.refreshAllDefaultWakeConfigsV2 = refreshAllDefaultWakeConfigsV2;
function describePreSleepBlock(st, key = '') {
    return _describePreSleepBlock(st, key, { wake: scope.cfg.socialV2?.wake ?? {}, now: Date.now() });
  }
  scope.describePreSleepBlock = describePreSleepBlock;
function preSleepWaitBlockedV2(st, key = '') {
    return isPreSleepWaitBlockedByState({ st, key, wakeCfg: scope.cfg.socialV2?.wake ?? {} });
  }
  scope.preSleepWaitBlockedV2 = preSleepWaitBlockedV2;
function applyRepeatGuardV2(...args) {
    if (!scope.applyRepeatGuardV2Impl) scope.applyRepeatGuardV2Impl = createApplyRepeatGuardV2({ socialV2: scope.socialV2 });
    return scope.applyRepeatGuardV2Impl(...args);
  }
  scope.applyRepeatGuardV2 = applyRepeatGuardV2;
function speakGateBlockV2(...args) {
    if (!scope.speakGateBlockV2Impl) scope.speakGateBlockV2Impl = createSpeakGateBlockV2({ resolveSpeakConfig: resolveSpeakConfig, shouldRequireSpeech: shouldRequireSpeech, log: log, speakBlockMessage: speakBlockMessage, saveSocialV2State: scope.saveSocialV2State, cfg: scope.cfg });
    return scope.speakGateBlockV2Impl(...args);
  }
  scope.speakGateBlockV2 = speakGateBlockV2;
function ensureWakeableV2(...args) {
    if (!scope.ensureWakeableV2Impl) scope.ensureWakeableV2Impl = createEnsureWakeableV2({ normalizeSpeakerIdsV2: normalizeSpeakerIdsV2, _isWakeableV2: _isWakeableV2, log: log, defaultWakeConfigV2: scope.defaultWakeConfigV2, saveSocialV2State: scope.saveSocialV2State, setupSleepTimerV2: scope.setupSleepTimerV2 });
    return scope.ensureWakeableV2Impl(...args);
  }
  scope.ensureWakeableV2 = ensureWakeableV2;
function initialPromptMaxChars() {
    const n = Number(scope.cfg.socialV2?.initialPromptMaxChars);
    return Number.isFinite(n) && n > 0 ? Math.min(8000, Math.max(100, Math.round(n))) : 2000;
  }
  scope.initialPromptMaxChars = initialPromptMaxChars;
function setInitialPrompt(...args) {
    if (!scope.setInitialPromptImpl) scope.setInitialPromptImpl = createSetInitialPrompt({ normalizeInitialPromptText: normalizeInitialPromptText, initialPrompts: initialPrompts, initialPromptMaxChars: scope.initialPromptMaxChars, saveInitialPrompts: scope.saveInitialPrompts , canonicalV2Key: scope.canonicalV2Key});
    return scope.setInitialPromptImpl(...args);
  }
  scope.setInitialPrompt = setInitialPrompt;
function formatParticipationV2(...args) {
    if (!scope.formatParticipationV2Impl) scope.formatParticipationV2Impl = createFormatParticipationV2({ isDirectedAtAi: isDirectedAtAi, scopeCfg: scope.scopeCfg });
    return scope.formatParticipationV2Impl(...args);
  }
  scope.formatParticipationV2 = formatParticipationV2;
function suggestQuietMsV2(...args) {
    if (!scope.suggestQuietMsV2Impl) scope.suggestQuietMsV2Impl = createSuggestQuietMsV2({ looksLikeUnfinished: looksLikeUnfinished, cfg: scope.cfg });
    return scope.suggestQuietMsV2Impl(...args);
  }
  scope.suggestQuietMsV2 = suggestQuietMsV2;
function appendMemoryV2(st, category, content, extra) {
    return scope.getMemoryDomain().appendMemoryV2(st, category, content, extra);
  }
  scope.appendMemoryV2 = appendMemoryV2;
function enterActive(...args) {
    if (!scope.enterActiveImpl) scope.enterActiveImpl = createEnterActive({ randInt: randInt, socialState: scope.socialState, cfg: scope.cfg });
    return scope.enterActiveImpl(...args);
  }
  scope.enterActive = enterActive;
function cancelAllSocialTimers() {
    for (const timers of scope.social.pendingTimers.values()) {
      for (const t of timers) clearTimeout(t);
    }
    scope.social.pendingTimers.clear();
  }
  scope.cancelAllSocialTimers = cancelAllSocialTimers;
function cleanupSocialForModeChange(...args) {
    if (!scope.cleanupSocialForModeChangeImpl) scope.cleanupSocialForModeChangeImpl = createCleanupSocialForModeChange({ messageMediaStore: messageMediaStore, cancelAllSocialTimers: scope.cancelAllSocialTimers, social: scope.social, promptQueues: scope.promptQueues });
    return scope.cleanupSocialForModeChangeImpl(...args);
  }
  scope.cleanupSocialForModeChange = cleanupSocialForModeChange;
function leaveActive(key) {
    scope.cancelSocialTimers(key);
    scope.social.states.delete(key);
    scope.social.silentContext.delete(key);
  }
  scope.leaveActive = leaveActive;
async function flushSummaries(...args) {
    if (!scope.flushSummariesImpl) scope.flushSummariesImpl = createFlushSummaries({ speakerLabelOf: speakerLabelOf, log: log, pronounHintFor: pronounHintFor, mediaHintFor: scope.mediaHintFor, roleHintForTurn: scope.roleHintForTurn, buildContextBlock: scope.buildContextBlock, deliverPrompt: scope.deliverPrompt, social: scope.social , ensureSession: scope.ensureSession});
    return scope.flushSummariesImpl(...args);
  }
  scope.flushSummaries = flushSummaries;
function currentRoleHint(opts = {}) {
    return scope.roleHintForMode('v1', opts);
  }
  scope.currentRoleHint = currentRoleHint;
function currentRoleHintV2(...args) {
    if (!scope.currentRoleHintV2Impl) scope.currentRoleHintV2Impl = createCurrentRoleHintV2({ convertExampleSpacesToComma: convertExampleSpacesToComma, GEN1_ROLE_LINE_RE: GEN1_ROLE_LINE_RE, roleHintForMode: scope.roleHintForMode });
    return scope.currentRoleHintV2Impl(...args);
  }
  scope.currentRoleHintV2 = currentRoleHintV2;
async function assertGroupMember(...args) {
    if (!scope.assertGroupMemberImpl) scope.assertGroupMemberImpl = createAssertGroupMember({ groupMemberIdsCache: groupMemberIdsCache, GROUP_MEMBER_IDS_TTL_MS: scope.GROUP_MEMBER_IDS_TTL_MS, bot: scope.bot });
    return scope.assertGroupMemberImpl(...args);
  }
  scope.assertGroupMember = assertGroupMember;
async function resolveGroupMemberName(...args) {
    if (!scope.resolveGroupMemberNameImpl) scope.resolveGroupMemberNameImpl = createResolveGroupMemberName({ groupMemberNameCache: groupMemberNameCache, pruneGroupMemberNameCache: scope.pruneGroupMemberNameCache, GROUP_MEMBER_NAME_TTL_MS: scope.GROUP_MEMBER_NAME_TTL_MS, bot: scope.bot });
    return scope.resolveGroupMemberNameImpl(...args);
  }
  scope.resolveGroupMemberName = resolveGroupMemberName;
async function resolveAtTargetV2(...args) {
    if (!scope.resolveAtTargetV2Impl) scope.resolveAtTargetV2Impl = createResolveAtTargetV2({ atMemberLabel: atMemberLabel, normalizeAtName: normalizeAtName, listGroupMembersForAt: scope.listGroupMembersForAt, selfUserId: scope.selfUserId, AT_NAME_MAX_CHARS: scope.AT_NAME_MAX_CHARS });
    return scope.resolveAtTargetV2Impl(...args);
  }
  scope.resolveAtTargetV2 = resolveAtTargetV2;
async function resolveReplyInfo(...args) {
    if (!scope.resolveReplyInfoImpl) scope.resolveReplyInfoImpl = createResolveReplyInfo({ replyInfoCache: replyInfoCache, log: log, segmentsToText: segmentsToText, pruneReplyInfoCache: scope.pruneReplyInfoCache, findLocalReplyInfo: scope.findLocalReplyInfo, resolveGroupMemberName: scope.resolveGroupMemberName, onebotHttpAction: scope.onebotHttpAction, REPLY_INFO_TTL_MS: scope.REPLY_INFO_TTL_MS, REPLY_NEGATIVE_TTL_MS: scope.REPLY_NEGATIVE_TTL_MS, bot: scope.bot });
    return scope.resolveReplyInfoImpl(...args);
  }
  scope.resolveReplyInfo = resolveReplyInfo;
async function resolveReplyTargetV2(...args) {
    if (!scope.resolveReplyTargetV2Impl) scope.resolveReplyTargetV2Impl = createResolveReplyTargetV2({ resolveReplyInfo: scope.resolveReplyInfo });
    return scope.resolveReplyTargetV2Impl(...args);
  }
  scope.resolveReplyTargetV2 = resolveReplyTargetV2;
function readFeedbackEntries() {
    const data = scope.readJsonSafe(scope.FEEDBACK_FILE, []);
    return Array.isArray(data) ? data : [];
  }
  scope.readFeedbackEntries = readFeedbackEntries;
function appendFeedbackEntry(...args) {
    if (!scope.appendFeedbackEntryImpl) scope.appendFeedbackEntryImpl = createAppendFeedbackEntry({ readFeedbackEntries: scope.readFeedbackEntries , redactSensitiveText: scope.redactSensitiveText, atomicWriteJson: scope.atomicWriteJson, FEEDBACK_FILE: scope.FEEDBACK_FILE});
    return scope.appendFeedbackEntryImpl(...args);
  }
  scope.appendFeedbackEntry = appendFeedbackEntry;
function replyTimingV2(...args) {
    if (!scope.replyTimingV2Impl) scope.replyTimingV2Impl = createReplyTimingV2({ suggestQuietMsV2: scope.suggestQuietMsV2, cfg: scope.cfg });
    return scope.replyTimingV2Impl(...args);
  }
  scope.replyTimingV2 = replyTimingV2;
function selfIdentityTextV2(...args) {
    if (!scope.selfIdentityTextV2Impl) scope.selfIdentityTextV2Impl = createSelfIdentityTextV2({ selfDisplayName: scope.selfDisplayName, selfUserId: scope.selfUserId });
    return scope.selfIdentityTextV2Impl(...args);
  }
  scope.selfIdentityTextV2 = selfIdentityTextV2;
async function sendWakePromptV2(...args) {
    if (!scope.sendWakePromptV2Impl) scope.sendWakePromptV2Impl = createSendWakePromptV2({ log: log, modelFailureCooldown: modelFailureCooldown, describeCooldown: describeCooldown, snapshotReadStateV2: snapshotReadStateV2, muteStatusText: muteStatusText, shouldSuppressWake: shouldSuppressWake, ambientCooldownMs: ambientCooldownMs, shouldSkipAmbientWake: shouldSkipAmbientWake, isAmbientWakeReason: isAmbientWakeReason, isModelPaused: scope.isModelPaused, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, getSocialV2State: scope.getSocialV2State, refreshEmotionTierV2: scope.refreshEmotionTierV2, autoSleepFromEmotionV2: scope.autoSleepFromEmotionV2, refreshGroupMuteV2: scope.refreshGroupMuteV2, isConversationBusyV2: scope.isConversationBusyV2, retireSession: scope.retireSession, resolveModelChain: scope.resolveModelChain, modelChainIndexOf: scope.modelChainIndexOf, modelWindowOf: scope.modelWindowOf, currentContextTokens: scope.currentContextTokens, groupBudgetOf: scope.groupBudgetOf, openFeedLicense: scope.openFeedLicense, tryOpenBegLicense: scope.tryOpenBegLicense, notePendingWakeV2: scope.notePendingWakeV2, isTimerWakeReason: scope.isTimerWakeReason, fatigueTierV2: scope.fatigueTierV2, cancelReplyCheckV2: scope.cancelReplyCheckV2, saveSocialV2State: scope.saveSocialV2State, buildWakePromptV2: scope.buildWakePromptV2, deliverWake: scope.deliverWake, sessionBornAtMap: scope.sessionBornAtMap, pendingRetireKeys: scope.pendingRetireKeys, privateCtxRotatedAt: scope.privateCtxRotatedAt , getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode, getSocialV2: () => scope.socialV2, getState: () => scope.state, getModelPauseReason: () => scope.modelPauseReason, getModelPausedUntil: () => scope.modelPausedUntil, getPauseLogAt: () => scope.pauseLogAt, setPauseLogAt: (v) => { scope.pauseLogAt = v; }, getCooldownLogAt: () => scope.cooldownLogAt, setCooldownLogAt: (v) => { scope.cooldownLogAt = v; }, selfWake: scope.sendWakePromptV2 });
    return scope.sendWakePromptV2Impl(...args);
  }
  scope.sendWakePromptV2 = sendWakePromptV2;
function cancelReplyCheckV2(key) {
    const st = scope.socialV2.conversations.get(key);
    if (!st || !st.replyCheckTimer) return;
    clearTimeout(st.replyCheckTimer);
    st.replyCheckTimer = null;
  }
  scope.cancelReplyCheckV2 = cancelReplyCheckV2;
function busyReasonV2(...args) {
    if (!scope.busyReasonV2Impl) scope.busyReasonV2Impl = createBusyReasonV2({ collectors: collectors, isWaitBusyV2: scope.isWaitBusyV2, pendingWakeKeys: scope.pendingWakeKeys, promptQueues: scope.promptQueues, v2TurnStartAt: scope.v2TurnStartAt, TURN_BUSY_LEASE_MS: scope.TURN_BUSY_LEASE_MS, turnLastEventAt: scope.turnLastEventAt, TURN_EVENT_IDLE_BREAK_MS: scope.TURN_EVENT_IDLE_BREAK_MS , state: scope.state});
    return scope.busyReasonV2Impl(...args);
  }
  scope.busyReasonV2 = busyReasonV2;
function pendingWakeMaxWaitMs() {
    return Math.max(30000, Number(scope.cfg.socialV2?.wake?.pendingWakeMaxWaitMs) || 90000);
  }
  scope.pendingWakeMaxWaitMs = pendingWakeMaxWaitMs;
function oldestPendingWakeAtV2(...args) {
    if (!scope.oldestPendingWakeAtV2Impl) scope.oldestPendingWakeAtV2Impl = createOldestPendingWakeAtV2({ isTimerWakeReason: scope.isTimerWakeReason });
    return scope.oldestPendingWakeAtV2Impl(...args);
  }
  scope.oldestPendingWakeAtV2 = oldestPendingWakeAtV2;
function hasRealInflightV2(key) {
    const q = scope.promptQueues.get(key);
    if (q && (q.running || (q.queue && q.queue.length > 0))) return true;
    return scope.isWaitBusyV2(key);
  }
  scope.hasRealInflightV2 = hasRealInflightV2;
function setupSleepTimerV2(...args) {
    if (!scope.setupSleepTimerV2Impl) scope.setupSleepTimerV2Impl = createSetupSleepTimerV2({ log: log, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, getSocialV2State: scope.getSocialV2State, cancelReplyCheckV2: scope.cancelReplyCheckV2, sendWakePromptV2: scope.sendWakePromptV2, cfg: scope.cfg, socialV2: scope.socialV2 });
    return scope.setupSleepTimerV2Impl(...args);
  }
  scope.setupSleepTimerV2 = setupSleepTimerV2;
function emotionProactiveFactorV2(...args) {
    if (!scope.emotionProactiveFactorV2Impl) scope.emotionProactiveFactorV2Impl = createEmotionProactiveFactorV2({ intimacyCurrentOfV2: intimacyCurrentOfV2, intimacyDetailOfV2: scope.intimacyDetailOfV2, peopleEmotion: scope.peopleEmotion });
    return scope.emotionProactiveFactorV2Impl(...args);
  }
  scope.emotionProactiveFactorV2 = emotionProactiveFactorV2;
function scheduleProactiveCheckV2(...args) {
    if (!scope.scheduleProactiveCheckV2Impl) scope.scheduleProactiveCheckV2Impl = createScheduleProactiveCheckV2({ isDeepSleep: isDeepSleep, lastPeerMessageAtV2: lastPeerMessageAtV2, log: log, wakeThrottle: wakeThrottle, resolveAffinityConfig: resolveAffinityConfig, proactiveHasReasonV2: proactiveHasReasonV2, logThrottled: logThrottled, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, getSocialV2State: scope.getSocialV2State, ensureWakeableV2: scope.ensureWakeableV2, groupBudgetOf: scope.groupBudgetOf, harvestIntoStateV2: (...a) => scope.harvestIntoStateV2(...a), smoothIntimacyV2: scope.smoothIntimacyV2, intimacyDetailOfV2: scope.intimacyDetailOfV2, isConversationBusyV2: scope.isConversationBusyV2, emotionProactiveFactorV2: scope.emotionProactiveFactorV2, kickMindWebSearch: scope.kickMindWebSearch, sendWakePromptV2: scope.sendWakePromptV2, cfg: scope.cfg, socialV2: scope.socialV2, currentMode: scope.currentMode, affinityStore: scope.affinityStore, focusBusyOf: () => focusBusyAt(scope.STATE_DIR, Date.now(), scope.cfg) });
    return scope.scheduleProactiveCheckV2Impl(...args);
  }
  scope.scheduleProactiveCheckV2 = scheduleProactiveCheckV2;
function clearAllSocialV2Timers(...args) {
    if (!scope.clearAllSocialV2TimersImpl) scope.clearAllSocialV2TimersImpl = createClearAllSocialV2Timers({ messageMediaStore: messageMediaStore, clearSocialV2Timers: scope.clearSocialV2Timers, socialV2: scope.socialV2, pendingWakeKeys: scope.pendingWakeKeys, pendingWakeSince: scope.pendingWakeSince, wakeConfigUpdatedKeys: scope.wakeConfigUpdatedKeys, markReadCalledKeys: scope.markReadCalledKeys, wakeConfigMissCount: scope.wakeConfigMissCount });
    return scope.clearAllSocialV2TimersImpl(...args);
  }
  scope.clearAllSocialV2Timers = clearAllSocialV2Timers;
function drainPromptQueue(key, errorMsg) {
    const entry = scope.promptQueues.get(key);
    if (!entry) return;
    for (const item of entry.queue) item.reject(new Error(errorMsg));
    entry.queue = [];
    scope.promptQueues.delete(key);
  }
  scope.drainPromptQueue = drainPromptQueue;
function drainAllPromptQueues(errorMsg) {
    for (const [, entry] of scope.promptQueues) {
      for (const item of entry.queue) item.reject(new Error(errorMsg));
    }
    scope.promptQueues.clear();
  }
  scope.drainAllPromptQueues = drainAllPromptQueues;
function refreshDefaultWakeConfigV2(st) {
    return _refreshDefaultWakeConfigV2(st, scope.cfg.socialV2?.wake ?? {}, Date.now());
  }
  scope.refreshDefaultWakeConfigV2 = refreshDefaultWakeConfigV2;
function quotaProbeTargets(...args) {
    if (!scope.quotaProbeTargetsImpl) scope.quotaProbeTargetsImpl = createQuotaProbeTargets({ modelTierQuarantine: modelTierQuarantine, providerOf: providerOf, cfg: scope.cfg });
    return scope.quotaProbeTargetsImpl(...args);
  }
  scope.quotaProbeTargets = quotaProbeTargets;
function restoreInboundText(key, text) {
    if (!isInboundRedactEnabled(scope.cfg)) return text;
    const entry = inboundShield.get(key);
    if (!entry) return text;
    if (Date.now() - entry.at > scope.INBOUND_SHIELD_TTL_MS) { inboundShield.delete(key); return text; }
    return restorePii(text, entry.map);
  }
  scope.restoreInboundText = restoreInboundText;
function ensureFaceTableReadySync(...args) {
    if (!scope.ensureFaceTableReadySyncImpl) scope.ensureFaceTableReadySyncImpl = createEnsureFaceTableReadySync({ getFaceTable: getFaceTable, loadFaceTable: loadFaceTable, setFaceTable: setFaceTable, log: log, FACE_TABLE_FILE: scope.FACE_TABLE_FILE });
    return scope.ensureFaceTableReadySyncImpl(...args);
  }
  scope.ensureFaceTableReadySync = ensureFaceTableReadySync;
function pruneMediaCache(...args) {
    if (!scope.pruneMediaCacheImpl) scope.pruneMediaCacheImpl = createPruneMediaCache({ fs: fs, path: path, MEDIA_CACHE_DIR: scope.MEDIA_CACHE_DIR, MEDIA_CACHE_MAX_AGE_MS: scope.MEDIA_CACHE_MAX_AGE_MS, MEDIA_CACHE_MAX_FILES: scope.MEDIA_CACHE_MAX_FILES, MEDIA_CACHE_KEEP_FILES: scope.MEDIA_CACHE_KEEP_FILES, getMediaCachePruneAt: () => scope.mediaCachePruneAt, setMediaCachePruneAt: (v) => { scope.mediaCachePruneAt = v; } });
    return scope.pruneMediaCacheImpl(...args);
  }
  scope.pruneMediaCache = pruneMediaCache;

  return false;
}
