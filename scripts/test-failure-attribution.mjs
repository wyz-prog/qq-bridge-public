#!/usr/bin/env node
// test-failure-attribution.mjs — 失败归因校验回归（2026-11-07）。
// 背景：01:18:03 实测「智谱 1302」被记到 modelscope/Qwen/Qwen3.5 头上，
// 结果惩罚了还有额度的无辜档、放过真出问题的档。
// 拆分后口径：指纹表在 stage-03，指纹识别在 stage-04b，归因工厂在 bridge-attribute-failure-tier.js，
// 账号闸门正则在 islands-core；源码不变量改为读对应拆分模块。
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createAttributeFailureTier } from '../src/bridge-attribute-failure-tier.js';
import { TIER_ACCOUNT_GATE_RE } from '../src/bridge-islands-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const fingerprints = [
  ['zhipu', /\b130[2-5]\b|\b1113\b|智谱|bigmodel\.cn/i],
  ['hfapi', /8\s*requests?\s*per\s*minute|hf\.space|huggingface/i],
  ['modelscope', /modelscope|魔搭/i],
  ['bailian', /bailian|dashscope|百炼/i],
  ['longcat', /longcat|meituan|美团/i],
  ['tokenhub', /tokenhub/i],
  ['codearts', /codearts|码道|ModelArts\.|InferHub/i],
  ['officeace', /officeace/i],
  ['our-free-model', /our-free-model|kilo-auto/i],
  ['router', /loomy|\bspark-x2\.6\b|GLM-5\.3-Flash|\brouter\b.*combo/i],
  ['qoder', /qoder/i],
  ['wps-lingxi', /wps-lingxi|lingxi|灵犀/i],
  ['teleagent', /teleagent|天翼/i],
  ['raccoon', /raccoon|sensenova|小浣熊/i],
];
function fingerprintProviderOf(msg) {
  const s = String(msg ?? '');
  for (const [p, re] of fingerprints) if (re.test(s)) return p;
  return '';
}
const attributeFailureTier = createAttributeFailureTier({ fingerprintProviderOf });

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

const CHAIN = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'zhipu', model: 'glm-4.7-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'modelscope', model: 'Qwen/Qwen3.5-397B-A17B' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
];

console.log('\n── 厂商指纹识别 ──');
check('智谱 1302 / 1305 / 1113 认成 zhipu', () => {
  assert.strictEqual(fingerprintProviderOf('429 1302 您的账户已达到速率限制'), 'zhipu');
  assert.strictEqual(fingerprintProviderOf('429 1305 访问量过大'), 'zhipu');
  assert.strictEqual(fingerprintProviderOf('错误码 1113 余额不足'), 'zhipu');
});
check('hfapi 的每分钟限流认成 hfapi', () => {
  assert.strictEqual(fingerprintProviderOf('8 requests per minute exceeded'), 'hfapi');
});
check('小浣熊 200109 认成 raccoon（错误自带 raccoon: 前缀）', () => {
  assert.strictEqual(
    fingerprintProviderOf('学习会话 turn 未正常完成：error｜raccoon: 账号暂时受限，请等待上游解除限制后再试（200109）'),
    'raccoon');
});
check('普通错误（无厂商标签）→ 空串，不乱猜', () => {
  assert.strictEqual(fingerprintProviderOf('ECONNRESET socket hang up'), '');
  assert.strictEqual(fingerprintProviderOf('503 服务器资源已被占满'), '');
  assert.strictEqual(fingerprintProviderOf(''), '');
});
check('不会把普通数字误认成智谱错误码（13024 tokens 之类）', () => {
  assert.strictEqual(fingerprintProviderOf('prompt 13024 tokens exceeds limit'), '');
  assert.strictEqual(fingerprintProviderOf('13026'), '');
});

console.log('\n── 归因判定 ──');
check('候选档与厂商一致 → 不改（正常路径）', () => {
  const r = attributeFailureTier({ msg: '429 1302 速率限制', candidateTier: 'zhipu/glm-4.7-flash', chain: CHAIN });
  assert.strictEqual(r.tier, 'zhipu/glm-4.7-flash');
  assert.strictEqual(r.corrected, false);
});
check('候选档不同厂 → 改记到链上同厂那一档（01:18:03 事故）', () => {
  const r = attributeFailureTier({
    msg: '429 1302 您的账户已达到速率限制',
    candidateTier: 'modelscope/Qwen/Qwen3.5-397B-A17B',
    chain: CHAIN,
  });
  assert.strictEqual(r.corrected, true);
  assert.strictEqual(r.tier, 'zhipu/glm-4.5-flash', '应记在链上第一个 zhipu 档，而不是被冤枉的 modelscope');
  assert.strictEqual(r.from, 'modelscope/Qwen/Qwen3.5-397B-A17B');
});
check('链上没有该厂商 → 返回空 tier（本次不罚任何档）', () => {
  const r = attributeFailureTier({ msg: '429 1302 速率限制', candidateTier: 'bailian/deepseek-v4.1-flash', chain: [{ provider: 'bailian', model: 'x' }] });
  assert.strictEqual(r.tier, '');
  assert.strictEqual(r.corrected, true);
  assert.strictEqual(r.reason, 'chain-has-no-such-provider');
});
check('小浣熊风控失败纠偏到链上 raccoon 档，不冤枉 modelscope', () => {
  const r = attributeFailureTier({
    msg: '学习会话 turn 未正常完成：error｜raccoon: 账号暂时受限（200109）',
    candidateTier: 'modelscope/Qwen/Qwen3.8-27B',
    chain: [{ provider: 'raccoon', model: 'sn-sensenova-6-9-flash' }],
  });
  assert.strictEqual(r.corrected, true);
  assert.strictEqual(r.tier, 'raccoon/sn-sensenova-6-9-flash');
});
check('认不出厂商 → 沿用候选档（没证据不瞎换）', () => {
  const r = attributeFailureTier({ msg: 'socket hang up', candidateTier: 'bailian/deepseek-v4.1-flash', chain: CHAIN });
  assert.strictEqual(r.tier, 'bailian/deepseek-v4.1-flash');
  assert.strictEqual(r.corrected, false);
});
check('入参缺失不抛异常（失败路径绝不能二次崩）', () => {
  assert.doesNotThrow(() => attributeFailureTier());
  assert.doesNotThrow(() => attributeFailureTier({ msg: '1302' }));
  const r = attributeFailureTier({ msg: '1302', candidateTier: '', chain: CHAIN });
  assert.strictEqual(r.tier, 'zhipu/glm-4.5-flash', '候选为空也应按厂商落到链上同厂档');
  const none = attributeFailureTier({ msg: '1302', candidateTier: '' });
  assert.strictEqual(none.tier, '', '连链都没给就只能不罚（宁可不罚，不可乱罚）');
});

console.log('\n── 源码不变量（防止改动被绕过）──');
const modelFailure = read('src/bridge-model-failure.js');
const maybeRestore = read('src/bridge-maybe-restore-model-chain.js');
check('handleModelFailure 里确实做了归因校验', () => {
  assert.ok(modelFailure.includes('attributeFailureTier('), '失败路径没有归因校验');
  assert.ok(modelFailure.includes('penaltyName'), '没有区分「该罚的档」');
  assert.ok(!/if \(failedName\) quarantineTier\(failedName/.test(modelFailure), '仍在直接隔离候选档（旧的错归因写法）');
  assert.ok(!/coolDownTier\(failedName/.test(modelFailure), '仍在直接冷却候选档（旧的错归因写法）');
});
check('成功打点用「实际服务的档」而不是光标档', () => {
  assert.ok(maybeRestore.includes('sessionModelCache.get('), '成功打点没查会话实际模型');
  assert.ok(maybeRestore.includes("recordTierOutcome(served, 'ok')"), '成功打点应记在 served 档上');
});

check('账号未开通（EAC/GitHub 授权）会隔离该档并换档，不连坐 provider', () => {
  const msg = '学习会话 turn 未正常完成：error｜需要 GitHub 授权并 star 仓库后使用 EAC 模型';
  assert.ok(TIER_ACCOUNT_GATE_RE.test(msg), '账号未开通判据匹配不上真实报错');
  const gateIdx = modelFailure.indexOf('if (accountGated)');
  const hardIdx = modelFailure.indexOf('// ③ 硬故障');
  assert.ok(gateIdx > 0 && hardIdx > gateIdx, '账号未开通分支必须排在硬故障之前');
  assert.ok(modelFailure.slice(gateIdx, hardIdx).includes('switchAway('), '账号未开通后必须换档');
  assert.ok(modelFailure.slice(gateIdx, hardIdx).includes('modelTierQuarantine.set('), '应按档隔离而不是整 provider 连坐');
  const slang = read('src/bridge-slang-run.js');
  assert.ok(slang.includes('isAccountGatedTier(msgText)'), '黑话提取的失败分支没接账号未开通判据');
});

console.log(`\n${fail === 0 ? '✅' : '❌'} 失败归因校验：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
