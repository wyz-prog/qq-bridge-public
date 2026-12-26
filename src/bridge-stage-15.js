import { createAssertOutboundAuditOk } from './bridge-assert-outbound-audit-ok.js';
import { SENSITIVE_RE } from './sensitive.js';
import { log, logThrottled } from './bridge-log.js';
import { createVoiceCfg } from './bridge-voice-cfg.js';
import { default as path } from 'node:path';
import { createVoiceLibrary } from './bridge-voice-library.js';
import { listAudioFiles, resolveAudioSource, safeJoinLibrary, AUDIO_EXTS, formatBytes, inspectAudio, processAudioVolume, describeAudio, cleanupTemp, resolveAudioProcessing } from './send-voice-lib.js';
import { default as fs } from 'node:fs';
import { createResolveVoicePathForV2 } from './bridge-voice-path.js';
import { voicePathInsideLibrary, stripUnknownFaceTags } from './bridge-islands-peel-2.js';
import { createResolveVoicePathForOperator } from './bridge-resolve-voice-path-for-operator.js';
import { createFileCfg } from './bridge-file-cfg.js';
import { createInspectSendFile } from './bridge-inspect-send-file.js';
import { createResolveFilePathForV2 } from './bridge-resolve-file-path-for-v2.js';
import { normalizeLocalFilePath, fileLibraryLookup, loadAgnesAccounts } from './bridge-islands-peel-1.js';
import { createResolveFilePathForOperator } from './bridge-resolve-file-path-for-operator.js';
import { createFileBudgetCheck } from './bridge-file-budget-check.js';
import { createVoiceBudgetCheck } from './bridge-voice-budget-check.js';
import { createSendVoiceV2 } from './bridge-voice-send.js';
import { createSendFileV2 } from './bridge-file-send.js';
import { sanitizeSendFileName } from './bridge-io-utils.js';
import { guardEgress, openRecallWindow } from './egress-guard-lib.js';
import { createVerifyFileUploadedV2 } from './bridge-verify-file-uploaded-v2.js';
import { createVerifyVoiceMessageSent } from './bridge-verify-voice-message-sent.js';
import { createSendVoiceForV2 } from './bridge-send-voice-for-v2.js';
import { createSendStickerV2 } from './bridge-sticker-send.js';
import { findSticker, markStickerUsed, applyStickerNote } from './sticker-lib.js';
import { safeFetchBuffer, safeFetchRawBuffer, looksLikeImageBuffer } from './safe-fetch.js';
import { randInt, emojiIdFromFileName, emojiCdnCandidates, promotionPlanKey } from './bridge-pure-utils-misc.js';
import { createApplyStickerNoteV2 } from './bridge-apply-sticker-note-v2.js';
import { createEnsureGeneratedIndexLoaded } from './bridge-ensure-generated-index-loaded.js';
import { createGenerateImageViaAgnes } from './bridge-image-agnes.js';
import { default as crypto } from 'node:crypto';
import { createGenerateGifV2 } from './bridge-gif-generate.js';
import { createSocialMediaDomain } from './social/social-media-domain.js';
import { buildModulatedLine } from './emotion/emotion-modulation-lib.js';
import { circleOf } from './relation-stance-lib.js';
import { detectIntent, detectTone, resolveAim } from './message-aim.js';
import { isSystemNotice } from './system-notice.js';
import { markLaterUsed } from './self/self-spontaneous-lib.js';
import { noteMessage as noteDayMessage } from './chat-day-archive.js';
import { readEmotion } from './emotion/emotion-read-lib.js';
import { resolveAffinityConfig } from './affinity/affinity-lib.js';
import { sanitizeForwardId } from './forward.js';
import { sanitizeMediaSummary, getFaceTable } from './message-segments.js';
import { seenForwardIds, lastSendFailed, recentSendLedger, sessionModelCache, modelAppliedSessions, modelChainCursor } from './bridge-state.js';
import { transcodeVideoToGif } from './media-normalize.js';
import { truncateText, truncateTextTail, splitForQQ } from './md-to-plain.js';
import { createTakeVideoJobNotices } from './bridge-take-video-job-notices.js';
import { createAckVideoJobNotices } from './bridge-ack-video-job-notices.js';
import { createPruneMemeJobs } from './bridge-prune-meme-jobs.js';
import { createSaveMemeJobs } from './bridge-save-meme-jobs.js';
import { createTakeMemeJobNotices } from './bridge-take-meme-job-notices.js';
import { createSaveGeneratedIndex } from './bridge-save-generated-index.js';
import { createPruneGeneratedImages } from './bridge-prune-generated-images.js';
import { createGenerateSlideshowGifV2 } from './bridge-slideshow-gif.js';
import { imagesToVideo } from './slideshow-video.js';
import { createRecordVoiceSentV2 } from './bridge-record-voice-sent-v2.js';
import { createAckMemeJobNotices } from './bridge-ack-meme-job-notices.js';
import { createRunMemeJobV2 } from './bridge-run-meme-job-v2.js';
import { createDeliverGeneratedImageV2 } from './bridge-deliver-generated-image-v2.js';
import { createBeginVideoGifJob } from './bridge-begin-video-gif-job.js';
import { createResolveRefImageFromMessage } from './bridge-resolve-ref-image-from-message.js';
import { createSendGeneratedImageV2 } from './bridge-send-generated-image-v2.js';
import { createSaveSlangStore } from './bridge-save-slang-store.js';
import { saveSlang, SLANG_MAX_ENTRIES } from './slang/slang-learner.js';
import { refreshArchiveShards } from './slang/slang-archive.js';
import { createGroupBudgetSendError } from './bridge-group-budget-send-error.js';
import { begLicenseActive } from './food-bank.js';
import { createOwnPrivateKeySet } from './bridge-own-private-key-set.js';
import { createReconcileSessionPolicies } from './bridge-reconcile-session-policies.js';
import { createClosingTools } from './bridge-closing-tools.js';
import { createSendToQQ } from './bridge-send-text.js';
import { stripQuotedEcho } from './quote-data.js';
import { shapeOutbound } from './outbound/outbound-shape.js';
import { describeHits } from './outbound/outbound-guard.js';
import { protectFaceTags, restoreFaceTags, splitFaceText, buildFaceSegmentData } from './qq-face-lib.js';
import { isDuplicateSend } from './repeat-guard.js';
import { createAssertGroupSpeakable } from './bridge-assert-group-speakable.js';
import { muteStatusText, mimeFromBuffer, mimeFromUrl, isProbablySafeImageFileRef } from './bridge-pure-utils-more.js';
import { createOnebotSend } from './bridge-onebot-send.js';
import { escapeCqText } from './text/text-guards.js';
import { createAcceptImageBuffer } from './bridge-accept-image-buffer.js';
import { getImageDimensions } from './bridge-pure.js';
import { createFetchOneBotImage } from './bridge-onebot-image.js';
import { base64FromMaybe } from './bridge-pure-utils.js';
import { createSendMessagesV2 } from './bridge-send-messages.js';
import { sanitizeOutgoingText } from './outgoing-text.mjs';
import { createCaptureSendGuard } from './bridge-capture-send-guard.js';
import { createSchedulePromotionExpiry } from './bridge-schedule-promotion-expiry.js';
import { createRefreshAutoPromotion } from './bridge-auto-promotion.js';
import { createScheduleAutoPromotion } from './bridge-schedule-auto-promotion.js';
import { createRunVideoGifJob } from './bridge-video-gif-job.js';
// 阶段函数：runStage15（原 D:/qq-bridge-split/src/bridge.js L2890~L3235，共 346 行）｜scope = 共享状态 S；返回 true 表示 main 应就地退出。
export async function runStage15(scope) {
scope.assertOutboundAuditOk = function assertOutboundAuditOk(...args) {
    if (!scope.assertOutboundAuditOkImpl) scope.assertOutboundAuditOkImpl = createAssertOutboundAuditOk({ SENSITIVE_RE: SENSITIVE_RE, log: log, shouldAuditKey: scope.shouldAuditKey , KNOWN_AGENT_TOKENS: scope.KNOWN_AGENT_TOKENS, appendActivity: scope.appendActivity});
    return scope.assertOutboundAuditOkImpl(...args);
  };
scope.voiceCfgImpl = null;
scope.voiceCfg = function voiceCfg(...args) {
    if (!scope.voiceCfgImpl) scope.voiceCfgImpl = createVoiceCfg({ path: path, cfg: scope.cfg , ROOT: scope.ROOT});
    return scope.voiceCfgImpl(...args);
  };
scope.voiceLibraryImpl = null;
scope.voiceLibrary = function voiceLibrary(...args) {
    if (!scope.voiceLibraryImpl) scope.voiceLibraryImpl = createVoiceLibrary({ listAudioFiles: listAudioFiles, fs: fs, path: path, voiceCfg: scope.voiceCfg });
    return scope.voiceLibraryImpl(...args);
  };
scope.resolveVoicePathForV2 = function resolveVoicePathForV2(...args) {
    if (!scope.resolveVoicePathForV2Impl) scope.resolveVoicePathForV2Impl = createResolveVoicePathForV2({ path: path, resolveAudioSource: resolveAudioSource, voicePathInsideLibrary: voicePathInsideLibrary, safeJoinLibrary: safeJoinLibrary, fs: fs, AUDIO_EXTS: AUDIO_EXTS, voiceCfg: scope.voiceCfg, voiceLibrary: scope.voiceLibrary });
    return scope.resolveVoicePathForV2Impl(...args);
  };
scope.resolveVoicePathForOperator = function resolveVoicePathForOperator(...args) {
    if (!scope.resolveVoicePathForOperatorImpl) scope.resolveVoicePathForOperatorImpl = createResolveVoicePathForOperator({ resolveAudioSource: resolveAudioSource, path: path, voiceCfg: scope.voiceCfg });
    return scope.resolveVoicePathForOperatorImpl(...args);
  };
scope.fileCfg = function fileCfg(...args) {
    if (!scope.fileCfgImpl) scope.fileCfgImpl = createFileCfg({ path: path, cfg: scope.cfg, DEFAULT_FILE_EXTS: scope.DEFAULT_FILE_EXTS , ROOT: scope.ROOT});
    return scope.fileCfgImpl(...args);
  };
scope.inspectSendFile = function inspectSendFile(...args) {
    if (!scope.inspectSendFileImpl) scope.inspectSendFileImpl = createInspectSendFile({ fs: fs, formatBytes: formatBytes, path: path, fileCfg: scope.fileCfg });
    return scope.inspectSendFileImpl(...args);
  };
scope.resolveFilePathForV2 = function resolveFilePathForV2(...args) {
    if (!scope.resolveFilePathForV2Impl) scope.resolveFilePathForV2Impl = createResolveFilePathForV2({ path: path, normalizeLocalFilePath: normalizeLocalFilePath, voicePathInsideLibrary: voicePathInsideLibrary, fileLibraryLookup: fileLibraryLookup, fs: fs, fileCfg: scope.fileCfg });
    return scope.resolveFilePathForV2Impl(...args);
  };
scope.resolveFilePathForOperator = function resolveFilePathForOperator(...args) {
    if (!scope.resolveFilePathForOperatorImpl) scope.resolveFilePathForOperatorImpl = createResolveFilePathForOperator({ path: path, normalizeLocalFilePath: normalizeLocalFilePath, fs: fs, fileLibraryLookup: fileLibraryLookup, fileCfg: scope.fileCfg });
    return scope.resolveFilePathForOperatorImpl(...args);
  };
scope.fileBudgetCheck = function fileBudgetCheck(...args) {
    if (!scope.fileBudgetCheckImpl) scope.fileBudgetCheckImpl = createFileBudgetCheck({ fileSendTimes: scope.fileSendTimes });
    return scope.fileBudgetCheckImpl(...args);
  };
scope.fileBudgetCommit = function fileBudgetCommit(scopeKey, at = Date.now()) {
    const bucket = (scope.fileSendTimes.get(scopeKey) ?? []).filter((t) => at - t < 3600000);
    bucket.push(at);
    scope.fileSendTimes.set(scopeKey, bucket);
  };
scope.voiceBudgetCheck = function voiceBudgetCheck(...args) {
    if (!scope.voiceBudgetCheckImpl) scope.voiceBudgetCheckImpl = createVoiceBudgetCheck({ voiceSendTimes: scope.voiceSendTimes });
    return scope.voiceBudgetCheckImpl(...args);
  };
scope.voiceBudgetCommit = function voiceBudgetCommit(scopeKey, at = Date.now()) {
    const bucket = (scope.voiceSendTimes.get(scopeKey) ?? []).filter((t) => at - t < 3600000);
    bucket.push(at);
    scope.voiceSendTimes.set(scopeKey, bucket);
  };
scope.sendVoiceV2 = async function sendVoiceV2oiceV2(...args) {
    if (!scope.sendVoiceV2Impl) scope.sendVoiceV2Impl = createSendVoiceV2({ path: path, inspectAudio: inspectAudio, processAudioVolume: processAudioVolume, describeAudio: describeAudio, cleanupTemp: cleanupTemp, voiceCfg: scope.voiceCfg, assertOutboundAuditOk: scope.assertOutboundAuditOk, captureSendGuard: scope.captureSendGuard, assertGroupSpeakable: scope.assertGroupSpeakable, cfg: scope.cfg , getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } });
    return scope.sendVoiceV2Impl(...args);
  };
scope.sendFileV2 = async function sendFileV2FileV2(...args) {
    if (!scope.sendFileV2Impl) scope.sendFileV2Impl = createSendFileV2({ path: path, sanitizeSendFileName: sanitizeSendFileName, guardEgress: guardEgress, formatBytes: formatBytes, fileCfg: scope.fileCfg, assertOutboundAuditOk: scope.assertOutboundAuditOk, inspectSendFile: scope.inspectSendFile, captureSendGuard: scope.captureSendGuard, assertGroupSpeakable: scope.assertGroupSpeakable, cfg: scope.cfg , getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } , STATE_DIR: scope.STATE_DIR});
    return scope.sendFileV2Impl(...args);
  };
scope.verifyFileUploadedV2 = async function verifyFileUploadedV2adedV2(...args) {
    if (!scope.verifyFileUploadedV2Impl) scope.verifyFileUploadedV2Impl = createVerifyFileUploadedV2({ log: log, cfg: scope.cfg });
    return scope.verifyFileUploadedV2Impl(...args);
  };
scope.recordFileSentV2 = function recordFileSentV2(key, sent) {
    scope.recordVoiceSentV2(key, sent, `[文件 ${sent.detail}]`);
  };
scope.verifyVoiceMessageSent = async function verifyVoiceMessageSentgeSent(...args) {
    if (!scope.verifyVoiceMessageSentImpl) scope.verifyVoiceMessageSentImpl = createVerifyVoiceMessageSent({ log: log, cfg: scope.cfg });
    return scope.verifyVoiceMessageSentImpl(...args);
  };
scope.sendVoiceForV2 = async function sendVoiceForV2eForV2(...args) {
    if (!scope.sendVoiceForV2Impl) scope.sendVoiceForV2Impl = createSendVoiceForV2({ resolveAudioProcessing: resolveAudioProcessing, log: log, path: path, voiceCfg: scope.voiceCfg, resolveVoicePathForV2: scope.resolveVoicePathForV2, voiceBudgetCheck: scope.voiceBudgetCheck, sendVoiceV2: scope.sendVoiceV2, voiceBudgetCommit: scope.voiceBudgetCommit, recordVoiceSentV2: scope.recordVoiceSentV2, verifyVoiceMessageSent: scope.verifyVoiceMessageSent, cfg: scope.cfg , appendActivity: scope.appendActivity});
    return scope.sendVoiceForV2Impl(...args);
  };
scope.sendStickerV2 = async function sendStickerV2ckerV2(...args) {
    if (!scope.sendStickerV2Impl) scope.sendStickerV2Impl = createSendStickerV2({ findSticker: findSticker, safeFetchBuffer: safeFetchBuffer, randInt: randInt, markStickerUsed: markStickerUsed, captureSendGuard: scope.captureSendGuard, syncStickerLibrary: scope.syncStickerLibrary, assertGroupSpeakable: scope.assertGroupSpeakable, saveStickerStoreSafe: scope.saveStickerStoreSafe, MAX_MEDIA_BYTES: scope.MAX_MEDIA_BYTES, cfg: scope.cfg , getStickerEntries: () => scope.stickerEntries, setStickerEntries: (v) => { scope.stickerEntries = v; }, getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } , sleep: scope.sleep});
    return scope.sendStickerV2Impl(...args);
  };
scope.applyStickerNoteV2 = function applyStickerNoteV2(...args) {
    if (!scope.applyStickerNoteV2Impl) scope.applyStickerNoteV2Impl = createApplyStickerNoteV2({ applyStickerNote: applyStickerNote, saveStickerStoreSafe: scope.saveStickerStoreSafe, stickerEntries: scope.stickerEntries, getStickerEntries: () => scope.stickerEntries, setStickerEntries: (v) => { scope.stickerEntries = v; }});
    return scope.applyStickerNoteV2Impl(...args);
  };
scope.setStickerRemarkV2 = async function setStickerRemarkV2markV2(stickerId, remark) {
    const synced = await scope.syncStickerLibrary(false);
    const entry = findSticker(synced?.entries ?? scope.stickerEntries, stickerId);
    if (!entry) throw new Error(`找不到表情 ${stickerId}，请先用 qq_tool_call({name:"qq_list_stickers", arguments:{}}) 获取有效 id`);
    const cleanRemark = String(remark ?? '').trim().slice(0, 50);
    const response = await scope.bot.request('modify_custom_face', { emoji_id: entry.id, desc: cleanRemark });
    if (!response || response.status !== 'ok' || response.retcode !== 0) {
      throw new Error(`modify_custom_face 失败: ${response?.wording || response?.retcode || 'unknown'}`);
    }
    const updated = applyStickerNote(scope.stickerEntries, entry.id, {});
    // 直接改 desc（保留本地认知）
    const idx = (updated.entries || []).findIndex((e) => e.id === entry.id);
    if (idx >= 0) {
      updated.entries[idx] = { ...updated.entries[idx], desc: cleanRemark, updatedAt: new Date().toISOString() };
    }
    scope.stickerEntries = updated.entries;
    scope.saveStickerStoreSafe();
    return scope.stickerEntries.find((e) => e.id === entry.id) || null;
  };
scope.ensureGeneratedIndexLoaded = function ensureGeneratedIndexLoaded(...args) {
    if (!scope.ensureGeneratedIndexLoadedImpl) scope.ensureGeneratedIndexLoadedImpl = createEnsureGeneratedIndexLoaded({ fs: fs, GENERATED_INDEX_FILE: scope.GENERATED_INDEX_FILE, generatedImageStore: scope.generatedImageStore, getGeneratedIndexLoaded: () => scope.generatedIndexLoaded, setGeneratedIndexLoaded: (v) => { scope.generatedIndexLoaded = v; }});
    return scope.ensureGeneratedIndexLoadedImpl(...args);
  };
scope.generateImageViaAgnes = async function generateImageViaAgnesaAgnes(...args) {
    if (!scope.generateImageViaAgnesImpl) scope.generateImageViaAgnesImpl = createGenerateImageViaAgnes({ loadAgnesAccounts: loadAgnesAccounts, log: log, crypto: crypto, path: path, fs: fs, STATE_DIR: scope.STATE_DIR, pruneGeneratedImages: scope.pruneGeneratedImages, saveGeneratedIndex: scope.saveGeneratedIndex, cfg: scope.cfg, GENERATED_IMAGE_MAX_BYTES: scope.GENERATED_IMAGE_MAX_BYTES, generatedImageStore: scope.generatedImageStore });
    return scope.generateImageViaAgnesImpl(...args);
  };
scope.generateGifV2 = async function generateGifV2eGifV2(...args) {
    if (!scope.generateGifV2Impl) scope.generateGifV2Impl = createGenerateGifV2({ log: log, fs: fs, crypto: crypto, path: path, STATE_DIR: scope.STATE_DIR, ensureGeneratedIndexLoaded: scope.ensureGeneratedIndexLoaded, generateImageViaAgnes: scope.generateImageViaAgnes, pruneGeneratedImages: scope.pruneGeneratedImages, saveGeneratedIndex: scope.saveGeneratedIndex, fallbackBurstTimes: scope.fallbackBurstTimes, imageGenTimes: scope.imageGenTimes, GIF_FRAME_PROMPTS: scope.GIF_FRAME_PROMPTS, generatedImageStore: scope.generatedImageStore, GENERATED_IMAGE_MAX_BYTES: scope.GENERATED_IMAGE_MAX_BYTES });
    return scope.generateGifV2Impl(...args);
  };
scope.getSocialMediaDomain = function getSocialMediaDomain() {
    if (!scope.__socialMediaDomain) scope.__socialMediaDomain = createSocialMediaDomain({
      GENERATED_IMAGE_MAX_BYTES: scope.GENERATED_IMAGE_MAX_BYTES, STATE_DIR: scope.STATE_DIR, VIDEO_GEN: scope.VIDEO_GEN, affinityStore: scope.affinityStore, buildModulatedLine: buildModulatedLine, cfg: scope.cfg, circleOf: circleOf, detectIntent: detectIntent, detectTone: detectTone, ensureGeneratedIndexLoaded: scope.ensureGeneratedIndexLoaded, fs: fs, generateSlideshowGifV2: scope.generateSlideshowGifV2, generatedImageStore: scope.generatedImageStore, getSocialV2State: scope.getSocialV2State, isOwnerPrivateKey: scope.isOwnerPrivateKey, isSystemNotice: isSystemNotice, lastMarkUsedAt: scope.lastMarkUsedAt, loadAgnesAccounts: loadAgnesAccounts, log: log, markLaterUsed: markLaterUsed, modelMediaLimits: scope.modelMediaLimits, noteDayMessage: noteDayMessage, path: path, peerEmotionState: scope.peerEmotionState, peopleEmotion: scope.peopleEmotion, pruneGeneratedImages: scope.pruneGeneratedImages, readEmotion: readEmotion, resolveAffinityConfig: resolveAffinityConfig, resolveAim: resolveAim, sanitizeForwardId: sanitizeForwardId, sanitizeMediaSummary: sanitizeMediaSummary, saveGeneratedIndex: scope.saveGeneratedIndex, saveSocialV2State: scope.saveSocialV2State, seenForwardIds: seenForwardIds, selfDisplayName: scope.selfDisplayName, selfNickname: scope.selfNickname, sleep: scope.sleep, transcodeVideoToGif: transcodeVideoToGif, truncateText: truncateText, truncateTextTail: truncateTextTail, videoGenPending: scope.videoGenPending, videoGenTimes: scope.videoGenTimes,
    });
    return scope.__socialMediaDomain;
  };
scope.generateVideoGifV2 = function generateVideoGifV2({ key, prompt, asyncMode = false }) {
    return scope.getSocialMediaDomain().generateVideoGifV2({ key, prompt, asyncMode });
  };
scope.takeVideoJobNotices = function takeVideoJobNotices(...args) {
    if (!scope.takeVideoJobNoticesImpl) scope.takeVideoJobNoticesImpl = createTakeVideoJobNotices({ saveVideoJobs: scope.saveVideoJobs, videoJobs: scope.videoJobs, VIDEO_NOTICE_REPEAT_MS: scope.VIDEO_NOTICE_REPEAT_MS, VIDEO_NOTICE_EXPIRE_MS: scope.VIDEO_NOTICE_EXPIRE_MS });
    return scope.takeVideoJobNoticesImpl(...args);
  };
scope.ackVideoJobNotices = function ackVideoJobNotices(...args) {
    if (!scope.ackVideoJobNoticesImpl) scope.ackVideoJobNoticesImpl = createAckVideoJobNotices({ saveVideoJobs: scope.saveVideoJobs, videoJobs: scope.videoJobs });
    return scope.ackVideoJobNoticesImpl(...args);
  };
scope.pruneMemeJobs = function pruneMemeJobs(...args) {
    if (!scope.pruneMemeJobsImpl) scope.pruneMemeJobsImpl = createPruneMemeJobs({ memeJobs: scope.memeJobs, MEME_JOB_TTL_MS: scope.MEME_JOB_TTL_MS, MEME_JOB_KEEP: scope.MEME_JOB_KEEP });
    return scope.pruneMemeJobsImpl(...args);
  };
scope.saveMemeJobs = function saveMemeJobs(...args) {
    if (!scope.saveMemeJobsImpl) scope.saveMemeJobsImpl = createSaveMemeJobs({ log: log, memeJobs: scope.memeJobs, MEME_JOB_FILE: scope.MEME_JOB_FILE , atomicWriteText: scope.atomicWriteText});
    return scope.saveMemeJobsImpl(...args);
  };
scope.takeMemeJobNotices = function takeMemeJobNotices(...args) {
    if (!scope.takeMemeJobNoticesImpl) scope.takeMemeJobNoticesImpl = createTakeMemeJobNotices({ saveMemeJobs: scope.saveMemeJobs, memeJobs: scope.memeJobs, MEME_NOTICE_REPEAT_MS: scope.MEME_NOTICE_REPEAT_MS, MEME_NOTICE_EXPIRE_MS: scope.MEME_NOTICE_EXPIRE_MS });
    return scope.takeMemeJobNoticesImpl(...args);
  };
scope.saveGeneratedIndex = function saveGeneratedIndex(...args) {
    if (!scope.saveGeneratedIndexImpl) scope.saveGeneratedIndexImpl = createSaveGeneratedIndex({ fs: fs, log: log, generatedImageStore: scope.generatedImageStore, GENERATED_INDEX_FILE: scope.GENERATED_INDEX_FILE });
    return scope.saveGeneratedIndexImpl(...args);
  };
scope.pruneGeneratedImages = function pruneGeneratedImages(...args) {
    if (!scope.pruneGeneratedImagesImpl) scope.pruneGeneratedImagesImpl = createPruneGeneratedImages({ fs: fs, saveGeneratedIndex: scope.saveGeneratedIndex, generatedImageStore: scope.generatedImageStore, GENERATED_IMAGE_KEEP: scope.GENERATED_IMAGE_KEEP });
    return scope.pruneGeneratedImagesImpl(...args);
  };
scope.generateSlideshowGifV2 = async function generateSlideshowGifV2wGifV2(...args) {
    if (!scope.generateSlideshowGifV2Impl) scope.generateSlideshowGifV2Impl = createGenerateSlideshowGifV2({ fs: fs, log: log, imagesToVideo: imagesToVideo, crypto: crypto, path: path, transcodeVideoToGif: transcodeVideoToGif, STATE_DIR: scope.STATE_DIR, generateImageViaAgnes: scope.generateImageViaAgnes, pruneGeneratedImages: scope.pruneGeneratedImages, saveGeneratedIndex: scope.saveGeneratedIndex, VIDEO_GEN: scope.VIDEO_GEN, modelMediaLimits: scope.modelMediaLimits, GENERATED_IMAGE_MAX_BYTES: scope.GENERATED_IMAGE_MAX_BYTES, generatedImageStore: scope.generatedImageStore , getCfg: () => scope.cfg });
    return scope.generateSlideshowGifV2Impl(...args);
  };
scope.recordVoiceSentV2 = function recordVoiceSentV2(...args) {
    if (!scope.recordVoiceSentV2Impl) scope.recordVoiceSentV2Impl = createRecordVoiceSentV2({ truncateText: truncateText, getSocialV2State: scope.getSocialV2State, saveSocialV2State: scope.saveSocialV2State });
    return scope.recordVoiceSentV2Impl(...args);
  };
scope.DEFAULT_FILE_EXTS = undefined;
scope.GENERATED_IMAGE_KEEP = undefined;
scope.GENERATED_IMAGE_MAX_BYTES = undefined;
scope.GENERATED_INDEX_FILE = undefined;
scope.GIF_FRAME_PROMPTS = undefined;
scope.MEME_JOB_FILE = undefined;
scope.MEME_JOB_KEEP = undefined;
scope.MEME_JOB_TTL_MS = undefined;
scope.MEME_NOTICE_EXPIRE_MS = undefined;
scope.MEME_NOTICE_REPEAT_MS = undefined;
scope.VIDEO_GEN = undefined;
scope.VIDEO_NOTICE_EXPIRE_MS = undefined;
scope.VIDEO_NOTICE_REPEAT_MS = undefined;
scope.__socialMediaDomain = undefined;
scope.ackVideoJobNoticesImpl = undefined;
scope.applyStickerNoteV2Impl = undefined;
scope.createMemeV2 = undefined;
scope.ensureGeneratedIndexLoadedImpl = undefined;
scope.fallbackBurstTimes = undefined;
scope.fileBudgetCheckImpl = undefined;
scope.fileCfgImpl = undefined;
scope.generateGifV2Impl = undefined;
scope.generateImageViaAgnesImpl = undefined;
scope.generateSlideshowGifV2Impl = undefined;
scope.generateVideoGifViaModal = undefined;
scope.generateVideoGifViaZhipu = undefined;
scope.generatedImageStore = undefined;
scope.generatedIndexLoaded = undefined;
scope.imageGenTimes = undefined;
scope.inspectSendFileImpl = undefined;
scope.memeJobs = undefined;
scope.pruneGeneratedImagesImpl = undefined;
scope.pruneMemeJobsImpl = undefined;
scope.pruneVideoJobs = undefined;
scope.recordVoiceSentV2Impl = undefined;
scope.resolveFilePathForOperatorImpl = undefined;
scope.resolveFilePathForV2Impl = undefined;
scope.resolveVoicePathForOperatorImpl = undefined;
scope.resolveVoicePathForV2Impl = undefined;
scope.saveGeneratedIndexImpl = undefined;
scope.saveMemeJobsImpl = undefined;
scope.saveVideoJobs = undefined;
scope.sendFileV2Impl = undefined;
scope.sendStickerV2Impl = undefined;
scope.sendVoiceForV2Impl = undefined;
scope.sendVoiceV2Impl = undefined;
scope.takeMemeJobNoticesImpl = undefined;
scope.takeVideoJobNoticesImpl = undefined;
scope.verifyFileUploadedV2Impl = undefined;
scope.verifyVoiceMessageSentImpl = undefined;
scope.videoGenPending = undefined;
scope.videoGenTimes = undefined;
scope.videoJobs = undefined;
scope.voiceBudgetCheckImpl = undefined;
scope.ackMemeJobNotices = function ackMemeJobNotices(...args) {
    if (!scope.ackMemeJobNoticesImpl) scope.ackMemeJobNoticesImpl = createAckMemeJobNotices({ saveMemeJobs: scope.saveMemeJobs, memeJobs: scope.memeJobs });
    return scope.ackMemeJobNoticesImpl(...args);
  };
scope.runMemeJobV2 = async function runMemeJobV2eJobV2(...args) {
    if (!scope.runMemeJobV2Impl) scope.runMemeJobV2Impl = createRunMemeJobV2({ log: log, sendMemeV2: scope.sendMemeV2, getSocialV2State: scope.getSocialV2State, recordSentMessagesV2: scope.recordSentMessagesV2, pruneMemeJobs: scope.pruneMemeJobs, saveMemeJobs: scope.saveMemeJobs, scheduleWakeV2: scope.scheduleWakeV2 , createMemeV2: scope.createMemeV2, appendActivity: scope.appendActivity});
    return scope.runMemeJobV2Impl(...args);
  };
scope.deliverGeneratedImageV2 = async function deliverGeneratedImageV2mageV2(...args) {
    if (!scope.deliverGeneratedImageV2Impl) scope.deliverGeneratedImageV2Impl = createDeliverGeneratedImageV2({ shouldBlockSilentReply: scope.shouldBlockSilentReply, groupBudgetSendError: scope.groupBudgetSendError, getSocialV2State: scope.getSocialV2State, sendGeneratedImageV2: scope.sendGeneratedImageV2, saveSocialV2State: scope.saveSocialV2State, scheduleReplyCheckV2: scope.scheduleReplyCheckV2, cfg: scope.cfg });
    return scope.deliverGeneratedImageV2Impl(...args);
  };
scope.beginVideoGifJob = function beginVideoGifJob(...args) {
    if (!scope.beginVideoGifJobImpl) scope.beginVideoGifJobImpl = createBeginVideoGifJob({ crypto: crypto, saveVideoJobs: scope.saveVideoJobs, runVideoGifJob: scope.runVideoGifJob, VIDEO_GEN: scope.VIDEO_GEN, videoJobs: scope.videoJobs, videoGenTimes: scope.videoGenTimes, videoGenPending: scope.videoGenPending });
    return scope.beginVideoGifJobImpl(...args);
  };
scope.resolveRefImageFromMessage = async function resolveRefImageFromMessageessage(...args) {
    if (!scope.resolveRefImageFromMessageImpl) scope.resolveRefImageFromMessageImpl = createResolveRefImageFromMessage({ getSocialV2State: scope.getSocialV2State, fetchOneBotImage: scope.fetchOneBotImage });
    return scope.resolveRefImageFromMessageImpl(...args);
  };
scope.sendGeneratedImageV2 = async function sendGeneratedImageV2mageV2(...args) {
    if (!scope.sendGeneratedImageV2Impl) scope.sendGeneratedImageV2Impl = createSendGeneratedImageV2({ fs: fs, randInt: randInt, ensureGeneratedIndexLoaded: scope.ensureGeneratedIndexLoaded, assertGroupSpeakable: scope.assertGroupSpeakable, captureSendGuard: scope.captureSendGuard, generatedImageStore: scope.generatedImageStore, GENERATED_IMAGE_MAX_BYTES: scope.GENERATED_IMAGE_MAX_BYTES, cfg: scope.cfg, sleep: scope.sleep, getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } });
    return scope.sendGeneratedImageV2Impl(...args);
  };
scope.saveSlangStore = function saveSlangStore(...args) {
    if (!scope.saveSlangStoreImpl) scope.saveSlangStoreImpl = createSaveSlangStore({ log: log, saveSlang: saveSlang, SLANG_MAX_ENTRIES: SLANG_MAX_ENTRIES, refreshArchiveShards: refreshArchiveShards, slangStoreWritable: scope.slangStoreWritable, cfg: scope.cfg, SLANG_FILE: scope.SLANG_FILE, SLANG_ARCHIVE_FILE: scope.SLANG_ARCHIVE_FILE, SLANG_ARCHIVE_DIR: scope.SLANG_ARCHIVE_DIR, getSlangEntries: () => scope.slangEntries, setSlangEntries: (v) => { scope.slangEntries = v; } });
    return scope.saveSlangStoreImpl(...args);
  };
scope.groupBudgetSendError = function groupBudgetSendError(...args) {
    if (!scope.groupBudgetSendErrorImpl) scope.groupBudgetSendErrorImpl = createGroupBudgetSendError({ begLicenseActive: begLicenseActive, log: log, groupBudgetOf: scope.groupBudgetOf, saveSocialV2State: scope.saveSocialV2State, socialV2: scope.socialV2 });
    return scope.groupBudgetSendErrorImpl(...args);
  };
scope.isOwnerPrivateKey = function isOwnerPrivateKey(key) {
    const k = String(key || '');
    if (!k.startsWith('private:')) return false;
    const owner = String(scope.cfg.ownerQQ ?? '').trim();
    if (!owner) return false;
    return k === `private:${owner}`;
  };
scope.ownPrivateKeySet = function ownPrivateKeySet(...args) {
    if (!scope.ownPrivateKeySetImpl) scope.ownPrivateKeySetImpl = createOwnPrivateKeySet({ cfg: scope.cfg });
    return scope.ownPrivateKeySetImpl(...args);
  };
scope.isOwnPrivateKey = function isOwnPrivateKey(key) {
    const k = String(key || '');
    if (!k.startsWith('private:')) return false;
    const id = Number(k.split(':')[1]);
    return Number.isFinite(id) && scope.ownPrivateKeySet().has(id);
  };
scope.reconcileSessionPolicies = function reconcileSessionPolicies(...args) {
    if (!scope.reconcileSessionPoliciesImpl) scope.reconcileSessionPoliciesImpl = createReconcileSessionPolicies({ isCurrentSession: scope.isCurrentSession, retireSession: scope.retireSession, dshPresetIds: () => scope.dshPresetIds , state: scope.state});
    return scope.reconcileSessionPoliciesImpl(...args);
  };
scope.closingTools = function closingTools(...args) {
    if (!scope.closingToolsImpl) scope.closingToolsImpl = createClosingTools({ v2ToolEnabled: scope.v2ToolEnabled });
    return scope.closingToolsImpl(...args);
  };
scope.sendToQQ = function sendToQQ(...args) {
    if (!scope.sendToQQImpl) scope.sendToQQImpl = createSendToQQ({ stripQuotedEcho: stripQuotedEcho, shapeOutbound: shapeOutbound, lastSendFailed: lastSendFailed, log: log, guardEgress: guardEgress, describeHits: describeHits, protectFaceTags: protectFaceTags, splitForQQ: splitForQQ, restoreFaceTags: restoreFaceTags, recentSendLedger: recentSendLedger, isDuplicateSend: isDuplicateSend, openRecallWindow: openRecallWindow, captureSendGuard: scope.captureSendGuard, consumeAppraisalTag: scope.consumeAppraisalTag, redactKnownTokensOnly: scope.redactKnownTokensOnly, restoreInboundText: scope.restoreInboundText, cleanOutbound: scope.cleanOutbound, saveSendLedgerSoon: scope.saveSendLedgerSoon, buildSdkOutSegments: scope.buildSdkOutSegments, cfg: scope.cfg, bot: scope.bot , getSendChain: () => scope.sendChain, setSendChain: (v) => { scope.sendChain = v; } , appendActivity: scope.appendActivity, STATE_DIR: scope.STATE_DIR, withTimeout: scope.withTimeout, SEND_TIMEOUT_MS: scope.SEND_TIMEOUT_MS, aiSent: scope.aiSent, sleep: scope.sleep});
    return scope.sendToQQImpl(...args);
  };
scope.assertGroupSpeakable = async function assertGroupSpeakableakable(...args) {
    if (!scope.assertGroupSpeakableImpl) scope.assertGroupSpeakableImpl = createAssertGroupSpeakable({ muteStatusText: muteStatusText, refreshGroupMuteV2: scope.refreshGroupMuteV2 });
    return scope.assertGroupSpeakableImpl(...args);
  };
scope.onebotSend = async function onebotSendotSend(...args) {
    if (!scope.onebotSendImpl) scope.onebotSendImpl = createOnebotSend({ log: log, guardEgress: guardEgress, describeHits: describeHits, splitFaceText: splitFaceText, getFaceTable: getFaceTable, stripUnknownFaceTags: stripUnknownFaceTags, buildFaceSegmentData: buildFaceSegmentData, escapeCqText: escapeCqText, muteStatusText: muteStatusText, openRecallWindow: openRecallWindow, assertGroupSpeakable: scope.assertGroupSpeakable, ensureFaceTableReadySync: scope.ensureFaceTableReadySync, refreshGroupMuteV2: scope.refreshGroupMuteV2, cfg: scope.cfg, FACE_MAX_PER_MSG: scope.FACE_MAX_PER_MSG, FACE_SUPER_MODE: scope.FACE_SUPER_MODE, KNOWN_AGENT_TOKENS: scope.KNOWN_AGENT_TOKENS, STATE_DIR: scope.STATE_DIR });
    return scope.onebotSendImpl(...args);
  };
scope.acceptImageBuffer = function acceptImageBuffer(...args) {
    if (!scope.acceptImageBufferImpl) scope.acceptImageBufferImpl = createAcceptImageBuffer({ looksLikeImageBuffer: looksLikeImageBuffer, log: log, getImageDimensions: getImageDimensions, mimeFromBuffer: mimeFromBuffer, MAX_MEDIA_PIXELS: scope.MAX_MEDIA_PIXELS });
    return scope.acceptImageBufferImpl(...args);
  };
scope.fetchOneBotImage = async function fetchOneBotImagetImage(...args) {
    if (!scope.fetchOneBotImageImpl) scope.fetchOneBotImageImpl = createFetchOneBotImage({ emojiIdFromFileName: emojiIdFromFileName, emojiCdnCandidates: emojiCdnCandidates, safeFetchBuffer: scope.safeFetchBuffer || safeFetchBuffer, safeFetchRawBuffer: scope.safeFetchRawBuffer || safeFetchRawBuffer, mimeFromUrl: mimeFromUrl, isProbablySafeImageFileRef: isProbablySafeImageFileRef, base64FromMaybe: base64FromMaybe, log: log, fs: fs, acceptImageBuffer: scope.acceptImageBuffer, isSafeLocalMediaPath: scope.isSafeLocalMediaPath, isSafeSelfMediaPath: scope.isSafeSelfMediaPath, MAX_MEDIA_BYTES: scope.MAX_MEDIA_BYTES, bot: scope.bot });
    return scope.fetchOneBotImageImpl(...args);
  };
scope.sendMessagesV2 = function sendMessagesV2(key, messages, delays, replyToMessageId, atUserId = null, leadDelayMs = 0) {
    if (!scope.sendMessagesV2Impl) {
      scope.sendMessagesV2Impl = createSendMessagesV2({
        cfg: scope.cfg, captureSendGuard: scope.captureSendGuard, sanitizeOutgoingText: sanitizeOutgoingText, consumeAppraisalTag: scope.consumeAppraisalTag, recentSendLedger: recentSendLedger,
        isDuplicateSend: isDuplicateSend, appendActivity: scope.appendActivity, saveSendLedgerSoon: scope.saveSendLedgerSoon, onebotSend: scope.onebotSend, sleep: scope.sleep, log: log,
        finalizeSend: scope.finalizeSend, checkOutreach: scope.checkOutreach, applyRepeatGuardV2: scope.applyRepeatGuardV2,
        getSendChain: () => scope.sendChain,
        setSendChain: (v) => { scope.sendChain = v; },
      });
    }
    return scope.sendMessagesV2Impl(key, messages, delays, replyToMessageId, atUserId, leadDelayMs);
  };
scope.shouldAuditKey = function shouldAuditKey(key) {
    if (scope.currentMode === 'closed-agent') {
      return !(key === `private:${String(scope.cfg.ownerQQ ?? '')}`);
    }
    return true;
  };
scope.captureSendGuard = function captureSendGuard(...args) {
    if (!scope.captureSendGuardImpl) scope.captureSendGuardImpl = createCaptureSendGuard({ sessionPolicy: scope.sessionPolicy, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode , state: scope.state});
    return scope.captureSendGuardImpl(...args);
  };
scope.shouldBlockSilentReply = function shouldBlockSilentReply(key) {
    const roleState = scope.readRoleState();
    return roleState.mode === 'silent' && key !== `private:${String(scope.cfg.ownerQQ ?? '')}`;
  };
scope.schedulePromotionExpiry = function schedulePromotionExpiry(...args) {
    if (!scope.schedulePromotionExpiryImpl) scope.schedulePromotionExpiryImpl = createSchedulePromotionExpiry({ sessionModelCache: sessionModelCache, modelAppliedSessions: modelAppliedSessions, log: log, effectivePromotion: scope.effectivePromotion, refreshAutoPromotion: scope.refreshAutoPromotion, modelSelectionEpoch: scope.modelSelectionEpoch, bumpModelSelectionEpoch: () => { scope.modelSelectionEpoch += 1; }, getPromotionTimer: () => scope.promotionTimer, setPromotionTimer: (v) => { scope.promotionTimer = v; } });
    return scope.schedulePromotionExpiryImpl(...args);
  };
scope.refreshAutoPromotion = function refreshAutoPromotion(...args) {
    if (!scope.refreshAutoPromotionImpl) scope.refreshAutoPromotionImpl = createRefreshAutoPromotion({ log: log, logThrottled: logThrottled, promotionPlanKey: promotionPlanKey, modelChainCursor: modelChainCursor, sessionModelCache: sessionModelCache, modelAppliedSessions: modelAppliedSessions, promotionPolicyCfg: scope.promotionPolicyCfg, maintainPoolLedger: scope.maintainPoolLedger, readPoolLedger: scope.readPoolLedger, computePromotionCandidates: scope.computePromotionCandidates, promotionTierOf: scope.promotionTierOf, isTierBlocked: scope.isTierBlocked, persistAutoPromotion: scope.persistAutoPromotion, schedulePromotionExpiry: scope.schedulePromotionExpiry, saveModelChainState: scope.saveModelChainState , getModelSelectionEpoch: () => scope.modelSelectionEpoch, getAutoPromotionPlan: () => scope.autoPromotionPlan, setAutoPromotionPlan: (v) => { scope.autoPromotionPlan = v; } , setModelSelectionEpoch: (v) => { scope.modelSelectionEpoch = v; } });
    return scope.refreshAutoPromotionImpl(...args);
  };
scope.scheduleAutoPromotion = function scheduleAutoPromotion(...args) {
    if (!scope.scheduleAutoPromotionImpl) scope.scheduleAutoPromotionImpl = createScheduleAutoPromotion({ promotionPolicyCfg: scope.promotionPolicyCfg, refreshAutoPromotion: scope.refreshAutoPromotion, promotionBootTimer: scope.promotionBootTimer, getPromotionBootTimer: () => scope.promotionBootTimer, setPromotionBootTimer: (v) => { scope.promotionBootTimer = v; }, getPromotionRefreshTimer: () => scope.promotionRefreshTimer, setPromotionRefreshTimer: (v) => { scope.promotionRefreshTimer = v; }});
    return scope.scheduleAutoPromotionImpl(...args);
  };
scope.runVideoGifJob = async function runVideoGifJobGifJob(...args) {
    if (!scope.runVideoGifJobImpl) scope.runVideoGifJobImpl = createRunVideoGifJob({ log: log, appendActivity: scope.appendActivity, generateVideoGifV2: scope.generateVideoGifV2, deliverGeneratedImageV2: scope.deliverGeneratedImageV2, generateVideoGifViaZhipu: scope.generateVideoGifViaZhipu, generateVideoGifViaModal: scope.generateVideoGifViaModal, generateGifV2: scope.generateGifV2, scheduleWakeV2: scope.scheduleWakeV2, pruneVideoJobs: scope.pruneVideoJobs, saveVideoJobs: scope.saveVideoJobs });
    return scope.runVideoGifJobImpl(...args);
  };
scope.IMAGE_DESCRIBE = undefined;
scope.PIXEL_GRID = undefined;
scope.ackMemeJobNoticesImpl = undefined;
scope.beginVideoGifJobImpl = undefined;
scope.deliverGeneratedImageV2Impl = undefined;
scope.pixelGridMod = undefined;
scope.runMemeJobV2Impl = undefined;
scope.runVideoGifJobImpl = undefined;
;
;

  return false;
}
