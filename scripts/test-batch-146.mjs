// 第 146 批直测：78 个 14~19 行函数批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createInvalidateSlangLearnerSession', 'bridge-invalidate-slang-learner-session.js', 'invalidateSlangLearnerSession'],
  ['createBuildBegHintLine', 'bridge-build-beg-hint-line.js', 'buildBegHintLine'],
  ['createRecordSessionSnapshot', 'bridge-record-session-snapshot.js', 'recordSessionSnapshot'],
  ['createForceBreakStuckTurn', 'bridge-force-break-stuck-turn.js', 'forceBreakStuckTurn'],
  ['createOnebotDeleteMessage', 'bridge-onebot-delete-message.js', 'onebotDeleteMessage'],
  ['createKindCeilingOf', 'bridge-kind-ceiling-of.js', 'kindCeilingOf'],
  ['createSmartRegulateCfg', 'bridge-smart-regulate-cfg.js', 'smartRegulateCfg'],
  ['createDetectManualModelChange', 'bridge-detect-manual-model-change.js', 'detectManualModelChange'],
  ['createReadRaccoonCredential', 'bridge-read-raccoon-credential.js', 'readRaccoonCredential'],
  ['createRoomTokenBlock', 'bridge-room-token-block.js', 'roomTokenBlock'],
  ['createMemoryDecaySweep', 'bridge-memory-decay-sweep.js', 'memoryDecaySweep'],
  ['createRegisterPending', 'bridge-register-pending.js', 'registerPending'],
  ['createMemePublicView', 'bridge-meme-public-view.js', 'memePublicView'],
  ['createRelationshipFor', 'bridge-relationship-for.js', 'relationshipFor'],
  ['createBuildSelfClosingLine', 'bridge-build-self-closing-line.js', 'buildSelfClosingLine'],
  ['createOnebotHttpAction', 'bridge-onebot-http-action.js', 'onebotHttpAction'],
  ['createResolveFilePathForOperator', 'bridge-resolve-file-path-for-operator.js', 'resolveFilePathForOperator'],
  ['createPruneVideoJobs', 'bridge-prune-video-jobs.js', 'pruneVideoJobs'],
  ['createPruneMemeJobs', 'bridge-prune-meme-jobs.js', 'pruneMemeJobs'],
  ['createScheduleDiaryAudit', 'bridge-schedule-diary-audit.js', 'scheduleDiaryAudit'],
  ['createRefreshGroupMuteV2', 'bridge-refresh-group-mute-v2.js', 'refreshGroupMuteV2'],
  ['createProbeLingxiOnce', 'bridge-probe-lingxi-once.js', 'probeLingxiOnce'],
  ['createCompactionTriggerTokens', 'bridge-compaction-trigger-tokens.js', 'compactionTriggerTokens'],
  ['createAbsorbPendingTopic', 'bridge-absorb-pending-topic.js', 'absorbPendingTopic'],
  ['createRefreshEmotionTierV2', 'bridge-refresh-emotion-tier-v2.js', 'refreshEmotionTierV2'],
  ['createSelfIdentityTextV2', 'bridge-self-identity-text-v2.js', 'selfIdentityTextV2'],
  ['createBusyReasonV2', 'bridge-busy-reason-v2.js', 'busyReasonV2'],
  ['createMergeMessageWakeReasonV2', 'bridge-merge-message-wake-reason-v2.js', 'mergeMessageWakeReasonV2'],
  ['createRecordIntimacyChangeV2', 'bridge-record-intimacy-change-v2.js', 'recordIntimacyChangeV2'],
  ['createBuildFaceNudge', 'bridge-build-face-nudge.js', 'buildFaceNudge'],
  ['createLoadMemeIndex', 'bridge-load-meme-index.js', 'loadMemeIndex'],
  ['createBuildQzoneNudge', 'bridge-build-qzone-nudge.js', 'buildQzoneNudge'],
  ['createBuildAffinityNudgeLine', 'bridge-build-affinity-nudge-line.js', 'buildAffinityNudgeLine'],
  ['createStopRetiredSessionWork', 'bridge-stop-retired-session-work.js', 'stopRetiredSessionWork'],
  ['createCaptureTasteFromSelfText', 'bridge-capture-taste-from-self-text.js', 'captureTasteFromSelfText'],
  ['createCacheModelMedia', 'bridge-cache-model-media.js', 'cacheModelMedia'],
  ['createScheduleAutoPromotion', 'bridge-schedule-auto-promotion.js', 'scheduleAutoPromotion'],
  ['createBumpProbeUsage', 'bridge-bump-probe-usage.js', 'bumpProbeUsage'],
  ['createTierLoadSnapshot', 'bridge-tier-load-snapshot.js', 'tierLoadSnapshot'],
  ['createIsDuplicateInbound', 'bridge-is-duplicate-inbound.js', 'isDuplicateInbound'],
  ['createSaveInitialPrompts', 'bridge-save-initial-prompts.js', 'saveInitialPrompts'],
  ['createRecordToolCallAxis', 'bridge-record-tool-call-axis.js', 'recordToolCallAxis'],
  ['createNotePendingWakeV2', 'bridge-note-pending-wake-v2.js', 'notePendingWakeV2'],
  ['createFlushToolAuthPending', 'bridge-flush-tool-auth-pending.js', 'flushToolAuthPending'],
  ['createBuildClosingNudgeLine', 'bridge-build-closing-nudge-line.js', 'buildClosingNudgeLine'],
  ['createVoiceCfg', 'bridge-voice-cfg.js', 'voiceCfg'],
  ['createCatalogTierCanSeeImages', 'bridge-catalog-tier-can-see-images.js', 'catalogTierCanSeeImages'],
  ['createLoadAgentTokenGrace', 'bridge-load-agent-token-grace.js', 'loadAgentTokenGrace'],
  ['createClampKindCeiling', 'bridge-clamp-kind-ceiling.js', 'clampKindCeiling'],
  ['createPluginProxyMarkFail', 'bridge-plugin-proxy-mark-fail.js', 'pluginProxyMarkFail'],
  ['createSetManualPin', 'bridge-set-manual-pin.js', 'setManualPin'],
  ['createChainContextRoom', 'bridge-chain-context-room.js', 'chainContextRoom'],
  ['createResidentRulesActive', 'bridge-resident-rules-active.js', 'residentRulesActive'],
  ['createHealTokenIfStale', 'bridge-heal-token-if-stale.js', 'healTokenIfStale'],
  ['createVisionWrapperFor', 'bridge-vision-wrapper-for.js', 'visionWrapperFor'],
  ['createWaitLearnerTurn', 'bridge-wait-learner-turn.js', 'waitLearnerTurn'],
  ['createReconcileSessionPolicies', 'bridge-reconcile-session-policies.js', 'reconcileSessionPolicies'],
  ['createLogSessionPickShadow', 'bridge-log-session-pick-shadow.js', 'logSessionPickShadow'],
  ['createApplySessionTitle', 'bridge-apply-session-title.js', 'applySessionTitle'],
  ['createSaveSocialV2State', 'bridge-save-social-v2-state.js', 'saveSocialV2State'],
  ['createCleanupSocialForModeChange', 'bridge-cleanup-social-for-mode-change.js', 'cleanupSocialForModeChange'],
  ['createScheduleSocialReply', 'bridge-schedule-social-reply.js', 'scheduleSocialReply'],
  ['createWriteTierSelection', 'bridge-write-tier-selection.js', 'writeTierSelection'],
  ['createRedactSensitive', 'bridge-redact-sensitive.js', 'redactSensitive'],
  ['createMarkStableInjectDirty', 'bridge-mark-stable-inject-dirty.js', 'markStableInjectDirty'],
  ['createHarvestIntoStateV2', 'bridge-harvest-into-state-v2.js', 'harvestIntoStateV2'],
  ['createOutreachNoteFor', 'bridge-outreach-note-for.js', 'outreachNoteFor'],
  ['createFileCfg', 'bridge-file-cfg.js', 'fileCfg'],
  ['createInspectSendFile', 'bridge-inspect-send-file.js', 'inspectSendFile'],
  ['createRecordSessionUsage', 'bridge-record-session-usage.js', 'recordSessionUsage'],
  ['createReportSnowlumaHealth', 'bridge-report-snowluma-health.js', 'reportSnowlumaHealth'],
  ['createSaveSendLedgerSoon', 'bridge-save-send-ledger-soon.js', 'saveSendLedgerSoon'],
  ['createAuditAndSend', 'bridge-audit-and-send.js', 'auditAndSend'],
  ['createResolveQuarantineScope', 'bridge-resolve-quarantine-scope.js', 'resolveQuarantineScope'],
  ['createAdaptiveRegulateCfg', 'bridge-adaptive-regulate-cfg.js', 'adaptiveRegulateCfg'],
  ['createLoadManualPins', 'bridge-load-manual-pins.js', 'loadManualPins'],
  ['createRoleHintForMode', 'bridge-role-hint-for-mode.js', 'roleHintForMode'],
  ['createArmPendingWakeDrainV2', 'bridge-arm-pending-wake-drain-v2.js', 'armPendingWakeDrainV2'],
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
