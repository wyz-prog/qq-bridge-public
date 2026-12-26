// 第 139 批直测：14 个中等函数（56~61 行）批量搬出的接线检查
//
// 这批全是「小函数搬进独立模块」，体逐字搬不改，唯一会静默坏的是接线：
// 键少了 → 运行时 undefined；该 getter 的按值传 → 外部重赋值后看到旧值。
// 所以对每个工厂统一跑两条断言：deps 键覆盖 + 名单里的 let 不许按值注入。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

// [工厂名, 模块文件名, 必须走 getter 的 let 名单]
const BATCH = [
  ['createRunSlangResearchBatch', 'bridge-run-slang-research-batch.js', ['modelPausedUntil', 'modelPauseReason', 'slangEntries']],
  ['createSendPhotoFileV2', 'bridge-send-photo-file-v2.js', []],
  ['createPrivateTurnWatchdogTick', 'bridge-private-turn-watchdog-tick.js', ['state']],
  ['createAppendSocialV2Poke', 'bridge-append-social-v2-poke.js', []],
  ['createMaintainPoolLedger', 'bridge-maintain-pool-ledger.js', []],
  ['createDrainDesktopTierEvents', 'bridge-drain-desktop-tier-events.js', []],
  ['createIsConversationBusyV2', 'bridge-is-conversation-busy-v2.js', ['state']],
  ['createSessionSweepTick', 'bridge-session-sweep-tick.js', ['dshReady']],
  ['createSendMemeV2', 'bridge-send-meme-v2.js', []],
  ['createDeliverGeneratedImageV2', 'bridge-deliver-generated-image-v2.js', []],
  ['createSendGeneratedImageV2', 'bridge-send-generated-image-v2.js', []],
  ['createKickMindWebSearch', 'bridge-kick-mind-web-search.js', []],
  ['createMaybeRotateBeforeCompaction', 'bridge-maybe-rotate-before-compaction.js', []],
  ['createEnsureTurnModel', 'bridge-ensure-turn-model.js', []],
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
for (const [factory, file, getters] of BATCH) {
  const src = fs.readFileSync(path.join(ROOT, 'src', file), 'utf8');
  const need = moduleDeps(src);
  const have = proxyKeys(factory);
  const missing = need.filter((k) => !have.has(k));
  assert.deepEqual(missing, [], `${file} 代理缺键：${missing.join(', ')}`);
  pass += 1;
  for (const name of getters) {
    assert.ok(!src.includes(`= deps.${name};`), `${file}：${name} 又变回按值注入了`);
    assert.ok(new RegExp(`deps\\.get${name[0].toUpperCase()}${name.slice(1)}`).test(src), `${file}：${name} 的 getter 注入丢了`);
    pass += 1;
  }
  console.log(`  ✓ ${file}（${need.length} 键${getters.length ? ` / ${getters.join(',')} 走 getter` : ''}）`);
}

console.log(`\n${pass} 条断言全绿（${BATCH.length} 个工厂）`);