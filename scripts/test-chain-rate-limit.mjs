// 链条请求频率闸判据：切真模块跑纯函数 + 静态断言桥接接线点。
// 遵循 TDD：先红（模块未实现 / 接线缺失），实现后转绿，退化任一处必须红。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOD_PATH = pathToFileURL(path.join(ROOT, 'src', 'chain-rate-limit.mjs')).href;
const BRIDGE = bridgeSource();
const CFG = fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8');
const MODEL_CHAIN_SRC = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-model-chain.js'), 'utf8');

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ✗ ${name} — ${e?.message ?? e}`);
  }
}

// 模块不存在时直接红（这就是先红）。
const M = await import(MOD_PATH);

const cfg = {
  dsh: {
    tierRpm: { 'dumate/deepseek-v41-flash': 2, 'router/loomy-glm': 40 },
    providerRpm: { dumate: 6, router: 45 },
    rpmDefault: 0,
  },
};

await check('rpmLimitFrom：档级精确 > 厂级 > 默认，0=不限', () => {
  assert.equal(M.rpmLimitFrom(cfg, 'dumate/deepseek-v41-flash', 'dumate'), 2);
  assert.equal(M.rpmLimitFrom(cfg, 'dumate/glm-53-flash', 'dumate'), 6);
  assert.equal(M.rpmLimitFrom(cfg, 'router/loomy-glm', 'router'), 40);
  assert.equal(M.rpmLimitFrom(cfg, 'zhipu/glm-4.7-flash', 'zhipu'), 0);
});

await check('窗口计数：60 秒前的请求不计，窗口内累计', () => {
  const now = 1_800_000;
  const hits = [now - 61_000, now - 30_000, now - 1_000];
  assert.equal(M.windowCount(hits, now), 2);
  assert.equal(M.windowAllows(hits, now, 3), true);
  assert.equal(M.windowAllows(hits, now, 2), false);
});

await check('allows：厂级满拦下，档级满也拦下，返回等待毫秒', () => {
  const now = 1_800_000;
  const r = M.createChainRateLimiter(() => now);
  // 制造 dumate 档 2 次 + 厂级 6 次（其它档 4 次）
  for (let i = 0; i < 2; i += 1) r.record({ tier: 'dumate/deepseek-v41-flash', provider: 'dumate', cfg, now });
  for (let i = 0; i < 4; i += 1) r.record({ tier: 'dumate/glm-53-flash', provider: 'dumate', cfg, now });
  const a = r.allows({ tier: 'dumate/deepseek-v41-flash', provider: 'dumate', cfg, now });
  assert.equal(a.ok, false);
  assert.equal(a.usedTier, 2);
  assert.equal(a.usedProv, 6);
  assert.ok(a.waitMs > 0 && a.waitMs <= 60_000, `waitMs 应在 (0,60000]，实得 ${a.waitMs}`);
  // 同厂另一档还有档级额度，但厂级满 → 仍拦下
  const b = r.allows({ tier: 'dumate/glm-53-flash', provider: 'dumate', cfg, now });
  assert.equal(b.ok, false);
  // 不同厂不受影响
  const c = r.allows({ tier: 'zhipu/glm-4.7-flash', provider: 'zhipu', cfg, now });
  assert.equal(c.ok, true);
});

await check('tighten：撞 429 把厂级压到 1/4，冷却后恢复', () => {
  const now = 1_800_000;
  const r = M.createChainRateLimiter(() => now);
  assert.equal(r.tighten({ provider: 'dumate', cfg, now, ms: 1_800_000 }), true);
  assert.equal(r.tighten({ provider: 'dumate', cfg, now, ms: 1_800_000 }), false); // 惩罚期内不重复罚
  const hit = r.allows({ tier: 'dumate/deepseek-v41-flash', provider: 'dumate', cfg, now });
  assert.equal(hit.provLimit, 1, `收紧后厂级应为 max(1, floor(6/4))=1，实得 ${hit.provLimit}`);
  const later = now + 1_800_001;
  const back = r.allows({ tier: 'dumate/deepseek-v41-flash', provider: 'dumate', cfg, now: later });
  assert.equal(back.provLimit, 6, `冷却后应恢复 6，实得 ${back.provLimit}`);
});

await check('snapshot：给控制台的 tier/provider 频率视图', () => {
  const now = 1_800_000;
  const r = M.createChainRateLimiter(() => now);
  r.record({ tier: 'dumate/deepseek-v41-flash', provider: 'dumate', cfg, now });
  const s = r.snapshot({ cfg, now });
  assert.equal(s.ok, true);
  assert.ok(s.tiers.some((t) => t.tier === 'dumate/deepseek-v41-flash' && t.limit === 2 && t.inUse === 1));
  assert.ok(s.providers.some((p) => p.provider === 'dumate' && p.limit === 6 && p.inUse === 1));
});

await check('桥接接线：选档避开频率满档 + 投递前记账 + 撞 429 收紧', () => {
  const modelSel = BRIDGE.indexOf('function resolveSessionModel(key)');
  // 用「带实参的调用形式」定位，否则 indexOf 命中的是函数定义（老坑）。
  const rateSkip = BRIDGE.indexOf('avoidRateLimitedTier(key, chain, gated)');
  const satSkip = BRIDGE.indexOf('const gated = avoidSaturatedTier(key, chain, index);');
  // 2026-12-15：生产里的记账调用是 recordChainRequest(tierForRate, String(pickedForRate.provider))，
  // 不是模板字符串形式，旧的 'recordChainRequest(`' 永远匹配不到（rec=-1 → 误报「记账不在投递前」）。
  // 也不能用裸 'recordChainRequest('：那会先命中函数定义行（老坑）。用 negative lookbehind 排掉定义。
  const rec = BRIDGE.search(/(?<!function )recordChainRequest\(/);
  const prompt = BRIDGE.indexOf('accepted = await api.sessions.prompt({ sessionId, mode: \'queue\', content })', rec);
  const tighten = BRIDGE.indexOf('tightenChainRate(tier, why);');
  assert.ok(modelSel > 0 && satSkip > modelSel && rateSkip > satSkip,
    `选档顺序应为 resolveSessionModel → avoidSaturatedTier → avoidRateLimitedTier，实得 ${modelSel}/${satSkip}/${rateSkip}`);
  assert.ok(prompt > 0 && rec > 0 && rec < prompt,
    `记账(${rec}) 必须在 prompt 投递(${prompt}) 前`);
  assert.ok(tighten > 0, '撞 429 收紧的调用点缺失');
  // 2026-12-15：model-health 端点搬进 console-routes-model-chain.js（第 45 刀），
  // 频率视图挂在那里（rate: deps.chainRate.snapshot()），bridge.js 里已无此串。
  assert.ok(MODEL_CHAIN_SRC.includes('chainRate.snapshot('), 'model-health 未挂频率视图');
  assert.ok(CFG.includes('"tierRpm"') && CFG.includes('"providerRpm"'), 'config 缺少频率配置块');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
