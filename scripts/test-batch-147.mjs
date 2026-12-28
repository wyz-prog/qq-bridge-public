// 第 147 批直测：34 个 11~13 行函数批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createAcceptImageBuffer', 'bridge-accept-image-buffer.js', 'acceptImageBuffer'],
  ['createAutoRememberViewed', 'bridge-auto-remember-viewed.js', 'autoRememberViewed'],
  ['createAutoViewedDesc', 'bridge-auto-viewed-desc.js', 'autoViewedDesc'],
  ['createBeforePaidChain', 'bridge-before-paid-chain.js', 'beforePaidChain'],
  ['createBuildSdkOutSegments', 'bridge-build-sdk-out-segments.js', 'buildSdkOutSegments'],
  ['createBuildSoftForOwnerLine', 'bridge-build-soft-for-owner-line.js', 'buildSoftForOwnerLine'],
  ['createBuildTasteLine', 'bridge-build-taste-line.js', 'buildTasteLine'],
  ['createCanArchiveSupersededPrivate', 'bridge-can-archive-superseded-private.js', 'canArchiveSupersededPrivate'],
  ['createEnsureFaceTableReadySync', 'bridge-ensure-face-table-ready-sync.js', 'ensureFaceTableReadySync'],
  ['createEnsureGeneratedIndexLoaded', 'bridge-ensure-generated-index-loaded.js', 'ensureGeneratedIndexLoaded'],
  ['createFeedSlangWindow', 'bridge-feed-slang-window.js', 'feedSlangWindow'],
  ['createFileBudgetCheck', 'bridge-file-budget-check.js', 'fileBudgetCheck'],
  ['createGetStickerImageData', 'bridge-get-sticker-image-data.js', 'getStickerImageData'],
  ['createGrantDesktopLease', 'bridge-grant-desktop-lease.js', 'grantDesktopLease'],
  ['createIsBalanceStopped', 'bridge-is-balance-stopped.js', 'isBalanceStopped'],
  ['createIsTierHardFail', 'bridge-is-tier-hard-fail.js', 'isTierHardFail'],
  ['createMarkRetiredSessionTitle', 'bridge-mark-retired-session-title.js', 'markRetiredSessionTitle'],
  ['createMaybeQueueSlangExtraction', 'bridge-maybe-queue-slang-extraction.js', 'maybeQueueSlangExtraction'],
  ['createMediaHintFor', 'bridge-media-hint-for.js', 'mediaHintFor'],
  ['createNotifyOwnerOutboundBlocked', 'bridge-notify-owner-outbound-blocked.js', 'notifyOwnerOutboundBlocked'],
  ['createProviderFullyUncallable', 'bridge-provider-fully-uncallable.js', 'providerFullyUncallable'],
  ['createRecordDeliveryFailure', 'bridge-record-delivery-failure.js', 'recordDeliveryFailure'],
  ['createRefreshPresetList', 'bridge-refresh-preset-list.js', 'refreshPresetList'],
  ['createResolvePresetName', 'bridge-resolve-preset-name.js', 'resolvePresetName'],
  ['createResolveVoicePathForOperator', 'bridge-resolve-voice-path-for-operator.js', 'resolveVoicePathForOperator'],
  ['createRevalidateChainCursors', 'bridge-revalidate-chain-cursors.js', 'revalidateChainCursors'],
  ['createRoomTokenKeys', 'bridge-room-token-keys.js', 'roomTokenKeys'],
  ['createSaveAgentTokenGrace', 'bridge-save-agent-token-grace.js', 'saveAgentTokenGrace'],
  ['createSaveMemeJobs', 'bridge-save-meme-jobs.js', 'saveMemeJobs'],
  ['createScheduleSessionRotateBeforeCompaction', 'bridge-schedule-session-rotate-before-compaction.js', 'scheduleSessionRotateBeforeCompaction'],
  ['createStartBackupLoop', 'bridge-start-backup-loop.js', 'startBackupLoop'],
  ['createStartTraeKeepalive', 'bridge-start-trae-keepalive.js', 'startTraeKeepalive'],
  ['createTightenProviderConcurrency', 'bridge-tighten-provider-concurrency.js', 'tightenProviderConcurrency'],
  ['createVoiceBudgetCheck', 'bridge-voice-budget-check.js', 'voiceBudgetCheck'],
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
