// T10 hfapi 残留清理判据
// 背景：2026-11-15 hfapi 已从 DSH 三链全部摘除，config 链上 0 档。但代码/配置里
// 还留着「写死的 hfapi 兜底默认值 + 门禁断言」，config 一清空就会被代码加回来，
// 门禁还会逼你留着——这是真正的污染根。本判据钉死清理结果。
//
// 范围（精准）：
//   1. config 四个功能列表零 hfapi
//   2. 11 处会把 hfapi 加回的兜底默认值清零
//   3. regression-check A25f 门禁断言不再写死 ["hfapi"]
// 不碰：历史实测注释、测试夹具里的合成 hfapi（它们测的是「受保护 provider 不隔离」的通用逻辑）、
//       RETIRED_PROVIDERS（显式标记已退役，是正确用法）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
// 2026-12-22：config.json 是私料（.gitignore 排除、不入库），CI 干净检出里没有 →
// 原来顶层 JSON.parse 直接崩，整文件在 CI 上永远跑不了。改成「不在就跳过判据」，不是 exit——
// node --test 下 process.exit 会把整批 runner 一起带走。
const HAS_CONFIG = fs.existsSync(path.join(ROOT, 'config.json'));
const cfg = HAS_CONFIG ? JSON.parse(read('config.json')) : {};
const pol = cfg?.dsh?.modelChainPolicy || {};
let pass = 0;
let fail = 0;
let skipped = 0;
const check = (name, fn) => {
  if (!HAS_CONFIG) { skipped++; return; }
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
};

console.log('=== 1. config 功能列表零 hfapi ===');
check('protectedProviders 不含 hfapi', () => {
  assert.ok(!(pol.protectedProviders || []).some((x) => /hfapi/i.test(String(x))), JSON.stringify(pol.protectedProviders));
});
check('accountLevelProviders 不含 hfapi', () => {
  assert.ok(!(pol.accountLevelProviders || []).some((x) => /hfapi/i.test(String(x))), JSON.stringify(pol.accountLevelProviders));
});
check('paidTiers 不含 hfapi', () => {
  assert.ok(!(pol.paidTiers || []).some((x) => /hfapi/i.test(String(x))), JSON.stringify(pol.paidTiers));
});
check('privateExcludeProviders 不含 hfapi', () => {
  assert.ok(!(cfg?.dsh?.privateExcludeProviders || []).some((x) => /hfapi/i.test(String(x))), JSON.stringify(cfg?.dsh?.privateExcludeProviders));
});

console.log('=== 2. 代码兜底默认值零 hfapi ===');
// 每条形如 [文件, 会加回 hfapi 的表达式片段]
const BACKSTOPS = [
  ['src/bridge.js', "protectedProviders: set(raw.protectedProviders, ['hfapi'])"],
  ['src/bridge.js', "accountLevelProviders: set(raw.accountLevelProviders, ['hfapi', 'bailian'])"],
  ['src/bridge.js', 'GW_DEFAULT_RPM = { hfapi: 8 }'],
  ['src/bridge.js', 'QUOTA_POOL_BACKED_PROVIDERS = new Set([\'hfapi\'])'],
  ['scripts/chain-rotation.mjs', "pol.protectedProviders || ['hfapi']"],
  ['scripts/doctor.mjs', "new Set(['hfapi']).has(prov)"],
  ['scripts/model-chain-status.mjs', "policy.protectedProviders || ['hfapi']"],
  ['scripts/model-score.mjs', "YEN_PRICED_PROVIDERS = new Set(['hfapi', 'bailian', 'deepseek-account'])"],
  ['scripts/model-score.mjs', 'PROVIDER_RPM = { hfapi: 8 }'],
  ['scripts/quota-scope.mjs', "pol.protectedProviders && pol.protectedProviders.length ? pol.protectedProviders : ['hfapi']"],
  ['scripts/quota-scope.mjs', "pol.accountLevelProviders && pol.accountLevelProviders.length ? pol.accountLevelProviders : ['hfapi', 'bailian']"],
];
for (const [file, frag] of BACKSTOPS) {
  check(`${file} 不再写死 hfapi 兜底`, () => {
    const src = read(file);
    assert.ok(!src.includes(frag), `仍含: ${frag}`);
  });
}

console.log('=== 3. 门禁断言不写死 ["hfapi"] ===');
check('regression-check A25f 不再钉死 protectedProviders=["hfapi"]', () => {
  const src = read('scripts/regression-check.mjs');
  assert.ok(!src.includes('protectedProviders) === \'["hfapi"]\''), '门禁仍把 hfapi 固化成必须保留');
});

console.log('=== 4. 正确用法保留 ===');
check('RETIRED_PROVIDERS 仍显式标记 hfapi 已退役', () => {
  const src = read('scripts/model-allocation-status.mjs');
  assert.match(src, /RETIRED_PROVIDERS\s*=\s*new Set\(\['hfapi'\]\)/, '退役标记被误删');
});

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
if (!HAS_CONFIG) console.log(`  ⏭ 跳过 ${skipped} 项：本机私料未就位（config.json 不入库，CI 上没有）`);
process.exitCode = fail ? 1 : 0;
