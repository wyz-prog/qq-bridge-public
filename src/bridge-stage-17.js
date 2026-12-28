import { faults } from './faults.js';
import { stripQuotedEcho } from './quote-data.js';
import { createTurnGate } from './turn-gate.js';
import { shapeOutbound } from './outbound/outbound-shape.js';
import { parseIdentity, conversationKey } from './identity/identity-guard.js';
import { lateNote } from './late-note.js';
import { createReloadConfigIntoMemory } from './bridge-config-reload.js';
import { modelChainCursor, sessionModelCache, modelAppliedSessions, seenForwardIds } from './bridge-state.js';
import { log } from './bridge-log.js';
import { createFlushButlerNotification } from './bridge-flush-butler-notification.js';
import { default as path } from 'node:path';
import { createFlushPermissionNotifications } from './bridge-flush-permission-notifications.js';
import { readNotify as readPermissionNotify, notifyPath as permissionNotifyPath, clearNotify as clearPermissionNotify } from './autonomous/autonomous-permission-lib.js';
import { default as fs } from 'node:fs';
import { createShouldNoticeDelivery } from './bridge-should-notice-delivery.js';
import { createRecordDeliveryFailure } from './bridge-record-delivery-failure.js';
import { createBuildFaceNudge } from './bridge-build-face-nudge.js';
import { getFaceTable } from './message-segments.js';
import { createLoadMemeIndex } from './bridge-load-meme-index.js';
import { createResolveMemeFile } from './bridge-resolve-meme-file.js';
import { createMemePublicView } from './bridge-meme-public-view.js';
import { createSearchMemes } from './bridge-search-memes.js';
import { createBuildMemeContext } from './bridge-meme-context.js';
import { buildMemeTasteContext, TASTE_DEFAULTS, buildTasteContext, buildTasteOneLiner, buildTasteNudge, extractTasteMentions, memeStyleStats } from './taste/taste-lib.js';
import { createBuildMemeNudge } from './bridge-build-meme-nudge.js';
import { createBuildQzoneNudge } from './bridge-build-qzone-nudge.js';
import { createBuildRoastNudgeLine } from './bridge-build-roast-nudge-line.js';
import { pickRoastProbe, buildRoastNudge } from './roast-lib.js';
import { resolveAffinityConfig, tierFloorForAffinity, classifyMessage } from './affinity/affinity-lib.js';
import { createRelationshipFor } from './bridge-relationship-for.js';
import { composeAttitudeScore } from './relationship-lib.js';
import { createResolveSpeakEmotion } from './bridge-resolve-speak-emotion.js';
import { ttsConfig, resolveEmotionPreset } from './tts-edge.js';
import { createTasteCfg } from './bridge-taste-cfg.js';
import { createTasteSnapshotForPrompt } from './bridge-taste-snapshot-for-prompt.js';
import { createBuildTasteLine } from './bridge-build-taste-line.js';
import { createBuildTasteNudgeLine } from './bridge-build-taste-nudge-line.js';
import { createBuildDeskBriefLines } from './bridge-build-desk-brief-lines.js';
import { buildDeskBriefBlock, readDeskSnapshot, readHeavyLane, readUsageSummary, readHandyOffer, buildHandyOfferBlock, markHandyOfferTold } from './desk-brief-lib.js';
import { createUpdateAffinityForMessage } from './bridge-affinity-update.js';
import { extractAxisSignals, AXIS_META } from './affinity/affinity-axes.js';
import { createLastQzonePostAt } from './bridge-last-qzone-post-at.js';
import { readToolLog } from './bridge-islands-peel-1.js';
import { createAliasCategoriesFor } from './bridge-alias-categories-for.js';
import { MEME_INTENT_ALIASES } from './bridge-main-tables.js';
// 阶段函数：runStage17（原 D:/qq-bridge-split/src/bridge.js L2481~L2714，共 234 行）｜scope = 共享状态 S；返回 true 表示 main 应就地退出。
export async function runStage17(scope) {
scope.smartRegulate = undefined;
scope.api = undefined;
scope.cfg = scope.loadConfig();
try {
    // 第三阶段：统一装配入口（对标 dsh-world 的 apply(ctx,config)）。
    // 一次登记全部公共服务；清单与依赖顺序由 bootstrap.js 维护，这里只注入实例。
    // 身份校验/延迟标注是能力储备：实时 WS 推送、身份由自身解析，它的强校验刚需在这不成立。
    scope.bootstrap.installAll({
      faults: faults, stateTx: scope.stateTx, deliveryQueue: scope.deliveryQueue,
      quoteData: { stripQuotedEcho: stripQuotedEcho },
      turnGate: { createTurnGate: createTurnGate },
      outboundShape: { shapeOutbound: shapeOutbound },
      identityGuard: { parseIdentity: parseIdentity, conversationKey: conversationKey },
      lateNote: { lateNote: lateNote },
    });
  } catch {}
scope.reloadConfigIntoMemory = function reloadConfigIntoMemory(...args) {
    if (!scope.reloadConfigIntoMemoryImpl) scope.reloadConfigIntoMemoryImpl = createReloadConfigIntoMemory({ modelChainCursor: modelChainCursor, log: log, sessionModelCache: sessionModelCache, modelAppliedSessions: modelAppliedSessions, seenForwardIds: seenForwardIds, loadConfig: scope.loadConfig, state: scope.state, modelSelectionEpoch: scope.modelSelectionEpoch, chainSignature: scope.chainSignature, revalidateChainCursors: scope.revalidateChainCursors, resolveModelChain: scope.resolveModelChain, reconcileSessionPolicies: scope.reconcileSessionPolicies, schedulePromotionExpiry: scope.schedulePromotionExpiry, refreshAutoPromotion: scope.refreshAutoPromotion, scheduleAutoPromotion: scope.scheduleAutoPromotion, saveSocialV2State: scope.saveSocialV2State, cfg: scope.cfg, socialV2: scope.socialV2, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; } });
    return scope.reloadConfigIntoMemoryImpl(...args);
  };
scope.flushButlerNotification = async function flushButlerNotificationcation(...args) {
    if (!scope.flushButlerNotificationImpl) scope.flushButlerNotificationImpl = createFlushButlerNotification({ path: path, log: log, sendToQQ: scope.sendToQQ , readJsonSafe: scope.readJsonSafe, ROOT: scope.ROOT, STATE_DIR: scope.STATE_DIR, atomicWriteJson: scope.atomicWriteJson});
    return scope.flushButlerNotificationImpl(...args);
  };
scope.flushPermissionNotifications = async function flushPermissionNotificationsations(...args) {
    if (!scope.flushPermissionNotificationsImpl) scope.flushPermissionNotificationsImpl = createFlushPermissionNotifications({ readPermissionNotify: readPermissionNotify, log: log, fs: fs, permissionNotifyPath: permissionNotifyPath, clearPermissionNotify: clearPermissionNotify, onebotHttpAction: scope.onebotHttpAction, cfg: scope.cfg , STATE_DIR: scope.STATE_DIR});
    return scope.flushPermissionNotificationsImpl(...args);
  };
scope.shouldNoticeDelivery = function shouldNoticeDelivery(...args) {
    if (!scope.shouldNoticeDeliveryImpl) scope.shouldNoticeDeliveryImpl = createShouldNoticeDelivery({ deliveryNoticeSeen: scope.deliveryNoticeSeen });
    return scope.shouldNoticeDeliveryImpl(...args);
  };
scope.recordDeliveryFailure = function recordDeliveryFailure(...args) {
    if (!scope.recordDeliveryFailureImpl) scope.recordDeliveryFailureImpl = createRecordDeliveryFailure({ fs: fs, path: path, log: log, DELIVERY_FAIL_FILE: scope.DELIVERY_FAIL_FILE , readJsonSafe: scope.readJsonSafe, atomicWriteJson: scope.atomicWriteJson});
    return scope.recordDeliveryFailureImpl(...args);
  };
scope.stickerEnabled = function stickerEnabled() {
    return scope.cfg.socialV2?.sticker?.enabled !== false;
  };
scope.buildFaceNudge = function buildFaceNudge(...args) {
    if (!scope.buildFaceNudgeImpl) scope.buildFaceNudgeImpl = createBuildFaceNudge({ getFaceTable: getFaceTable, FACE_MAX_PER_MSG: scope.FACE_MAX_PER_MSG, getFaceNudgeCursor: () => scope.faceNudgeCursor, setFaceNudgeCursor: (v) => { scope.faceNudgeCursor = v; }});
    return scope.buildFaceNudgeImpl(...args);
  };
scope.memeEnabled = function memeEnabled() {
    return scope.cfg.socialV2?.memes?.enabled !== false;
  };
scope.getMemeRootReal = function getMemeRootReal() {
    if (scope.memeRootReal) return scope.memeRootReal;
    try { scope.memeRootReal = fs.realpathSync.native(scope.MEME_ROOT); } catch { scope.memeRootReal = null; }
    return scope.memeRootReal;
  };
scope.loadMemeIndex = function loadMemeIndex(...args) {
    if (!scope.loadMemeIndexImpl) scope.loadMemeIndexImpl = createLoadMemeIndex({ fs: fs, log: log, MEME_INDEX_FILE: scope.MEME_INDEX_FILE, getMemeIndexCache: () => scope.memeIndexCache, setMemeIndexCache: (v) => { scope.memeIndexCache = v; }, getMemeIndexMtime: () => scope.memeIndexMtime, setMemeIndexMtime: (v) => { scope.memeIndexMtime = v; }});
    return scope.loadMemeIndexImpl(...args);
  };
scope.resolveMemeFile = function resolveMemeFile(...args) {
    if (!scope.resolveMemeFileImpl) scope.resolveMemeFileImpl = createResolveMemeFile({ path: path, fs: fs, getMemeRootReal: scope.getMemeRootReal , ROOT: scope.ROOT});
    return scope.resolveMemeFileImpl(...args);
  };
scope.memePublicView = function memePublicView(...args) {
    if (!scope.memePublicViewImpl) scope.memePublicViewImpl = createMemePublicView({ resolveMemeFile: scope.resolveMemeFile });
    return scope.memePublicViewImpl(...args);
  };
scope.rememberMemeUsed = function rememberMemeUsed(id) {
    scope.memeRecentIds.push(String(id));
    if (scope.memeRecentIds.length > 40) scope.memeRecentIds.splice(0, scope.memeRecentIds.length - 40);
  };
scope.searchMemes = function searchMemes(...args) {
    if (!scope.searchMemesImpl) scope.searchMemesImpl = createSearchMemes({ loadMemeIndex: scope.loadMemeIndex, resolveMemeFile: scope.resolveMemeFile, aliasCategoriesFor: scope.aliasCategoriesFor, memePublicView: scope.memePublicView, cfg: scope.cfg });
    return scope.searchMemesImpl(...args);
  };
scope.pickMeme = function pickMeme({ category = '', query = '' } = {}) {
    const res = scope.searchMemes({ category, query, limit: 100 });
    const maxBytes = Number(scope.cfg.socialV2?.memes?.maxBytes) || 8388608;
    const sendable = res._all.filter((m) => m.bytes <= maxBytes);
    if (!sendable.length) return null;
    const fresh = sendable.filter((m) => !scope.memeRecentIds.includes(m.id));
    const pool = fresh.length ? fresh : sendable;
    return pool[Math.floor(Math.random() * pool.length)];
  };
scope.buildMemeContext = function buildMemeContext(...args) {
    if (!scope.buildMemeContextImpl) scope.buildMemeContextImpl = createBuildMemeContext({ buildMemeTasteContext: buildMemeTasteContext, log: log, memeEnabled: scope.memeEnabled, loadMemeIndex: scope.loadMemeIndex, currentMemeTaste: scope.currentMemeTaste, tasteCfg: scope.tasteCfg, cfg: scope.cfg });
    return scope.buildMemeContextImpl(...args);
  };
scope.buildMemeNudge = function buildMemeNudge(...args) {
    if (!scope.buildMemeNudgeImpl) scope.buildMemeNudgeImpl = createBuildMemeNudge({ memeEnabled: scope.memeEnabled, loadMemeIndex: scope.loadMemeIndex, cfg: scope.cfg, getMemeNudgeCursor: () => (Number(scope.memeNudgeCursor) || 0), setMemeNudgeCursor: (v) => { scope.memeNudgeCursor = Number(v) || 0; } });
    return scope.buildMemeNudgeImpl(...args);
  };
scope.buildQzoneNudge = function buildQzoneNudge(...args) {
    if (!scope.buildQzoneNudgeImpl) scope.buildQzoneNudgeImpl = createBuildQzoneNudge({ qzoneEnabled: scope.qzoneEnabled, lastQzonePostAt: scope.lastQzonePostAt, cfg: scope.cfg });
    return scope.buildQzoneNudgeImpl(...args);
  };
scope.buildRoastNudgeLine = function buildRoastNudgeLine(...args) {
    if (!scope.buildRoastNudgeLineImpl) scope.buildRoastNudgeLineImpl = createBuildRoastNudgeLine({ pickRoastProbe: pickRoastProbe, resolveAffinityConfig: resolveAffinityConfig, buildRoastNudge: buildRoastNudge, tierFloorForAffinity: tierFloorForAffinity, log: log, cfg: scope.cfg, ROAST_TARGET_WORDS: scope.ROAST_TARGET_WORDS, ROAST_TARGET_RE: scope.ROAST_TARGET_RE, affinityStore: scope.affinityStore });
    return scope.buildRoastNudgeLineImpl(...args);
  };
scope.relationshipFor = function relationshipFor(...args) {
    if (!scope.relationshipForImpl) scope.relationshipForImpl = createRelationshipFor({ resolveAffinityConfig: resolveAffinityConfig, composeAttitudeScore: composeAttitudeScore, log: log, cfg: scope.cfg, affinityStore: scope.affinityStore, axesStore: scope.axesStore });
    return scope.relationshipForImpl(...args);
  };
scope.emotionKeyOf = function emotionKeyOf(key) {
    if (scope.cfg.socialV2?.emotion?.shared === false) return key;
    return scope.SHARED_EMOTION_KEY;
  };
scope.resolveSpeakEmotion = function resolveSpeakEmotion(...args) {
    if (!scope.resolveSpeakEmotionImpl) scope.resolveSpeakEmotionImpl = createResolveSpeakEmotion({ ttsConfig: ttsConfig, resolveEmotionPreset: resolveEmotionPreset, cfg: scope.cfg, peopleEmotion: scope.peopleEmotion });
    return scope.resolveSpeakEmotionImpl(...args);
  };
scope.tasteCfg = function tasteCfg(...args) {
    if (!scope.tasteCfgImpl) scope.tasteCfgImpl = createTasteCfg({ TASTE_DEFAULTS: TASTE_DEFAULTS, cfg: scope.cfg });
    return scope.tasteCfgImpl(...args);
  };
scope.tasteEnabled = function tasteEnabled() {
    return scope.cfg.socialV2?.taste?.enabled !== false;
  };
scope.tasteSnapshotForPrompt = function tasteSnapshotForPrompt(...args) {
    if (!scope.tasteSnapshotForPromptImpl) scope.tasteSnapshotForPromptImpl = createTasteSnapshotForPrompt({ tasteCfg: scope.tasteCfg, tasteStore: scope.tasteStore });
    return scope.tasteSnapshotForPromptImpl(...args);
  };
scope.buildTasteLine = function buildTasteLine(...args) {
    if (!scope.buildTasteLineImpl) scope.buildTasteLineImpl = createBuildTasteLine({ buildTasteContext: buildTasteContext, tasteEnabled: scope.tasteEnabled, tasteCfg: scope.tasteCfg, tasteSnapshotForPrompt: scope.tasteSnapshotForPrompt, cfg: scope.cfg, tasteStore: scope.tasteStore });
    return scope.buildTasteLineImpl(...args);
  };
scope.buildTasteOneLinerLine = function buildTasteOneLinerLine() {
    if (!scope.tasteEnabled() || scope.cfg.socialV2?.taste?.includeInPrompt === false) return '';
    const snap = scope.tasteSnapshotForPrompt();
    if (!snap.likes.length && !snap.hates.length) return '';
    return buildTasteOneLiner(snap, scope.tasteCfg());
  };
scope.buildTasteNudgeLine = function buildTasteNudgeLine(...args) {
    if (!scope.buildTasteNudgeLineImpl) scope.buildTasteNudgeLineImpl = createBuildTasteNudgeLine({ buildTasteNudge: buildTasteNudge, log: log, extractTasteMentions: extractTasteMentions, tasteEnabled: scope.tasteEnabled, tasteCfg: scope.tasteCfg, tasteSnapshotForPrompt: scope.tasteSnapshotForPrompt, cfg: scope.cfg });
    return scope.buildTasteNudgeLineImpl(...args);
  };
scope.buildDeskBriefLines = function buildDeskBriefLines(...args) {
    if (!scope.buildDeskBriefLinesImpl) scope.buildDeskBriefLinesImpl = createBuildDeskBriefLines({ buildDeskBriefBlock: buildDeskBriefBlock, readDeskSnapshot: readDeskSnapshot, readHeavyLane: readHeavyLane, readUsageSummary: readUsageSummary, log: log, readHandyOffer: readHandyOffer, buildHandyOfferBlock: buildHandyOfferBlock, markHandyOfferTold: markHandyOfferTold, fs: fs, path: path, STATE_DIR: scope.STATE_DIR, getDeskBriefCache: () => scope.deskBriefCache, setDeskBriefCache: (v) => { scope.deskBriefCache = v; } });
    return scope.buildDeskBriefLinesImpl(...args);
  };
scope.currentMemeTaste = function currentMemeTaste() {
    const memeTaste = scope.tasteStore.memeTaste();
    const stats = memeStyleStats(scope.loadMemeIndex(), memeTaste, { maxCategories: 5 });
    return { memeTaste, stats };
  };
scope.updateAffinityForMessage = function updateAffinityForMessage(...args) {
    if (!scope.updateAffinityForMessageImpl) scope.updateAffinityForMessageImpl = createUpdateAffinityForMessage({ resolveAffinityConfig: resolveAffinityConfig, classifyMessage: classifyMessage, log: log, extractAxisSignals: extractAxisSignals, AXIS_META: AXIS_META, cfg: scope.cfg, affinityStore: scope.affinityStore, ROAST_TARGET_WORDS: scope.ROAST_TARGET_WORDS, ROAST_TARGET_RE: scope.ROAST_TARGET_RE });
    return scope.updateAffinityForMessageImpl(...args);
  };
scope.qzoneEnabled = function qzoneEnabled() {
    return scope.cfg.socialV2?.qzone?.enabled !== false;
  };
scope.lastQzonePostAt = function lastQzonePostAt(...args) {
    if (!scope.lastQzonePostAtImpl) scope.lastQzonePostAtImpl = createLastQzonePostAt({ fs: fs, readToolLog: readToolLog, QZONE_FILE: scope.QZONE_FILE, getQzoneLastPostCache: () => scope.qzoneLastPostCache, setQzoneLastPostCache: (v) => { scope.qzoneLastPostCache = v; } });
    return scope.lastQzonePostAtImpl(...args);
  };
scope.aliasCategoriesFor = function aliasCategoriesFor(...args) {
    if (!scope.aliasCategoriesForImpl) scope.aliasCategoriesForImpl = createAliasCategoriesFor({ MEME_INTENT_ALIASES: MEME_INTENT_ALIASES });
    return scope.aliasCategoriesForImpl(...args);
  };
scope.DELIVERY_FAIL_FILE = undefined;
scope.FACE_MAX_PER_MSG = undefined;
scope.FACE_SUPER_MODE = undefined;
scope.FACE_TABLE_FILE = undefined;
scope.ROAST_TARGET_RE = undefined;
scope.ROAST_TARGET_WORDS = undefined;
scope.SHARED_EMOTION_KEY = undefined;
scope.affinityShadow = undefined;
scope.affinityStore = undefined;
scope.aliasCategoriesForImpl = undefined;
scope.axesStore = undefined;
scope.axisSelfEval = undefined;
scope.bondStageStore = undefined;
scope.buildDeskBriefLinesImpl = undefined;
scope.buildFaceNudgeImpl = undefined;
scope.buildMemeContextImpl = undefined;
scope.buildMemeNudgeImpl = undefined;
scope.buildQzoneNudgeImpl = undefined;
scope.buildRoastNudgeLineImpl = undefined;
scope.buildTasteLineImpl = undefined;
scope.buildTasteNudgeLineImpl = undefined;
scope.deliveryNoticeSeen = undefined;
scope.deskBriefCache = undefined;
scope.emotionShadow = undefined;
scope.emotionStore = undefined;
scope.faceCfg = undefined;
scope.faceNudgeCursor = undefined;
scope.feedbackTimes = undefined;
scope.flushButlerNotificationImpl = undefined;
scope.flushPermissionNotificationsImpl = undefined;
scope.lastForcedAgentStickerSync = undefined;
scope.lastQzonePostAtImpl = undefined;
scope.learnerCollectors = undefined;
scope.learnerSessions = undefined;
scope.learnerWaiters = undefined;
scope.legacyBackendReady = undefined;
scope.legacyDb = undefined;
scope.loadMemeIndexImpl = undefined;
scope.memeIndexCache = undefined;
scope.memeIndexMtime = undefined;
scope.memeNudgeCursor = undefined;
scope.memePublicViewImpl = undefined;
scope.memeRecentIds = undefined;
scope.memeRootReal = undefined;
scope.mindStore = undefined;
scope.peerEmotionState = undefined;
scope.peopleEmotion = undefined;
scope.qzoneLastPostCache = undefined;
scope.recordDeliveryFailureImpl = undefined;
scope.relationshipForImpl = undefined;
scope.reloadConfigIntoMemoryImpl = undefined;
scope.resolveMemeFileImpl = undefined;
scope.resolveSpeakEmotionImpl = undefined;
scope.searchMemesImpl = undefined;
scope.shouldNoticeDeliveryImpl = undefined;
scope.slangEntries = undefined;
scope.slangExtractionCooldowns = undefined;
scope.slangLearnerSessionId = undefined;
scope.slangPendingSeen = undefined;
scope.slangResearchingIds = undefined;
scope.slangStoreWritable = undefined;
scope.slangSubmitTimes = undefined;
scope.slangTaskChain = undefined;
scope.slangWindows = undefined;
scope.stickerEntries = undefined;
scope.stickerStoreWritable = undefined;
scope.stickerSyncedAt = undefined;
scope.tasteCfgImpl = undefined;
scope.tasteSnapshotForPromptImpl = undefined;
scope.tasteStore = undefined;
scope.tierStore = undefined;
scope.tierVerifier = undefined;
scope.updateAffinityForMessageImpl = undefined;
;
;
;
;

  return false;
}
