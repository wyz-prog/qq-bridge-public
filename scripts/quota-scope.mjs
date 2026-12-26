#!/usr/bin/env node
// 额度作用域策略体检（2026-12-01 老大令「不同模型档位采取不同策略」）
//
// 为什么要这个脚本：策略表写在 src/quota-scope-policy.js，光读注释看不出「某个具体报错
// 落在哪个作用域、会不会封整家」。11-30 就是靠人肉推演推错的（以为魔塔是整厂日墙，
// 实际是单模型 403 被误判成账号级）。这里把规则跑一遍，给结论。
//
// 用法：
//   node scripts/quota-scope.mjs             # 打印链上各 provider 的作用域 + 当前隔离状态
//   node scripts/quota-scope.mjs --check     # 跑断言（回归用）
//   node scripts/quota-scope.mjs --explain "模型名" "报错原文"   # 问「这条报错会封厂吗」
//
// 纯只读：不写任何状态文件、不发请求。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  QUOTA_SCOPE_TABLE, ACCOUNT_LEVEL_RE, ACCOUNT_LEVEL_STRICT_RE, DAILY_HARD_RE,
  scopeOf, resolveQuarantineScope, isRateOnlyFailure,
} from '../src/quota-scope-policy.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const pol = (cfg.dsh && cfg.dsh.modelChainPolicy) || {};
const policy = pol.quotaScopePolicy || {};
const protectedProviders = new Set((pol.protectedProviders && pol.protectedProviders.length ? pol.protectedProviders : []).map(String));
const accountLevelProviders = new Set((pol.accountLevelProviders && pol.accountLevelProviders.length ? pol.accountLevelProviders : ['bailian']).map(String));

// 与 bridge.js 同名的模型级故障判定（bridge 里在函数作用域内定义，这里按同值复刻；
// 若哪天改动，--check 的用例会先炸，不会静默漂移）。
const MODEL_SCOPED_QUOTA_RE = /paid_pool_insufficient|model_not_found|is not available on this endpoint|no provider supported|model.?not.?(found|available)|模型不存在|不支持该模型/i;

const judge = (tier, why, opts = {}) => resolveQuarantineScope({
  tier,
  provider: String(tier || '').split('/')[0],
  why,
  opts,
  policy,
  protectedProviders,
  accountLevelProviders,
  isRateOnly: isRateOnlyFailure,
  isModelScoped: (s) => MODEL_SCOPED_QUOTA_RE.test(String(s || '')),
});

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);

// ── --explain ──────────────────────────────────────────────────────────────
if (flag('--explain')) {
  const i = argv.indexOf('--explain');
  const tier = argv[i + 1] || '';
  const why = argv.slice(i + 2).join(' ') || '';
  const v = judge(tier, why);
  console.log(`档位: ${tier}`);
  console.log(`报错: ${why.slice(0, 120)}`);
  console.log(`作用域: ${v.scope}（${v.by}）`);
  console.log(`动作: ${v.promote ? `封整家 ${v.provider}（同厂所有档一起停）` : '只封这一档，同厂其它档照常可用'}`);
  process.exit(0);
}

// ── --check ────────────────────────────────────────────────────────────────
if (flag('--check')) {
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail) => {
    if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
  };
  const cases = [
    // [期望是否封厂, 档位, 报错]
    [false, 'modelscope/ZhipuAI/GLM-5.2', 'HTTP 403 Forbidden: model quota exceeded today', '魔塔单模型 403 → 只封档'],
    [false, 'modelscope/ZhipuAI/GLM-5.2', '429 Too Many Requests', '魔塔 429 限流 → 只封档'],
    [false, 'modelscope/ZhipuAI/GLM-5.2', 'You exceeded your current quota, please check your plan', '魔塔模型级额度文案 → 只封档'],
    [true, 'modelscope/ZhipuAI/GLM-5.2', '账号总池额度已用尽', '魔塔总池耗尽 → 封厂'],
    [true, 'modelscope/Qwen/Qwen3.5-397B-A17B', 'insufficient_quota: balance not enough', '魔塔欠费 → 封厂'],
    [true, 'modelscope/Qwen/Qwen3.5-397B-A17B', 'invalid api key', '魔塔密钥失效 → 封厂'],
    [false, 'zhipu/glm-4.7-flash', '{"code":"1305","message":"该模型当前访问量过大，请您稍后再试"}', '智谱 1305 → 不封厂'],
    [false, 'zhipu/glm-4.7-flash', '{"code":"1302","message":"您当前并发数过高"}', '智谱 1302 账号限速 → 不封厂'],
    [true, 'zhipu/glm-4.7-flash', '{"code":"1113","message":"余额不足"}', '智谱欠费 → 封厂'],
    [true, 'teleai/xing4.1-preview', 'HTTP 403 quota exceeded', '天翼额度 403 → 12-02 新口径：共享额度按厂家算，封厂'],
    [true, 'teleai/xing4.1-preview', 'invalid api key', '天翼密钥失效 → 12-02 新口径：按厂家算，封厂'],
    [true, 'qoder/qfmodel', '{"code":110,"message":"Billing daily count exceeded"}', 'qoder 日计数硬墙 → 封厂'],
    [false, 'qoder/qfmodel', '429 rate limit', 'qoder 纯限流 → 不封厂'],
    [true, 'officeace/glm-5.3', 'insufficient_quota', '果办积分耗尽 → 封厂'],
    [true, 'dumate/deepseek-v41-flash', 'HTTP 403 Forbidden', '百度搭子积分按账号 → 封厂'],
    [false, 'hfapi/hy3', '余额不足', 'hfapi 铁律 → 永不封厂'],
    [true, 'router/loomy-glm', 'HTTP 403', '未声明 provider 沿用旧行为 → 封厂'],
  ];
  for (const [expect, tier, why, name] of cases) {
    const v = judge(tier, why);
    check(name, v.promote === expect, `实际 ${v.promote}（${v.scope}/${v.by}）`);
  }
  // config 覆盖生效：把 modelscope 临时改成 account，403 应升级封厂
  const overridePolicy = { ...policy, modelscope: { scope: 'account' } };
  const ov = resolveQuarantineScope({
    tier: 'modelscope/ZhipuAI/GLM-5.2', provider: 'modelscope', why: 'HTTP 403', policy: overridePolicy,
    protectedProviders, accountLevelProviders, isRateOnly: isRateOnlyFailure,
    isModelScoped: (s) => MODEL_SCOPED_QUOTA_RE.test(String(s || '')),
  });
  check('config 覆盖 scope=account 时 403 会封厂', ov.promote === true, `实际 ${ov.promote}`);
  // 纯限流优先于显式 accountLevel（保持旧行为）
  const ro = judge('qoder/qfmodel', '429 rate limit', { accountLevel: true });
  check('纯限流优先于显式 accountLevel', ro.promote === false, `实际 ${ro.promote}`);
  // 模型级故障文案不连坐
  const ms = judge('officeace/glm-5.3', 'model_not_found');
  check('模型下线文案不连坐', ms.promote === false, `实际 ${ms.promote}`);

  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}

// ── 默认：打印现状 ──────────────────────────────────────────────────────────
const statePath = path.join(ROOT, 'state', 'model-chain-state.json');
let q = {};
let pq = {};
try {
  const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  q = st.quarantine || {};
  pq = st.providerQuarantine || {};
} catch { /* 状态文件缺失时只打表 */ }

const chains = ['modelChain', 'privateChain', 'internalChain', 'housekeepingChain', 'visionChain'];
const tiers = new Set();
for (const k of chains) for (const x of (cfg.dsh[k] || [])) tiers.add(`${x.provider}/${x.model}`);

const rows = [...tiers].sort().map((tier) => {
  const provider = tier.split('/')[0];
  const s = scopeOf(provider, tier, policy);
  const until = Number(q[tier] || 0);
  const pUntil = Number(pq[provider] || 0);
  const now = Date.now();
  const stateText = until > now ? `档封至 ${new Date(until).toLocaleString('zh-CN')}`
    : (pUntil > now ? `厂封至 ${new Date(pUntil).toLocaleString('zh-CN')}` : '正常');
  return { tier, scope: s.scope, note: s.note, stateText };
});

console.log('作用域说明：model=只封本档 ｜ hybrid=默认只封档、总池/余额才封厂 ｜ account=命中账号级文案封厂');
console.log(`config 覆盖 ${Object.keys(policy).length} 项 ｜ 保护名单 ${[...protectedProviders].join(',')} ｜ 账号级名单 ${[...accountLevelProviders].join(',')}\n`);
for (const r of rows) {
  console.log(`${r.scope.padEnd(8)} ${r.tier.padEnd(42)} ${r.stateText}${r.note ? `  · ${r.note}` : ''}`);
}
const counts = rows.reduce((a, r) => { a[r.scope] = (a[r.scope] || 0) + 1; return a; }, {});
console.log(`\n合计 ${rows.length} 档：${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join('  ')}`);
console.log(`\n可机器判定：DAILY_HARD_RE ${DAILY_HARD_RE.source.slice(0, 40)}… ｜ ACCOUNT_LEVEL_RE 命中 403=${ACCOUNT_LEVEL_RE.test('403')} ｜ ACCOUNT_LEVEL_STRICT_RE 命中 403=${ACCOUNT_LEVEL_STRICT_RE.test('403')}`);
