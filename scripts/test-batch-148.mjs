// 第 148 批直测：104 个 8~13 行函数（小函数档）批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createAckMemeJobNotices', 'bridge-ack-meme-job-notices.js', 'ackMemeJobNotices'],
  ['createAckVideoJobNotices', 'bridge-ack-video-job-notices.js', 'ackVideoJobNotices'],
  ['createAgentTokenInGrace', 'bridge-agent-token-in-grace.js', 'agentTokenInGrace'],
  ['createAliasCategoriesFor', 'bridge-alias-categories-for.js', 'aliasCategoriesFor'],
  ['createAllowSlangSubmit', 'bridge-allow-slang-submit.js', 'allowSlangSubmit'],
  ['createAppendFeedbackEntry', 'bridge-append-feedback-entry.js', 'appendFeedbackEntry'],
  ['createAppendSummary', 'bridge-append-summary.js', 'appendSummary'],
  ['createApplyStickerNoteV2', 'bridge-apply-sticker-note-v2.js', 'applyStickerNoteV2'],
  ['createArmPendingWakeLease', 'bridge-arm-pending-wake-lease.js', 'armPendingWakeLease'],
  ['createAssertGroupSpeakable', 'bridge-assert-group-speakable.js', 'assertGroupSpeakable'],
  ['createAssertOutboundAuditOk', 'bridge-assert-outbound-audit-ok.js', 'assertOutboundAuditOk'],
  ['createAttributeFailureTier', 'bridge-attribute-failure-tier.js', 'attributeFailureTier'],
  ['createBegCooldownRemainOf', 'bridge-beg-cooldown-remain-of.js', 'begCooldownRemainOf'],
  ['createBuildBatchPrompt', 'bridge-build-batch-prompt.js', 'buildBatchPrompt'],
  ['createBuildDesktopHandLine', 'bridge-build-desktop-hand-line.js', 'buildDesktopHandLine'],
  ['createBuildMindLine', 'bridge-build-mind-line.js', 'buildMindLine'],
  ['createBuildProactivePrompt', 'bridge-build-proactive-prompt.js', 'buildProactivePrompt'],
  ['createBuildSlangMeaningMap', 'bridge-build-slang-meaning-map.js', 'buildSlangMeaningMap'],
  ['createBuildWakeReminderPromptV2', 'bridge-build-wake-reminder-prompt-v2.js', 'buildWakeReminderPromptV2'],
  ['createBumpModalUsage', 'bridge-bump-modal-usage.js', 'bumpModalUsage'],
  ['createCaptureSendGuard', 'bridge-capture-send-guard.js', 'captureSendGuard'],
  ['createClearAllSocialV2Timers', 'bridge-clear-all-social-v2-timers.js', 'clearAllSocialV2Timers'],
  ['createClosingTools', 'bridge-closing-tools.js', 'closingTools'],
  ['createCompactionGuardCfg', 'bridge-compaction-guard-cfg.js', 'compactionGuardCfg'],
  ['createConfirmedSlangListV2', 'bridge-confirmed-slang-list-v2.js', 'confirmedSlangListV2'],
  ['createDynamicCatalogGroups', 'bridge-dynamic-catalog-groups.js', 'dynamicCatalogGroups'],
  ['createExpiredLimitedFreeTiers', 'bridge-expired-limited-free-tiers.js', 'expiredLimitedFreeTiers'],
  ['createFetchModelCatalog', 'bridge-fetch-model-catalog.js', 'fetchModelCatalog'],
  ['createForgetConversationCaches', 'bridge-forget-conversation-caches.js', 'forgetConversationCaches'],
  ['createFormatInitialPromptV2', 'bridge-format-initial-prompt-v2.js', 'formatInitialPromptV2'],
  ['createHandleToolAuthCommand', 'bridge-handle-tool-auth-command.js', 'handleToolAuthCommand'],
  ['createHideArchivedProjection', 'bridge-hide-archived-projection.js', 'hideArchivedProjection'],
  ['createIsDirectAddress', 'bridge-is-direct-address.js', 'isDirectAddress'],
  ['createIsModelPaused', 'bridge-is-model-paused.js', 'isModelPaused'],
  ['createIsMustReplyText', 'bridge-is-must-reply-text.js', 'isMustReplyText'],
  ['createIsQuoteTargetSelf', 'bridge-is-quote-target-self.js', 'isQuoteTargetSelf'],
  ['createIsSafeLocalMediaPath', 'bridge-is-safe-local-media-path.js', 'isSafeLocalMediaPath'],
  ['createIsTierQuotaExhausted', 'bridge-is-tier-quota-exhausted.js', 'isTierQuotaExhausted'],
  ['createIssueToolToken', 'bridge-issue-tool-token.js', 'issueToolToken'],
  ['createLastRoutedModel', 'bridge-last-routed-model.js', 'lastRoutedModel'],
  ['createLingxiBasicHeaders', 'bridge-lingxi-basic-headers.js', 'lingxiBasicHeaders'],
  ['createModalQuotaState', 'bridge-modal-quota-state.js', 'modalQuotaState'],
  ['createNoteReactiveFailure', 'bridge-note-reactive-failure.js', 'noteReactiveFailure'],
  ['createNoteSlangResearchFailure', 'bridge-note-slang-research-failure.js', 'noteSlangResearchFailure'],
  ['createOldestPendingWakeAtV2', 'bridge-oldest-pending-wake-at-v2.js', 'oldestPendingWakeAtV2'],
  ['createOtherFailureKeysOf', 'bridge-other-failure-keys-of.js', 'otherFailureKeysOf'],
  ['createOwnPrivateKeySet', 'bridge-own-private-key-set.js', 'ownPrivateKeySet'],
  ['createPauseModelUntilTomorrow', 'bridge-pause-model-until-tomorrow.js', 'pauseModelUntilTomorrow'],
  ['createPersistTurnStarts', 'bridge-persist-turn-starts.js', 'persistTurnStarts'],
  ['createPersonHintFor', 'bridge-person-hint-for.js', 'personHintFor'],
  ['createPluginProxyHealthLoad', 'bridge-plugin-proxy-health-load.js', 'pluginProxyHealthLoad'],
  ['createPluginProxyHealthSave', 'bridge-plugin-proxy-health-save.js', 'pluginProxyHealthSave'],
  ['createPluginProxyMarkOk', 'bridge-plugin-proxy-mark-ok.js', 'pluginProxyMarkOk'],
  ['createPluginProxyWorkspace', 'bridge-plugin-proxy-workspace.js', 'pluginProxyWorkspace'],
  ['createPrivateBatchWindowMs', 'bridge-private-batch-window-ms.js', 'privateBatchWindowMs'],
  ['createProviderConcurrencyLimit', 'bridge-provider-concurrency-limit.js', 'providerConcurrencyLimit'],
  ['createProviderFromErrorType', 'bridge-provider-from-error-type.js', 'providerFromErrorType'],
  ['createProviderLoadSnapshot', 'bridge-provider-load-snapshot.js', 'providerLoadSnapshot'],
  ['createPruneGeneratedImages', 'bridge-prune-generated-images.js', 'pruneGeneratedImages'],
  ['createPruneGroupMemberNameCache', 'bridge-prune-group-member-name-cache.js', 'pruneGroupMemberNameCache'],
  ['createPruneReplyInfoCache', 'bridge-prune-reply-info-cache.js', 'pruneReplyInfoCache'],
  ['createQuotaAtLimit', 'bridge-quota-at-limit.js', 'quotaAtLimit'],
  ['createReadModalVideoConfig', 'bridge-read-modal-video-config.js', 'readModalVideoConfig'],
  ['createReadPoolLedger', 'bridge-read-pool-ledger.js', 'readPoolLedger'],
  ['createRecentBadCount', 'bridge-recent-bad-count.js', 'recentBadCount'],
  ['createRecordProbeHealth', 'bridge-record-probe-health.js', 'recordProbeHealth'],
  ['createRecordServeSuccessFor', 'bridge-record-serve-success-for.js', 'recordServeSuccessFor'],
  ['createRefreshAllDefaultWakeConfigsV2', 'bridge-refresh-all-default-wake-configs-v2.js', 'refreshAllDefaultWakeConfigsV2'],
  ['createReleaseDailyPause', 'bridge-release-daily-pause.js', 'releaseDailyPause'],
  ['createReplyTimingV2', 'bridge-reply-timing-v2.js', 'replyTimingV2'],
  ['createResolveMemeFile', 'bridge-resolve-meme-file.js', 'resolveMemeFile'],
  ['createResolveRefImageFromMessage', 'bridge-resolve-ref-image-from-message.js', 'resolveRefImageFromMessage'],
  ['createRouterV1Headers', 'bridge-router-v1-headers.js', 'routerV1Headers'],
  ['createRunPendingRetire', 'bridge-run-pending-retire.js', 'runPendingRetire'],
  ['createSanitizeMemeSlug', 'bridge-sanitize-meme-slug.js', 'sanitizeMemeSlug'],
  ['createSaveGeneratedIndex', 'bridge-save-generated-index.js', 'saveGeneratedIndex'],
  ['createSaveVideoJobs', 'bridge-save-video-jobs.js', 'saveVideoJobs'],
  ['createScheduleQuotaProbe', 'bridge-schedule-quota-probe.js', 'scheduleQuotaProbe'],
  ['createSessionKeyTokenLinesV2', 'bridge-session-key-token-lines-v2.js', 'sessionKeyTokenLinesV2'],
  ['createSessionRetentionCfg', 'bridge-session-retention-cfg.js', 'sessionRetentionCfg'],
  ['createSessionSweepCfg', 'bridge-session-sweep-cfg.js', 'sessionSweepCfg'],
  ['createShieldInboundPrompt', 'bridge-shield-inbound-prompt.js', 'shieldInboundPrompt'],
  ['createShouldDescribeImages', 'bridge-should-describe-images.js', 'shouldDescribeImages'],
  ['createShouldNoticeDelivery', 'bridge-should-notice-delivery.js', 'shouldNoticeDelivery'],
  ['createStartMemoryDecayLoop', 'bridge-start-memory-decay-loop.js', 'startMemoryDecayLoop'],
  ['createStartSnowlumaWatch', 'bridge-start-snowluma-watch.js', 'startSnowlumaWatch'],
  ['createStartStaleUnreadLoop', 'bridge-start-stale-unread-loop.js', 'startStaleUnreadLoop'],
  ['createSuggestQuietMsV2', 'bridge-suggest-quiet-ms-v2.js', 'suggestQuietMsV2'],
  ['createSyncTokenToFile', 'bridge-sync-token-to-file.js', 'syncTokenToFile'],
  ['createTasteCfg', 'bridge-taste-cfg.js', 'tasteCfg'],
  ['createTasteSnapshotForPrompt', 'bridge-taste-snapshot-for-prompt.js', 'tasteSnapshotForPrompt'],
  ['createTextHintFor', 'bridge-text-hint-for.js', 'textHintFor'],
  ['createTierConcurrencyLimit', 'bridge-tier-concurrency-limit.js', 'tierConcurrencyLimit'],
  ['createTightenChainRate', 'bridge-tighten-chain-rate.js', 'tightenChainRate'],
  ['createTightenTierConcurrency', 'bridge-tighten-tier-concurrency.js', 'tightenTierConcurrency'],
  ['createTimeSenseCfg', 'bridge-time-sense-cfg.js', 'timeSenseCfg'],
  ['createTodayFeed', 'bridge-today-feed.js', 'todayFeed'],
  ['createUsableChainTierCount', 'bridge-usable-chain-tier-count.js', 'usableChainTierCount'],
  ['createVisionProviderExcluded', 'bridge-vision-provider-excluded.js', 'visionProviderExcluded'],
  ['createVisionTierFitsContext', 'bridge-vision-tier-fits-context.js', 'visionTierFitsContext'],
  ['createVisionTierPaidAllowed', 'bridge-vision-tier-paid-allowed.js', 'visionTierPaidAllowed'],
  ['createVoiceLibrary', 'bridge-voice-library.js', 'voiceLibrary'],
  ['createWakeScoreConfig', 'bridge-wake-score-config.js', 'wakeScoreConfig'],
  ['createWriteSessionTitleCache', 'bridge-write-session-title-cache.js', 'writeSessionTitleCache'],
];

function moduleDeps(src) {
  return [...src.matchAll(/^\s*const\s+[\w$]+\s*=\s*deps\.([\w$]+);/gm)].map((m) => m[1]);
}

function proxyKeys(factory) {
  const i = bridgeSrc.indexOf(`${factory}({`);
  assert.ok(i >= 0, `${factory} 的代理对象没找到`);
  let depth = 0;
  let end = -1;
  for (let k = i + factory.length + 1; k < bridgeSrc.length; k += 1) {
    const ch = bridgeSrc[k];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) { end = k; break; }
    }
  }
  assert.ok(end > i, `${factory} 的代理对象括号不平衡`);
  const body = bridgeSrc.slice(i + factory.length + 2, end);
  const keys = new Set();
  let depth2 = 0;
  let buf = '';
  for (const ch of body) {
    if ('({['.includes(ch)) depth2 += 1;
    else if (')}]'.includes(ch)) depth2 -= 1;
    if (ch === ',' && depth2 === 0) {
      const t = buf.trim();
      if (t) keys.add(t.split(':')[0].trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  const t = buf.trim();
  if (t) keys.add(t.split(':')[0].trim());
  return keys;
}

let pass = 0;
for (const [factory, file, name] of BATCH) {
  const src = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
  const need = moduleDeps(src);
  const have = proxyKeys(factory);
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `${file}：代理缺键 ${missing.join(', ')}`);
  assert.ok(!/deps\.-;/.test(src), `${file}：残留非法依赖名 -`);
  assert.ok(src.includes(`export function ${factory}`), `${file}：没导出 ${factory}`);
  // 拆分后（第 168~173 刀）：父阶段留 1 处懒装配薄包装（...args），实现在同名专用模块里；纯装配型允许只有 1 处实现。
  const shape = countFnDecls(name);
  assert.ok(shape.thin <= 1, `${name} 薄包装最多 1 处，实际 ${shape.thin}`);
  assert.equal(shape.total - shape.thin, 1, `${name} 应有 1 处实现（共 ${shape.total} 处，薄包装 ${shape.thin}；${shape.where.join(',')}）`);
  pass += 1;
  console.log(`  ✓ ${file}（${need.length} 键）`);
}

// 注入依赖（const X = deps.X）不许被裸自增/赋值，必须走 bump 或 set 回调
const bare = [];
for (const [, file] of BATCH) {
  const s = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
  const injected = new Set(moduleDeps(s));
  for (const line of s.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:\+=|-=|\+\+|--)(?!=)/);
    if (m && injected.has(m[1])) bare.push(`${file}:${m[1]}`);
    const a = line.match(/^\s*([A-Za-z_$][\w$]*)\s*=(?!=)/);
    if (a && injected.has(a[1])) bare.push(`${file}:${a[1]}(=)`);
  }
}
assert.deepEqual(bare, [], `这些模块对注入依赖做了裸写：${bare.join(', ')}`);
pass += 1;

// 只写不读的 main let 必须走 set 回调
for (const f of ['bridge-schedule-meme-index-rebuild.js']) {
  const s = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  assert.ok(s.includes('setMemeIndexCache') && s.includes('setMemeIndexMtime'), `${f}：setter 丢了`);
  pass += 1;
}

console.log(`\n${pass} 条断言全绿（${BATCH.length} 个工厂）`);
