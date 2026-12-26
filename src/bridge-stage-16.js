import { createEmotionDomain } from './emotion/emotion-domain.js';
import { ABANDON_HINTS, ABANDON_HINTS_LIGHT, FAREWELL_HINT, decideAbandonStance, detectAbandon, detectFarewell } from './emotion/emotion-modulation-lib.js';
import { CIRCLE, allowsWarmth, buildCircleLine, buildRelationStanceLine, circleOf, stanceOf } from './relation-stance-lib.js';
import { applyEmotionEvents, resolveDispositionConfig } from './disposition-lib.js';
import { buildAppraisalHint, resolveAppraisalConfig } from './emotion/emotion-appraisal.js';
import { buildEmotionPrompt, resolveEmotionConfig, buildOutreachNote, outreachBackoffMs, detectEmotionEvents } from './emotion/emotion-lib.js';
import { buildIntimacyToneLine, buildOwnerBondLine, resolveIntimacyEmotionConfig, resolveOwnerBondConfig, backoffRatioFor } from './intimacy-emotion-lib.js';
import { buildOrganicLines } from './organic-lib.js';
import { clearRupture, isSoftSignal, noteRupture, readRupture } from './rupture-lib.js';
import { comfortSampleLine, comfortTail, pickFormRule, ruptureTail, tenderizeCfg } from './expression-guard.js';
import { detectTone, INTENT_LEXICON, detectIntent } from './message-aim.js';
import { evaluateInterrupt, readFocus } from './autonomous/autonomous-attention-lib.js';
import { default as fs } from 'node:fs';
import { intimacyCurrentOfV2, randInt } from './bridge-pure-utils-misc.js';
import { log } from './bridge-log.js';
import { default as path } from 'node:path';
import { pickSceneHints } from './scene-cards-lib.js';
import { pushEvent as pushAutonomousEvent } from './autonomous/autonomous-clock-lib.js';
import { relationshipDynamicsBlock } from './relationship-dynamics.js';
import { resolveAffinityConfig, classifyMessage, buildGrudgeNudge } from './affinity/affinity-lib.js';
import { resolveMindConfig } from './mind/mind-lib.js';
import { resolveNegativeBondStage } from './bond-stage-lib.js';
import { stageGateOpen } from './relationship-lib.js';
import { stageInstruction } from './affinity/affinity-axes.js';
import { tierInstruction } from './relation-tiers.js';
import { createOutreachNoteFor } from './bridge-outreach-note-for.js';
import { createEvaluateOutreachGate } from './bridge-evaluate-outreach-gate.js';
import { createBuildContextOutputLine } from './bridge-build-context-output-line.js';
import { resolveContextConfig, detectContext, buildContextLine } from './context-lib.js';
import { detectRoast, pickRoastProbe } from './roast-lib.js';
import { createBuildEmotionReadLine } from './bridge-build-emotion-read-line.js';
import { readEmotion, buildEmotionReadLine as buildLocalEmotionReadLine } from './emotion/emotion-read-lib.js';
import { createBuildMindLine } from './bridge-build-mind-line.js';
import { createBuildAffinityNudgeLine } from './bridge-build-affinity-nudge-line.js';
import { createBuildIntentNudgeLine } from './bridge-build-intent-nudge-line.js';
import { createBuildDesktopHandLine } from './bridge-build-desktop-hand-line.js';
import { createBuildSoftForOwnerLine } from './bridge-build-soft-for-owner-line.js';
import { createBuildClosingNudgeLine } from './bridge-build-closing-nudge-line.js';
import { detectClosing, buildClosingNudge } from './closing-lib.js';
import { createBuildSelfClosingLine } from './bridge-build-self-closing-line.js';
import { EXPLICIT_END_RE } from './social/social-wake-rules.js';
import { NO_META_NARRATION } from './prompt-templates.js';
import { createBuildCrossChatLine } from './bridge-build-cross-chat-line.js';
import { isMineMessage } from './pure-helpers.js';
import { createBuildChatDirectoryLine } from './bridge-build-chat-directory-line.js';
import { buildResidentLine as _buildResidentLine } from './social/social-resident-prompt.js';
import { createSendMemeV2 } from './bridge-send-meme-v2.js';
import { createSendPhotoFileV2 } from './bridge-send-photo-file-v2.js';
import { createSaveMemeV2 } from './bridge-save-meme-v2.js';
import { createFetchMemeV2 } from './bridge-meme-fetch.js';
import { safeFetch, safeFetchBuffer } from './safe-fetch.js';
import { saveStickerStore, mergeStickerLibrary, findSticker } from './sticker-lib.js';
import { createOnebotHttpAction } from './bridge-onebot-http-action.js';
import { createSyncStickerLibrary } from './bridge-sync-sticker-library.js';
import { createGetStickerImageData } from './bridge-get-sticker-image-data.js';
import { createExtractImageUrlsFromHtml } from './bridge-extract-image-urls-from-html.js';
import { createGrantDesktopLease } from './bridge-grant-desktop-lease.js';
// 阶段函数：runStage16（原 D:/qq-bridge-split/src/bridge.js L2715~L2889，共 175 行）｜scope = 共享状态 S；返回 true 表示 main 应就地退出。
export async function runStage16(scope) {
scope.__emotionDomain = null;
scope.getEmotionDomain = function getEmotionDomain() {
    if (!scope.__emotionDomain) scope.__emotionDomain = createEmotionDomain({
      ABANDON_HINTS: ABANDON_HINTS, ABANDON_HINTS_LIGHT: ABANDON_HINTS_LIGHT, CIRCLE: CIRCLE, FAREWELL_HINT: FAREWELL_HINT, ROOT: scope.ROOT, STATE_DIR: scope.STATE_DIR, allowsWarmth: allowsWarmth, applyEmotionEvents: applyEmotionEvents, bondStageStore: scope.bondStageStore, buildAppraisalHint: buildAppraisalHint, buildCircleLine: buildCircleLine, buildEmotionPrompt: buildEmotionPrompt, buildIntimacyToneLine: buildIntimacyToneLine, buildOrganicLines: buildOrganicLines, buildOwnerBondLine: buildOwnerBondLine, buildRelationStanceLine: buildRelationStanceLine, cfg: scope.cfg, circleOf: circleOf, clearRupture: clearRupture, comfortSampleLine: comfortSampleLine, comfortTail: comfortTail, decideAbandonStance: decideAbandonStance, detectAbandon: detectAbandon, detectFarewell: detectFarewell, detectTone: detectTone, emotionKeyOf: scope.emotionKeyOf, emotionShadow: scope.emotionShadow, emotionStore: scope.emotionStore, evaluateInterrupt: evaluateInterrupt, fs: fs, getSocialV2State: scope.getSocialV2State, intimacyCurrentOfV2: intimacyCurrentOfV2, intimacyDetailOfV2: scope.intimacyDetailOfV2, isOwnerPrivateKey: scope.isOwnerPrivateKey, isSoftSignal: isSoftSignal, kickMindWebSearch: scope.kickMindWebSearch, loadConfig: scope.loadConfig, log: log, mindStore: scope.mindStore, noteRupture: noteRupture, outreachNoteFor: scope.outreachNoteFor, path: path, peopleEmotion: scope.peopleEmotion, pickFormRule: pickFormRule, pickSceneHints: pickSceneHints, pushAutonomousEvent: pushAutonomousEvent, readFocus: readFocus, readRupture: readRupture, relationshipDynamicsBlock: relationshipDynamicsBlock, relationshipFor: scope.relationshipFor, resolveAffinityConfig: resolveAffinityConfig, resolveAppraisalConfig: resolveAppraisalConfig, resolveDispositionConfig: resolveDispositionConfig, resolveEmotionConfig: resolveEmotionConfig, resolveIntimacyEmotionConfig: resolveIntimacyEmotionConfig, resolveMindConfig: resolveMindConfig, resolveNegativeBondStage: resolveNegativeBondStage, resolveOwnerBondConfig: resolveOwnerBondConfig, ruptureTail: ruptureTail, social: scope.social, socialV2: scope.socialV2, stageGateOpen: stageGateOpen, stageInstruction: stageInstruction, stanceOf: stanceOf, tenderizeCfg: tenderizeCfg, tierInstruction: tierInstruction, tierStore: scope.tierStore, tierVerifier: scope.tierVerifier,
    });
    return scope.__emotionDomain;
  };
scope.updateEmotionForMessage = function updateEmotionForMessage(key, sender, text, isOwner, quoteTargetIsSelf, media = [], senderQq = '') {
    return scope.getEmotionDomain().updateEmotionForMessage(key, sender, text, isOwner, quoteTargetIsSelf, media, senderQq);
  };
scope.outreachNoteForImpl = null;
scope.outreachNoteFor = function outreachNoteFor(...args) {
    if (!scope.outreachNoteForImpl) scope.outreachNoteForImpl = createOutreachNoteFor({ log: log, buildOutreachNote: buildOutreachNote, emotionStore: scope.emotionStore, peopleEmotion: scope.peopleEmotion });
    return scope.outreachNoteForImpl(...args);
  };
scope.evaluateOutreachGateImpl = null;
scope.evaluateOutreachGate = function evaluateOutreachGate(...args) {
    if (!scope.evaluateOutreachGateImpl) scope.evaluateOutreachGateImpl = createEvaluateOutreachGate({ outreachBackoffMs: outreachBackoffMs, intimacyCurrentOfV2: intimacyCurrentOfV2, backoffRatioFor: backoffRatioFor, resolveIntimacyEmotionConfig: resolveIntimacyEmotionConfig, getSocialV2State: scope.getSocialV2State, intimacyDetailOfV2: scope.intimacyDetailOfV2, isOwnerPrivateKey: scope.isOwnerPrivateKey, emotionStore: scope.emotionStore, cfg: scope.cfg });
    return scope.evaluateOutreachGateImpl(...args);
  };
scope.buildEmotionLine = function buildEmotionLine(key, reason, qq = '') {
    return scope.getEmotionDomain().buildEmotionLine(key, reason, qq);
  };
scope.buildContextOutputLineImpl = null;
scope.buildContextOutputLine = function buildContextOutputLine(...args) {
    if (!scope.buildContextOutputLineImpl) scope.buildContextOutputLineImpl = createBuildContextOutputLine({ resolveContextConfig: resolveContextConfig, detectEmotionEvents: detectEmotionEvents, classifyMessage: classifyMessage, detectRoast: detectRoast, pickRoastProbe: pickRoastProbe, detectContext: detectContext, buildContextLine: buildContextLine, log: log, cfg: scope.cfg, social: scope.social, ROAST_TARGET_WORDS: scope.ROAST_TARGET_WORDS, ROAST_TARGET_RE: scope.ROAST_TARGET_RE });
    return scope.buildContextOutputLineImpl(...args);
  };
scope.buildEmotionReadLineImpl = null;
scope.buildEmotionReadLine = function buildEmotionReadLine(...args) {
    if (!scope.buildEmotionReadLineImpl) scope.buildEmotionReadLineImpl = createBuildEmotionReadLine({ readEmotion: readEmotion, buildLocalEmotionReadLine: buildLocalEmotionReadLine, log: log, social: scope.social, ROAST_TARGET_WORDS: scope.ROAST_TARGET_WORDS, ROAST_TARGET_RE: scope.ROAST_TARGET_RE });
    return scope.buildEmotionReadLineImpl(...args);
  };
scope.buildMindLine = function buildMindLine(...args) {
    if (!scope.buildMindLineImpl) scope.buildMindLineImpl = createBuildMindLine({ resolveMindConfig: resolveMindConfig, log: log, cfg: scope.cfg, mindStore: scope.mindStore });
    return scope.buildMindLineImpl(...args);
  };
scope.buildAffinityNudgeLine = function buildAffinityNudgeLine(...args) {
    if (!scope.buildAffinityNudgeLineImpl) scope.buildAffinityNudgeLineImpl = createBuildAffinityNudgeLine({ resolveAffinityConfig: resolveAffinityConfig, pickRoastProbe: pickRoastProbe, buildGrudgeNudge: buildGrudgeNudge, log: log, cfg: scope.cfg, affinityStore: scope.affinityStore });
    return scope.buildAffinityNudgeLineImpl(...args);
  };
scope.buildIntentNudgeLine = function buildIntentNudgeLine(...args) {
    if (!scope.buildIntentNudgeLineImpl) scope.buildIntentNudgeLineImpl = createBuildIntentNudgeLine({ INTENT_LEXICON: INTENT_LEXICON, detectIntent: detectIntent, log: log, cfg: scope.cfg, INTENT_NUDGE_WINDOW_MS: scope.INTENT_NUDGE_WINDOW_MS });
    return scope.buildIntentNudgeLineImpl(...args);
  };
scope.maybeGrantDesktopLease = function maybeGrantDesktopLease(key, kind, userId, text) {
    if (kind !== 'group' || !scope.cfg.ownerQQ) return null;
    if (String(userId ?? '') !== String(scope.cfg.ownerQQ)) return null;
    const plain = String(text || '');
    if (!plain || !scope.DESKTOP_INTENT_RE.test(plain)) return null;
    return scope.grantDesktopLease(key, plain);
  };
scope.buildDesktopHandLine = function buildDesktopHandLine(...args) {
    if (!scope.buildDesktopHandLineImpl) scope.buildDesktopHandLineImpl = createBuildDesktopHandLine({ readDesktopLease: scope.readDesktopLease });
    return scope.buildDesktopHandLineImpl(...args);
  };
scope.buildSoftForOwnerLine = function buildSoftForOwnerLine(...args) {
    if (!scope.buildSoftForOwnerLineImpl) scope.buildSoftForOwnerLineImpl = createBuildSoftForOwnerLine({ log: log, cfg: scope.cfg });
    return scope.buildSoftForOwnerLineImpl(...args);
  };
scope.buildClosingNudgeLine = function buildClosingNudgeLine(...args) {
    if (!scope.buildClosingNudgeLineImpl) scope.buildClosingNudgeLineImpl = createBuildClosingNudgeLine({ pickRoastProbe: pickRoastProbe, detectClosing: detectClosing, buildClosingNudge: buildClosingNudge, log: log, cfg: scope.cfg });
    return scope.buildClosingNudgeLineImpl(...args);
  };
scope.buildSelfClosingLine = function buildSelfClosingLine(...args) {
    if (!scope.buildSelfClosingLineImpl) scope.buildSelfClosingLineImpl = createBuildSelfClosingLine({ EXPLICIT_END_RE: EXPLICIT_END_RE, log: log, NO_META_NARRATION: NO_META_NARRATION, cfg: scope.cfg, SELF_CLOSING_WINDOW_MS: scope.SELF_CLOSING_WINDOW_MS });
    return scope.buildSelfClosingLineImpl(...args);
  };
scope.buildCrossChatLine = function buildCrossChatLine(...args) {
    if (!scope.buildCrossChatLineImpl) scope.buildCrossChatLineImpl = createBuildCrossChatLine({ isMineMessage: isMineMessage, log: log, isOwnPrivateKey: scope.isOwnPrivateKey, cfg: scope.cfg, socialV2: scope.socialV2 });
    return scope.buildCrossChatLineImpl(...args);
  };
scope.buildChatDirectoryLine = function buildChatDirectoryLine(...args) {
    if (!scope.buildChatDirectoryLineImpl) scope.buildChatDirectoryLineImpl = createBuildChatDirectoryLine({ ownPrivateKeySet: scope.ownPrivateKeySet, isOwnPrivateKey: scope.isOwnPrivateKey, cfg: scope.cfg });
    return scope.buildChatDirectoryLineImpl(...args);
  };
scope.buildResidentLine = function buildResidentLine(key) {
    return _buildResidentLine(scope.residentBudgetV2(scope.getSocialV2State(key), key), { closingTools: scope.closingTools });
  };
scope.sendMemeV2 = async function sendMemeV2MemeV2(...args) {
    if (!scope.sendMemeV2Impl) scope.sendMemeV2Impl = createSendMemeV2({ fs: fs, randInt: randInt, memeEnabled: scope.memeEnabled, loadMemeIndex: scope.loadMemeIndex, resolveMemeFile: scope.resolveMemeFile, assertGroupSpeakable: scope.assertGroupSpeakable, captureSendGuard: scope.captureSendGuard, rememberMemeUsed: scope.rememberMemeUsed, memePublicView: scope.memePublicView, cfg: scope.cfg, sleep: scope.sleep, getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } });
    return scope.sendMemeV2Impl(...args);
  };
scope.sendPhotoFileV2 = async function sendPhotoFileV2FileV2(...args) {
    if (!scope.sendPhotoFileV2Impl) scope.sendPhotoFileV2Impl = createSendPhotoFileV2({ path: path, fs: fs, randInt: randInt, shouldBlockSilentReply: scope.shouldBlockSilentReply, groupBudgetSendError: scope.groupBudgetSendError, assertGroupSpeakable: scope.assertGroupSpeakable, captureSendGuard: scope.captureSendGuard, ALBUM_OUT_DIR: scope.ALBUM_OUT_DIR, cfg: scope.cfg, sleep: scope.sleep, getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } });
    return scope.sendPhotoFileV2Impl(...args);
  };
scope.saveMemeV2 = async function saveMemeV2MemeV2(...args) {
    if (!scope.saveMemeV2Impl) scope.saveMemeV2Impl = createSaveMemeV2({ memeEnabled: scope.memeEnabled, memeCollectCfg: scope.memeCollectCfg, getSocialV2State: scope.getSocialV2State, fetchOneBotImage: scope.fetchOneBotImage, persistMemeBuffer: scope.persistMemeBuffer });
    return scope.saveMemeV2Impl(...args);
  };
scope.fetchMemeV2 = async function fetchMemeV2MemeV2(key, options = {}) {
    if (!scope.fetchMemeV2Impl) {
      scope.fetchMemeV2Impl = createFetchMemeV2({
        safeFetch: safeFetch, safeFetchBuffer: safeFetchBuffer, memeEnabled: scope.memeEnabled, memeFetchCfg: scope.memeFetchCfg, memeCollectCfg: scope.memeCollectCfg,
        acceptImageBuffer: scope.acceptImageBuffer, persistMemeBuffer: scope.persistMemeBuffer, extractImageUrlsFromHtml: scope.extractImageUrlsFromHtml,
        MEME_FETCH_MAX_PER_MIN: scope.MEME_FETCH_MAX_PER_MIN, MEME_FETCH_PAGE_MAX_CHARS: scope.MEME_FETCH_PAGE_MAX_CHARS, memeFetchTimes: scope.memeFetchTimes,
      });
    }
    return scope.fetchMemeV2Impl(key, options);
  };
scope.saveStickerStoreSafe = function saveStickerStoreSafe() {
    if (!scope.stickerStoreWritable) return; // 读失败时绝不回写，避免把「损坏」当成「空库」落盘
    try { saveStickerStore(scope.STICKER_FILE, scope.stickerEntries); } catch (error) { log('保存表情库失败:', error?.message ?? error); }
  };
scope.onebotHttpAction = async function onebotHttpActionAction(...args) {
    if (!scope.onebotHttpActionImpl) scope.onebotHttpActionImpl = createOnebotHttpAction({ cfg: scope.cfg });
    return scope.onebotHttpActionImpl(...args);
  };
scope.syncStickerLibrary = async function syncStickerLibraryibrary(...args) {
    if (!scope.syncStickerLibraryImpl) scope.syncStickerLibraryImpl = createSyncStickerLibrary({ log: log, mergeStickerLibrary: mergeStickerLibrary, onebotHttpAction: scope.onebotHttpAction, saveStickerStoreSafe: scope.saveStickerStoreSafe, cfg: scope.cfg, stickerEntries: scope.stickerEntries, bot: scope.bot, getStickerEntries: () => scope.stickerEntries, setStickerEntries: (v) => { scope.stickerEntries = v; }, getStickerSyncedAt: () => scope.stickerSyncedAt, setStickerSyncedAt: (v) => { scope.stickerSyncedAt = v; } });
    return scope.syncStickerLibraryImpl(...args);
  };
scope.getStickerImageData = async function getStickerImageDatageData(...args) {
    if (!scope.getStickerImageDataImpl) scope.getStickerImageDataImpl = createGetStickerImageData({ findSticker: findSticker, syncStickerLibrary: scope.syncStickerLibrary, stickerEntries: scope.stickerEntries });
    return scope.getStickerImageDataImpl(...args);
  };
scope.readDesktopLease = function readDesktopLease() {
    try { return JSON.parse(fs.readFileSync(scope.DESKTOP_LEASE_FILE, 'utf8')); } catch { return null; }
  };
scope.memeCollectCfg = function memeCollectCfg() {
    const raw = scope.cfg.socialV2?.memes?.collect;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  };
scope.memeFetchCfg = function memeFetchCfg() {
    const raw = scope.cfg.socialV2?.memes?.fetch;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  };
scope.extractImageUrlsFromHtml = function extractImageUrlsFromHtml(...args) {
    if (!scope.extractImageUrlsFromHtmlImpl) scope.extractImageUrlsFromHtmlImpl = createExtractImageUrlsFromHtml({ MEME_IMG_NOISE_RE: scope.MEME_IMG_NOISE_RE, MEME_IMG_EXT_RE: scope.MEME_IMG_EXT_RE });
    return scope.extractImageUrlsFromHtmlImpl(...args);
  };
scope.grantDesktopLease = function grantDesktopLease(...args) {
    if (!scope.grantDesktopLeaseImpl) scope.grantDesktopLeaseImpl = createGrantDesktopLease({ log: log, desktopLeaseTtlMs: scope.desktopLeaseTtlMs, cfg: scope.cfg, DESKTOP_LEASE_FILE: scope.DESKTOP_LEASE_FILE , atomicWriteText: scope.atomicWriteText});
    return scope.grantDesktopLeaseImpl(...args);
  };
scope.ALBUM_OUT_DIR = undefined;
scope.DESKTOP_INTENT_RE = undefined;
scope.DESKTOP_LEASE_FILE = undefined;
scope.INTENT_NUDGE_WINDOW_MS = undefined;
scope.MEME_CREATE_STATE_FILE = undefined;
scope.MEME_FETCH_MAX_PER_MIN = undefined;
scope.MEME_FETCH_PAGE_MAX_CHARS = undefined;
scope.MEME_IMG_EXT_RE = undefined;
scope.MEME_IMG_NOISE_RE = undefined;
scope.SELF_CLOSING_WINDOW_MS = undefined;
scope.assertOutboundAuditOkImpl = undefined;
scope.buildAffinityNudgeLineImpl = undefined;
scope.buildChatDirectoryLineImpl = undefined;
scope.buildClosingNudgeLineImpl = undefined;
scope.buildCrossChatLineImpl = undefined;
scope.buildDesktopHandLineImpl = undefined;
scope.buildIntentNudgeLineImpl = undefined;
scope.buildMindLineImpl = undefined;
scope.buildSelfClosingLineImpl = undefined;
scope.buildSoftForOwnerLineImpl = undefined;
scope.desktopLeaseTtlMs = undefined;
scope.extractImageUrlsFromHtmlImpl = undefined;
scope.fetchMemeV2Impl = undefined;
scope.fileSendTimes = undefined;
scope.getStickerImageDataImpl = undefined;
scope.grantDesktopLeaseImpl = undefined;
scope.memeFetchTimes = undefined;
scope.onebotHttpActionImpl = undefined;
scope.persistMemeBuffer = undefined;
scope.saveMemeV2Impl = undefined;
scope.sendMemeV2Impl = undefined;
scope.sendPhotoFileV2Impl = undefined;
scope.syncStickerLibraryImpl = undefined;
scope.voiceSendTimes = undefined;
;
;
;
;
;

  return false;
}
