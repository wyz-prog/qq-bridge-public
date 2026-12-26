// 第 142+143 批直测：22 + 8 个 33~40 行函数批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createBuildTimeSenseLine', 'bridge-build-time-sense-line.js'],
  ['createReconcileDynamicTier', 'bridge-reconcile-dynamic-tier.js'],
  ['createSmoothIntimacyV2', 'bridge-smooth-intimacy-v2.js'],
  ['createParkOnAllFailed', 'bridge-park-on-all-failed.js'],
  ['createSetupSleepTimerV2', 'bridge-setup-sleep-timer-v2.js'],
  ['createChainIndexForContext', 'bridge-chain-index-for-context.js'],
  ['createAvoidRateLimitedTier', 'bridge-avoid-rate-limited-tier.js'],
  ['createReleaseTierQuarantine', 'bridge-release-tier-quarantine.js'],
  ['createRecoverSwitchCompactionFailure', 'bridge-recover-switch-compaction-failure.js'],
  ['createConcurrencySnapshot', 'bridge-concurrency-snapshot.js'],
  ['createProbeUsageOnce', 'bridge-probe-usage-once.js'],
  ['createFormatParticipationV2', 'bridge-format-participation-v2.js'],
  ['createComputePromotionCandidates', 'bridge-compute-promotion-candidates.js'],
  ['createSyncStickerLibrary', 'bridge-sync-sticker-library.js'],
  ['createBuildCrossChatLine', 'bridge-build-cross-chat-line.js'],
  ['createCoolDownTier', 'bridge-cool-down-tier.js'],
  ['createSendVoiceForV2', 'bridge-send-voice-for-v2.js'],
  ['createEnsureSlangLearnerSession', 'bridge-ensure-slang-learner-session.js'],
  ['createCurrentContextTokens', 'bridge-current-context-tokens.js'],
  ['createSyncRoomTokenFile', 'bridge-sync-room-token-file.js'],
  ['createResolveReplyTargetV2', 'bridge-resolve-reply-target-v2.js'],
  ['createAppendToolLog', 'bridge-append-tool-log.js'],
  ['createBuildChatDirectoryLine', 'bridge-build-chat-directory-line.js'],
  ['createFetchFaceMedia', 'bridge-fetch-face-media.js'],
  ['createGatewayLimits', 'bridge-gateway-limits.js'],
  ['createRestoreVideoJobsOnBoot', 'bridge-restore-video-jobs-on-boot.js'],
  ['createCanReceiveImages', 'bridge-can-receive-images.js'],
  ['createPromotionTierOf', 'bridge-promotion-tier-of.js'],
  ['createResolveModelChain', 'bridge-resolve-model-chain.js'],
  ['createLoadCompactionPolicies', 'bridge-load-compaction-policies.js'],
];

function moduleDeps(src) {
  return [...src.matchAll(/^\s*const\s+[\w$]+\s*=\s*deps\.([\w$]+);/gm)].map((m) => m[1]);
}
function proxyKeys(factory) {
  const m = bridgeSrc.match(new RegExp(`${factory}\\(\\{([\\s\\S]*?)\\n?\\s*\\}\\);`));
  assert.ok(m, `${factory} 的代理对象没找到`);
  const keys = new Set();
  for (const item of m[1].split(',')) {
    const t = item.trim();
    if (!t) continue;
    const kv = t.match(/^([\w$]+)\s*:/);
    keys.add(kv ? kv[1] : t);
  }
  return keys;
}

let pass = 0;
for (const [factory, file] of BATCH) {
  const src = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
  const need = moduleDeps(src);
  const have = proxyKeys(factory);
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `${file}：代理缺键 ${missing.join(', ')}`);
  assert.ok(!/deps\.-;/.test(src), `${file}：残留非法依赖名 -`);
  // 搬走的函数在 bridge.js 里只许剩一处 function 声明（薄包装）
  const fn = factory.replace(/^create/, '');
  const name = `${fn[0].toLowerCase()}${fn.slice(1)}`;
  // 拆分后（第 168~173 刀）：父阶段留 1 处懒装配薄包装（...args），实现在同名专用模块里；纯装配型允许只有 1 处实现。
  const shape = countFnDecls(name);
  assert.ok(shape.thin <= 1, `${name} 薄包装最多 1 处，实际 ${shape.thin}`);
  assert.equal(shape.total - shape.thin, 1, `${name} 应有 1 处实现（共 ${shape.total} 处，薄包装 ${shape.thin}；${shape.where.join(',')}）`);
  pass += 1;
  console.log(`  ✓ ${file}（${need.length} 键）`);
}

// 三个「计数器自增」的模块必须走 bump，不许在模块里直接 +=
for (const f of ['bridge-park-on-all-failed.js', 'bridge-release-tier-quarantine.js', 'bridge-recover-switch-compaction-failure.js']) {
  const src = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  assert.ok(!/modelSelectionEpoch\s*\+=/.test(src), `${f}：又出现 modelSelectionEpoch +=（模块里是 ReferenceError）`);
  assert.ok(src.includes('bumpModelSelectionEpoch'), `${f}：bump 回调丢了`);
  pass += 1;
}

console.log(`\n${pass} 条断言全绿（${BATCH.length} 个工厂）`);