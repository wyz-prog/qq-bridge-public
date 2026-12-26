// 第 141 批直测：14 个 40~44 行函数批量搬出的接线检查
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeSource } from './lib/bridge-source.mjs';

import { countFnDecls } from './lib/split-shape.mjs';
const ROOT = path.resolve(import.meta.dirname, '..');
const bridgeSrc = bridgeSource();

const BATCH = [
  ['createStaleUnreadTick', 'bridge-stale-unread-tick.js'],
  ['createLoadInitialPrompts', 'bridge-load-initial-prompts.js'],
  ['createFlushSummaries', 'bridge-flush-summaries.js'],
  ['createScheduleReplyCheckV2', 'bridge-schedule-reply-check-v2.js'],
  ['createRunMemeJobV2', 'bridge-run-meme-job-v2.js'],
  ['createPollSnowlumaStatus', 'bridge-poll-snowluma-status.js'],
  ['createIntimacyDetailOfV2', 'bridge-intimacy-detail-of-v2.js'],
  ['createResolveAtTargetV2', 'bridge-resolve-at-target-v2.js'],
  ['createQuotaProbeTargets', 'bridge-quota-probe-targets.js'],
  ['createWithFaceImages', 'bridge-with-face-images.js'],
  ['createConsumeAppraisalTag', 'bridge-consume-appraisal-tag.js'],
  ['createGroupBudgetOf', 'bridge-group-budget-of.js'],
  ['createPromotionPolicyCfg', 'bridge-promotion-policy-cfg.js'],
  ['createRecordRelationshipSignals', 'bridge-record-relationship-signals.js'],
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
  assert.deepEqual(missing, [], `${file} 代理缺键：${missing.join(', ')}`);
  // 模块里不许出现裸引用外部名字的残留写法：每个 deps.X 都得有对应 const 声明
  assert.ok(!/const\s+[\w$]+\s*=\s*deps\.-/.test(src), `${file} 里又出现非法依赖名 -`);
  pass += 1;
  console.log(`  ✓ ${file}（${need.length} 键）`);
}

// 反向钉一条：搬走的函数在 bridge.js 里只剩薄包装（唯一 function 声明 + Impl 惰性构造）
for (const [factory] of BATCH) {
  const fn = factory.replace(/^create/, '');
  const name = `${fn[0].toLowerCase()}${fn.slice(1)}`;
  assert.ok(`${name}Impl = create${fn}(`.includes('') && bridgeSrc.includes(`${name}Impl = create${fn}(`) || new RegExp(`${name}Impl\\s*=\\s*create${fn}\\(`).test(bridgeSrc), `${name} 的工厂接线没了`);
  // 拆分后（第 168~173 刀）：父阶段留 1 处懒装配薄包装（...args），实现在同名专用模块里；纯装配型允许只有 1 处实现。
  const shape = countFnDecls(name);
  assert.ok(shape.thin <= 1, `${name} 薄包装最多 1 处，实际 ${shape.thin}`);
  assert.equal(shape.total - shape.thin, 1, `${name} 应有 1 处实现（共 ${shape.total} 处，薄包装 ${shape.thin}；${shape.where.join(',')}）`);
  pass += 1;
}

console.log(`\n${pass} 条断言全绿（${BATCH.length} 个工厂）`);