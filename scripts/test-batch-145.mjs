// 第 145 批直测：53 个 20~27 行函数批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createResolveSpeakEmotion', 'bridge-resolve-speak-emotion.js', 'resolveSpeakEmotion'],
  ['createFindSupersededBridgeSessions', 'bridge-find-superseded-bridge-sessions.js', 'findSupersededBridgeSessions'],
  ['createScheduleCapacityRetry', 'bridge-schedule-capacity-retry.js', 'scheduleCapacityRetry'],
  ['createSetInitialPrompt', 'bridge-set-initial-prompt.js', 'setInitialPrompt'],
  ['createListGroupMembersForAt', 'bridge-list-group-members-for-at.js', 'listGroupMembersForAt'],
  ['createBuildEmotionReadLine', 'bridge-build-emotion-read-line.js', 'buildEmotionReadLine'],
  ['createTakeMemeJobNotices', 'bridge-take-meme-job-notices.js', 'takeMemeJobNotices'],
  ['createDescribeAnimatedForModel', 'bridge-describe-animated-for-model.js', 'describeAnimatedForModel'],
  ['createTryOpenBegLicense', 'bridge-try-open-beg-license.js', 'tryOpenBegLicense'],
  ['createStartDiaryInbox', 'bridge-start-diary-inbox.js', 'startDiaryInbox'],
  ['createSaveQuotaMonitorState', 'bridge-save-quota-monitor-state.js', 'saveQuotaMonitorState'],
  ['createDesktopPickerStatus', 'bridge-desktop-picker-status.js', 'desktopPickerStatus'],
  ['createRotateForWindowShrink', 'bridge-rotate-for-window-shrink.js', 'rotateForWindowShrink'],
  ['createFetchPeerDisplayName', 'bridge-fetch-peer-display-name.js', 'fetchPeerDisplayName'],
  ['createClearSocialV2Timers', 'bridge-clear-social-v2-timers.js', 'clearSocialV2Timers'],
  ['createHandleToolAuthVerdict', 'bridge-handle-tool-auth-verdict.js', 'handleToolAuthVerdict'],
  ['createWithSlangContext', 'bridge-with-slang-context.js', 'withSlangContext'],
  ['createSchedulePromotionExpiry', 'bridge-schedule-promotion-expiry.js', 'schedulePromotionExpiry'],
  ['createPickBiggerWindowTier', 'bridge-pick-bigger-window-tier.js', 'pickBiggerWindowTier'],
  ['createAssertGroupMember', 'bridge-assert-group-member.js', 'assertGroupMember'],
  ['createFindLocalReplyInfo', 'bridge-find-local-reply-info.js', 'findLocalReplyInfo'],
  ['createSummarizeAndDeleteSlangSession', 'bridge-summarize-and-delete-slang-session.js', 'summarizeAndDeleteSlangSession'],
  ['createArchiveRetiredGroupSessions', 'bridge-archive-retired-group-sessions.js', 'archiveRetiredGroupSessions'],
  ['createRecordWakeScoreShadow', 'bridge-record-wake-score-shadow.js', 'recordWakeScoreShadow'],
  ['createEmotionProactiveFactorV2', 'bridge-emotion-proactive-factor-v2.js', 'emotionProactiveFactorV2'],
  ['createResolveFilePathForV2', 'bridge-resolve-file-path-for-v2.js', 'resolveFilePathForV2'],
  ['createRecordVoiceSentV2', 'bridge-record-voice-sent-v2.js', 'recordVoiceSentV2'],
  ['createApplyRepeatGuardV2', 'bridge-apply-repeat-guard-v2.js', 'applyRepeatGuardV2'],
  ['createTriggerActiveDurationExit', 'bridge-trigger-active-duration-exit.js', 'triggerActiveDurationExit'],
  ['createRunSlangResearch', 'bridge-run-slang-research.js', 'runSlangResearch'],
  ['createBuildPrivateBegHintLine', 'bridge-build-private-beg-hint-line.js', 'buildPrivateBegHintLine'],
  ['createRecoverPromptOverflow', 'bridge-recover-prompt-overflow.js', 'recoverPromptOverflow'],
  ['createPruneMediaCache', 'bridge-prune-media-cache.js', 'pruneMediaCache'],
  ['createQuotaRatioOf', 'bridge-quota-ratio-of.js', 'quotaRatioOf'],
  ['createApplyPinnedChain', 'bridge-apply-pinned-chain.js', 'applyPinnedChain'],
  ['createEnsureWakeableV2', 'bridge-ensure-wakeable-v2.js', 'ensureWakeableV2'],
  ['createProcessPromptQueue', 'bridge-process-prompt-queue.js', 'processPromptQueue'],
  ['createPlanStableDedup', 'bridge-plan-stable-dedup.js', 'planStableDedup'],
  ['createCancelPendingEntry', 'bridge-cancel-pending-entry.js', 'cancelPendingEntry'],
  ['createLastQzonePostAt', 'bridge-last-qzone-post-at.js', 'lastQzonePostAt'],
  ['createBuildIntentNudgeLine', 'bridge-build-intent-nudge-line.js', 'buildIntentNudgeLine'],
  ['createBuildPixelGridText', 'bridge-build-pixel-grid-text.js', 'buildPixelGridText'],
  ['createSweepStaleSlangCandidates', 'bridge-sweep-stale-slang-candidates.js', 'sweepStaleSlangCandidates'],
  ['createLiveCreditOf', 'bridge-live-credit-of.js', 'liveCreditOf'],
  ['createLingxiPluginAction', 'bridge-lingxi-plugin-action.js', 'lingxiPluginAction'],
  ['createLoadQuotaMonitorState', 'bridge-load-quota-monitor-state.js', 'loadQuotaMonitorState'],
  ['createQuarantineTierUntil', 'bridge-quarantine-tier-until.js', 'quarantineTierUntil'],
  ['createTouchCollectedManifest', 'bridge-touch-collected-manifest.js', 'touchCollectedManifest'],
  ['createScheduleMemeIndexRebuild', 'bridge-schedule-meme-index-rebuild.js', 'scheduleMemeIndexRebuild'],
  ['createBuildDiaryNightPrompt', 'bridge-build-diary-night-prompt.js', 'buildDiaryNightPrompt'],
  ['createStartLifeConsolidation', 'bridge-start-life-consolidation.js', 'startLifeConsolidation'],
  ['createEnterActive', 'bridge-enter-active.js', 'enterActive'],
  ['createSanitizeToolArgs', 'bridge-sanitize-tool-args.js', 'sanitizeToolArgs'],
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
