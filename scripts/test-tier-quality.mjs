#!/usr/bin/env node
// test-tier-quality.mjs — 档位质量分台账回归（2026-12-05 P2）。
// 覆盖：缺失/损坏文件安全降级、样本数门槛、分数夹逼、黄金集写入、版本标记。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createTierQuality, writeTierQuality, TIER_QUALITY_VERSION } from '../src/tier/tier-quality.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tier-quality-'));
const file = path.join(tmp, 'tier-quality.json');
let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failed += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

console.log('── 档位质量分台账 ──');

check('文件不存在 → qualityOf 返回 null（软因子失效，行为不变）', () => {
  try { fs.unlinkSync(file); } catch {}
  const q = createTierQuality({ file });
  assert.strictEqual(q.scoreOf('zhipu/glm-4.7-flash'), null);
  assert.strictEqual(q.snapshot(), null);
});

check('损坏文件 → 返回 null 不抛错', () => {
  fs.writeFileSync(file, '{半行');
  const q = createTierQuality({ file });
  assert.strictEqual(q.scoreOf('zhipu/glm-4.7-flash'), null);
});

check('无样本（samples=0）→ 不算数', () => {
  fs.writeFileSync(file, JSON.stringify({ version: TIER_QUALITY_VERSION, tiers: { 'zhipu/glm-4.7-flash': { score: 90, samples: 0 } } }));
  const q = createTierQuality({ file });
  assert.strictEqual(q.scoreOf('zhipu/glm-4.7-flash'), null);
});

check('正常台账 → 读出分数，越界夹逼到 0~100', () => {
  fs.writeFileSync(file, JSON.stringify({
    version: TIER_QUALITY_VERSION,
    tiers: {
      'zhipu/glm-4.7-flash': { score: 85, samples: 12 },
      'router/loomy-glm': { score: 999, samples: 3 },
      'bailian/deepseek-v4.1-flash': { score: -20, samples: 3 }
    }
  }));
  const q = createTierQuality({ file });
  assert.strictEqual(q.scoreOf('zhipu/glm-4.7-flash'), 85);
  assert.strictEqual(q.scoreOf('router/loomy-glm'), 100);
  assert.strictEqual(q.scoreOf('bailian/deepseek-v4.1-flash'), 0);
  assert.strictEqual(q.version, TIER_QUALITY_VERSION);
});

check('writeTierQuality 从黄金集结果生成台账', () => {
  const data = writeTierQuality({
    file,
    results: [
      { tier: 'zhipu/glm-4.7-flash', passed: 8, total: 10 },
      { tier: 'modelscope/ZhipuAI/GLM-5.2', passed: 9, total: 10 },
      { tier: 'bailian/deepseek-v4.1-flash', passed: 0, total: 0 }
    ]
  });
  assert.strictEqual(data.tiers['zhipu/glm-4.7-flash'].score, 80);
  assert.strictEqual(data.tiers['modelscope/ZhipuAI/GLM-5.2'].score, 90);
  assert.strictEqual(data.tiers['bailian/deepseek-v4.1-flash'], undefined, '零样本档不写入');
  assert.strictEqual(data.version, TIER_QUALITY_VERSION);
  const q = createTierQuality({ file });
  assert.strictEqual(q.scoreOf('modelscope/ZhipuAI/GLM-5.2'), 90);
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(`\n质量台账测试：${failed ? '失败' : '通过'}`);
process.exit(failed ? 1 : 0);
