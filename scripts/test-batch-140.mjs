// 第 140 批直测：12 个中等函数（45~56 行）批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

// [工厂名, 模块文件名, 必须走 get/set 的名字（前缀 get/set 由工具约定）]
const BATCH = [
  ['createApplyHealedTokens', 'bridge-apply-healed-tokens.js', []],
  ['createRebuildInFlightCollector', 'bridge-rebuild-in-flight-collector.js', ['slangLearnerSessionId', 'state']],
  ['createRefreshMode', 'bridge-refresh-mode.js', ['dshReady', 'dshDefaultPreset', 'currentMode', 'closedAgentPreset']],
  ['createBuildProactiveSeedBlockV2', 'bridge-build-proactive-seed-block-v2.js', []],
  ['createHandlePendingAnswer', 'bridge-handle-pending-answer.js', ['pending']],
  ['createBuildMemeNudge', 'bridge-build-meme-nudge.js', []],
  ['createAppendMemeToIndex', 'bridge-append-meme-to-index.js', ['memeIndexCache', 'memeIndexMtime']],
  ['createPickDowngradeTier', 'bridge-pick-downgrade-tier.js', []],
  ['createBuildContextOutputLine', 'bridge-build-context-output-line.js', []],
  ['createGetSocialV2State', 'bridge-get-social-v2-state.js', []],
  ['createCollectStickerV2', 'bridge-collect-sticker-v2.js', ['stickerEntries']],
  ['createMaybeRestoreModelChain', 'bridge-maybe-restore-model-chain.js', ['state', 'modelSelectionEpoch']],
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
for (const [factory, file, names] of BATCH) {
  const src = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
  const need = moduleDeps(src);
  const have = proxyKeys(factory);
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `${file} 代理缺键：${missing.join(', ')}`);
  pass += 1;
  for (const name of names) {
    const cap = `${name[0].toUpperCase()}${name.slice(1)}`;
    assert.ok(!new RegExp(`^\\s*(let|const)\\s+${name}\\s*=\\s*deps\\.`, 'm').test(src), `${file}：${name} 又变回按值注入了`);
    const hasGet = new RegExp(`deps\\.get${cap}\\b`).test(src);
    const hasSet = new RegExp(`deps\\.set${cap}\\b`).test(src);
    // 只写不读的计数器（modelSelectionEpoch）走 bump 回调，没有 get/set 也算合规
    const hasBump = new RegExp(`deps\\.bump${cap}\\b`).test(src);
    assert.ok(hasGet || hasSet || hasBump, `${file}：${name} 的 get/set/bump 注入全丢了`);
    if (!hasGet) assert.ok(hasSet || hasBump, `${file}：${name} 只有读没有 set/bump`);
  }
  console.log(`  ✓ ${file}（${need.length} 键${names.length ? ` / ${names.join(',')} 走 get/set` : ''}）`);
}

console.log(`\n${pass} 条接线断言全绿（${BATCH.length} 个工厂）`);