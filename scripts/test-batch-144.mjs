// 第 144 批直测：59 个 28~35 行函数批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createBackupTick', 'bridge-backup-tick.js', 'backupTick'],
  ['createSearchMemes', 'bridge-search-memes.js', 'searchMemes'],
  ['createBuildRoastNudgeLine', 'bridge-build-roast-nudge-line.js', 'buildRoastNudgeLine'],
  ['createBuildTasteNudgeLine', 'bridge-build-taste-nudge-line.js', 'buildTasteNudgeLine'],
  ['createQueryGroupMuteV2', 'bridge-query-group-mute-v2.js', 'queryGroupMuteV2'],
  ['createIsTierQuarantined', 'bridge-is-tier-quarantined.js', 'isTierQuarantined'],
  ['createOfficeAceLiveCredits', 'bridge-office-ace-live-credits.js', 'officeAceLiveCredits'],
  ['createEnqueuePendingWakeReasonV2', 'bridge-enqueue-pending-wake-reason-v2.js', 'enqueuePendingWakeReasonV2'],
  ['createRestoreMemeJobsOnBoot', 'bridge-restore-meme-jobs-on-boot.js', 'restoreMemeJobsOnBoot'],
  ['createFindOrphanMachineSessions', 'bridge-find-orphan-machine-sessions.js', 'findOrphanMachineSessions'],
  ['createSweepSupersededBridgeSessions', 'bridge-sweep-superseded-bridge-sessions.js', 'sweepSupersededBridgeSessions'],
  ['createSnowlumaHealthSnapshot', 'bridge-snowluma-health-snapshot.js', 'snowlumaHealthSnapshot'],
  ['createRaccoonOfficialModels', 'bridge-raccoon-official-models.js', 'raccoonOfficialModels'],
  ['createAutoSleepFromEmotionV2', 'bridge-auto-sleep-from-emotion-v2.js', 'autoSleepFromEmotionV2'],
  ['createRollbackReadStateIfNoReplyV2', 'bridge-rollback-read-state-if-no-reply-v2.js', 'rollbackReadStateIfNoReplyV2'],
  ['createReplyCheckSkipReasonV2', 'bridge-reply-check-skip-reason-v2.js', 'replyCheckSkipReasonV2'],
  ['createDrainPendingWakeV2', 'bridge-drain-pending-wake-v2.js', 'drainPendingWakeV2'],
  ['createExtractImageUrlsFromHtml', 'bridge-extract-image-urls-from-html.js', 'extractImageUrlsFromHtml'],
  ['createBeginVideoGifJob', 'bridge-begin-video-gif-job.js', 'beginVideoGifJob'],
  ['createSaveSlangStore', 'bridge-save-slang-store.js', 'saveSlangStore'],
  ['createHealthSnapshot', 'bridge-health-snapshot.js', 'healthSnapshot'],
  ['createSpeakGateBlockV2', 'bridge-speak-gate-block-v2.js', 'speakGateBlockV2'],
  ['createAppendRecentMessage', 'bridge-append-recent-message.js', 'appendRecentMessage'],
  ['createStartSessionSweepLoop', 'bridge-start-session-sweep-loop.js', 'startSessionSweepLoop'],
  ['createFlushButlerNotification', 'bridge-flush-butler-notification.js', 'flushButlerNotification'],
  ['createTakeVideoJobNotices', 'bridge-take-video-job-notices.js', 'takeVideoJobNotices'],
  ['createDescribeVideoViaAgnes', 'bridge-describe-video-via-agnes.js', 'describeVideoViaAgnes'],
  ['createDropStickySession', 'bridge-drop-sticky-session.js', 'dropStickySession'],
  ['createToModelMedia', 'bridge-to-model-media.js', 'toModelMedia'],
  ['createCountOtherUsableTiers', 'bridge-count-other-usable-tiers.js', 'countOtherUsableTiers'],
  ['createRecordTierOutcome', 'bridge-record-tier-outcome.js', 'recordTierOutcome'],
  ['createReconcileSessionTitles', 'bridge-reconcile-session-titles.js', 'reconcileSessionTitles'],
  ['createResolveGroupMemberName', 'bridge-resolve-group-member-name.js', 'resolveGroupMemberName'],
  ['createTrackTurnEvent', 'bridge-track-turn-event.js', 'trackTurnEvent'],
  ['createBuildDeskBriefLines', 'bridge-build-desk-brief-lines.js', 'buildDeskBriefLines'],
  ['createVerifyVoiceMessageSent', 'bridge-verify-voice-message-sent.js', 'verifyVoiceMessageSent'],
  ['createSweepOrphanMachineSessions', 'bridge-sweep-orphan-machine-sessions.js', 'sweepOrphanMachineSessions'],
  ['createCleanOutbound', 'bridge-clean-outbound.js', 'cleanOutbound'],
  ['createModelChainIndexOf', 'bridge-model-chain-index-of.js', 'modelChainIndexOf'],
  ['createRoleRawContent', 'bridge-role-raw-content.js', 'roleRawContent'],
  ['createMaybeScheduleMorningRitual', 'bridge-maybe-schedule-morning-ritual.js', 'maybeScheduleMorningRitual'],
  ['createSaveMemeV2', 'bridge-save-meme-v2.js', 'saveMemeV2'],
  ['createVerifyFileUploadedV2', 'bridge-verify-file-uploaded-v2.js', 'verifyFileUploadedV2'],
  ['createDescribeImageViaAgnes', 'bridge-describe-image-via-agnes.js', 'describeImageViaAgnes'],
  ['createFindLegacySupersededSessions', 'bridge-find-legacy-superseded-sessions.js', 'findLegacySupersededSessions'],
  ['createGroupBudgetSendError', 'bridge-group-budget-send-error.js', 'groupBudgetSendError'],
  ['createBuildCarryOverLine', 'bridge-build-carry-over-line.js', 'buildCarryOverLine'],
  ['createFindMessageMedia', 'bridge-find-message-media.js', 'findMessageMedia'],
  ['createPromotionSurplusOf', 'bridge-promotion-surplus-of.js', 'promotionSurplusOf'],
  ['createGatewayAcquire', 'bridge-gateway-acquire.js', 'gatewayAcquire'],
  ['createOfficeAceSessionValue', 'bridge-office-ace-session-value.js', 'officeAceSessionValue'],
  ['createEvaluateUpgradeAll', 'bridge-evaluate-upgrade-all.js', 'evaluateUpgradeAll'],
  ['createCurrentRoleHintV2', 'bridge-current-role-hint-v2.js', 'currentRoleHintV2'],
  ['createFlushPermissionNotifications', 'bridge-flush-permission-notifications.js', 'flushPermissionNotifications'],
  ['createEvaluateOutreachGate', 'bridge-evaluate-outreach-gate.js', 'evaluateOutreachGate'],
  ['createScopeCfg', 'bridge-scope-cfg.js', 'scopeCfg'],
  ['createModePreset', 'bridge-mode-preset.js', 'modePreset'],
  ['createReadSessionModel', 'bridge-read-session-model.js', 'readSessionModel'],
  ['createDecideWakeV2', 'bridge-decide-wake-v2.js', 'decideWakeV2'],
];

function moduleDeps(src) {
  return [...src.matchAll(/^\s*const\s+[\w$]+\s*=\s*deps\.([\w$]+);/gm)].map((m) => m[1]);
}

function proxyKeys(factory) {
  const i = bridgeSrc.indexOf(`${factory}({`);
  assert.ok(i >= 0, `${factory} 的代理对象没找到`);
  // 从 { 开始做括号平衡，避免被内层 () => {} 提前截断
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

// 两个「计数器自增」的模块必须走 bump，不许在模块里直接 +=
for (const f of ['bridge-evaluate-upgrade-all.js', 'bridge-is-tier-quarantined.js']) {
  const src = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  assert.ok(!/modelSelectionEpoch\s*\+=/.test(src), `${f}：又出现 modelSelectionEpoch +=（模块里是 ReferenceError）`);
  assert.ok(src.includes('bumpModelSelectionEpoch'), `${f}：bump 回调丢了`);
  pass += 1;
}

// 批量档铁律：从主文件注入的依赖（const X = deps.X）不许再被裸自增，
// 那种写法在主文件里是 let，搬进模块后 += 会绑在 const 上直接 TypeError；必须走 bump 回调。
const bareInc = [];
for (const [, file] of BATCH) {
  const s = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
  const injected = new Set(moduleDeps(s));
  for (const line of s.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:\+=|-=|\+\+|--)/);
    if (m && injected.has(m[1])) bareInc.push(`${file}:${m[1]}`);
  }
}
assert.deepEqual(bareInc, [], `这些模块残留裸标识符自增：${bareInc.join(', ')}`);
pass += 1;

console.log(`\n${pass} 条断言全绿（${BATCH.length} 个工厂）`);