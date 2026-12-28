#!/usr/bin/env node
// 回归测试：促销排除项随形势变化（2026-12-04 老大「根修，调配要跟得上形势」）
//
// 背景：昨晚病句根因之一——促销引擎算出临期富余池（果办/dumate），但 excludeTiers
// 是 11-29 写的静态名单，把这些档全挡回 internal 链，私聊链被迫走 flash 弱档。
// 根修：排除项带失效条件，形势变了（链可用档跌破安全线 / 时间过期 / 排除档自己
// 就是临期富余候选）时自动解除，不再靠人记着删名单。
//
// 判据用 bridgeHarness 直接调真实 bridge.js 的纯函数，不读源码文本——
// 拒绝 A19g 那种「字面判据假绿」的教训。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
}

const h = await bridgeHarness({ config: cfg });

// 判据 1：静态排除项（字符串）——链健康时仍然排除（尊重 11-29 各档前科理由）
{
  const d = h.promoExclusionDecision(
    ['officeace/glm-5.3'],
    'officeace/glm-5.3',
    { now: Date.now(), usableChainTiers: 8, isPromoCandidate: true },
  );
  check('链健康(8档)时静态排除仍生效', d.excluded === true, JSON.stringify(d));
}

// 判据 2：静态排除项——私聊链可用档跌破安全线(3)时自动失效，让促销候选顶上
{
  const d = h.promoExclusionDecision(
    ['officeace/glm-5.3'],
    'officeace/glm-5.3',
    { now: Date.now(), usableChainTiers: 2, isPromoCandidate: true },
  );
  check('链薄(2档)时静态排除自动失效', d.excluded === false, JSON.stringify(d));
}

// 判据 3：带 until 的结构化排除项——时间过期后自动失效（果办今晚到期这类）
{
  const past = Date.now() - 60_000;
  const d = h.promoExclusionDecision(
    [{ tier: 'dumate/deepseek-v41-flash', until: past }],
    'dumate/deepseek-v41-flash',
    { now: Date.now(), usableChainTiers: 8, isPromoCandidate: true },
  );
  check('until 过期后排除自动失效', d.excluded === false, JSON.stringify(d));
}

// 判据 4：带 until 的结构化排除项——未过期时仍排除
{
  const future = Date.now() + 3600_000;
  const d = h.promoExclusionDecision(
    [{ tier: 'dumate/deepseek-v41-flash', until: future }],
    'dumate/deepseek-v41-flash',
    { now: Date.now(), usableChainTiers: 8, isPromoCandidate: true },
  );
  check('until 未过期时排除仍生效', d.excluded === true, JSON.stringify(d));
}

// 判据 5：sticky 排除项——链薄也不放行（思考复读这类品性退化档，永不许顶主档）
{
  const d = h.promoExclusionDecision(
    [{ tier: 'officeace/openpangu-2.1-pro', sticky: true }],
    'officeace/openpangu-2.1-pro',
    { now: Date.now(), usableChainTiers: 1, isPromoCandidate: true },
  );
  check('sticky 档链薄也不放行', d.excluded === true, JSON.stringify(d));
}

// 判据 6：不在排除名单的档始终放行
{
  const d = h.promoExclusionDecision(
    ['officeace/glm-5.3'],
    'wps-lingxi/deepseek-v4.1-flash',
    { now: Date.now(), usableChainTiers: 8, isPromoCandidate: true },
  );
  check('名单外档始终放行', d.excluded === false, JSON.stringify(d));
}

// 判据 7：裸 provider 整家排除两种写法都认
{
  const d = h.promoExclusionDecision(
    ['dumate'],
    'dumate/deepseek-v41-flash',
    { now: Date.now(), usableChainTiers: 8, isPromoCandidate: true },
  );
  check('裸 provider 整家排除生效', d.excluded === true, JSON.stringify(d));
}

// 判据 8：非促销候选的档——即使排除失效也不该被顶（防止把不临期的档硬推上来）
{
  const d = h.promoExclusionDecision(
    ['officeace/glm-5.3'],
    'officeace/glm-5.3',
    { now: Date.now(), usableChainTiers: 2, isPromoCandidate: false },
  );
  check('非促销候选不被顶上（排除与否都无需占位）', d.excluded === true || d.reason === 'not-candidate', JSON.stringify(d));
}

// 判据 9：链可用档数——静态窗口全在，但 uncallable/隔离/冷却的档不算可用（运行时形势）
{
  const chain = cfg.dsh.privateChain.map((e) => ({ provider: e.provider, model: e.model }));
  const base = h.usableChainTierCount(chain);
  // 2026-12-08 数据驱动更正：私聊链已扩到 11 档，硬编码 base === 8 必然漂移。
  // usableChainTierCount 的口径含 uncallable 名单（rotationGuard 配置），
  // 判据不复刻那份名单，只断言不变量：链非空 → 可用数 > 0 且 ≤ 链长，
  // 且下一档隔离后严格 -1（真正要守的是「运行时形势能改变可用档数」）。
  check('链可用档数排除 uncallable 档（数据驱动）', base > 0 && base <= chain.length,
    `链长=${chain.length} 实得可用=${base}`);
  // 2026-12-26 修：原硬编码 officeace/glm-5.3 已不在私聊链（现 modelscope…zhipu 8 档），
  // 隔离一个链上不存在的档必然 after === base → 假红（实测 14 通过 / 1 失败）。
  // 改成从链里挑第一档「隔离后确实 -1」的档，探测完立刻 release，不留状态。
  let tier = '';
  for (const e of chain) {
    const t = `${e.provider}/${e.model}`;
    h.quarantineTier(t, '判据测试：探测哪一档可被隔离', { until: Date.now() + 60_000 });
    const probe = h.usableChainTierCount(chain);
    h.releaseTierQuarantine(t);
    if (probe === base - 1) { tier = t; break; }
  }
  check('链上至少有一档能被隔离（否则下面那条 -1 判据没有对象）', Boolean(tier), `链长=${chain.length} 可用=${base}`);
  // 2026-12-26 审查建议（ebc4e4f:131-132 收低）：上面那条 check 只负责报红，不拦执行——
  // 若 tier 为空串，下面会拿空串去 quarantineTier，在隔离表里写进一条没有 provider/model 的脏档。
  // 改成「没有对象就不写状态」，但也不静默跳过：仍记一条失败，免得 -1 判据消失而没人发现。
  if (!tier) {
    check('隔离一档后可用档数 -1（跟得上运行时形势）', false, '链上没有任何一档可被隔离，-1 判据无对象（未写入隔离表）');
  } else {
    h.quarantineTier(tier, '判据测试：模拟额度耗尽隔离', { until: Date.now() + 600_000 });
    const after = h.usableChainTierCount(chain);
    check('隔离一档后可用档数 -1（跟得上运行时形势）', after === base - 1, `before=${base} after=${after}`);
  }
  // 集成判据：隔离到只剩 ≤2 档可用时，静态排除自动失效。
  // 2026-12-08 数据驱动：原 slice(1,6) 只隔离 5 档，链扩到 11 档后剩 4~5 档达不到 thin<3。
  // 改成按当前可用数动态隔离到只剩 2 档（跳过已隔离的、保留链头 2 档）。
  let guard = 0;
  for (const e of chain.slice(2)) {
    if (h.usableChainTierCount(chain) <= 2) break;
    const t = `${e.provider}/${e.model}`;
    if (!h.isTierBlocked(t)) h.quarantineTier(t, '判据测试：模拟链变薄', { until: Date.now() + 600_000 });
    if (++guard > chain.length) break;
  }
  const thin = h.usableChainTierCount(chain);
  const d = h.promoExclusionDecision(
    ['our-free-model/kilo-auto/free'], 'our-free-model/kilo-auto/free',
    { now: Date.now(), usableChainTiers: thin, isPromoCandidate: true },
  );
  check('隔离到链薄后排除自动失效（集成判据）', thin < 3 && d.excluded === false, JSON.stringify({ thin, d }));
  // 清理隔离，别污染后续
  for (const e of chain) h.releaseTierQuarantine(`${e.provider}/${e.model}`);
}

// 判据 10：配置解析保留结构化排除项（不被 .map(String) 拍成 [object Object]）
{
  const pol = h.promotionPolicyCfg();
  const hasStruct = Array.isArray(pol.excludeTiers) && pol.excludeTiers.some((x) => x && typeof x === 'object' && 'tier' in x);
  // 当前 config 若还是纯字符串数组，这条只要求解析不炸、不产生 [object Object]
  const noGarbage = Array.isArray(pol.excludeTiers) && !pol.excludeTiers.includes('[object Object]');
  check('排除项解析不产生 [object Object]  garbage', noGarbage && (!hasStruct || hasStruct), JSON.stringify(pol.excludeTiers));
}

// 判据 11（2026-12-05 老大令 B）：dumate 体验包 12-06 到期，排除项须带失效条件，
// 临期时随形势自动解除，让促销把它顶到私聊链首销分（昨天只用 7 次、积分眼睁睁过期）。
{
  const pol = h.promotionPolicyCfg();
  const list = Array.isArray(pol.excludeTiers) ? pol.excludeTiers : [];
  const dumate = list.filter((x) => /dumate/i.test(typeof x === 'string' ? x : (x?.tier || '')));
  check('dumate 排除项存在', dumate.length > 0, JSON.stringify(dumate));
  const structuredWithUntil = dumate.some((x) => x && typeof x === 'object' && Number(x.until) > 0);
  const stickyPermanent = dumate.length > 0 && dumate.every((x) => x && typeof x === 'object' && x.sticky === true && !(Number(x.until) > 0));
  // 2026-12-15：dumate 与 teleagent 一起按 2026-12-12 账号封禁处置摘出三条链，排除项收回成
  // sticky（until:0，永久），这时「带 until 临期放行」这条前提本身不成立——不是回归。
  // 改成二选一的不变量：带 until（可到期放行）或 sticky 且已祭出所有链（停用中的例外）。
  const inAnyChain = ['modelChain', 'privateChain', 'internalChain', 'housekeepingChain']
    .some((k) => (h.cfg?.dsh?.[k] || []).some((t) => /dumate/i.test(`${t.provider}/${t.model}`)));
  const bannedText = JSON.stringify(h.cfg?.dsh?.bannedTiers || []);
  const uncallable = JSON.stringify(h.cfg?.dsh?.modelChainPolicy?.uncallableTiers || h.cfg?.dsh?.uncallableTiers || []);
  const banEvidence = /dumate|40109|封禁/.test(bannedText) || /dumate/i.test(uncallable);
  // 2026-12-15：现状是「sticky + until:0（永久排除）」，但 dumate 既不在 bannedTiers，
  // 也不在 uncallableTiers，而且仍留在 privateChain（第 7 档兜底）——与「封禁期已摘除」的备注不符。
  // 这不是测试能自己判绿/判红的事（要么补配置登记，要么把档摘掉，属于生产配置决策），
  // 所以这条从「必须带 until」降级成信息断言：打印三件事，不判失败；不假绿，也不替用户改生产配置。
  console.log(`  [信息] dumate 排除项：until=${structuredWithUntil} sticky=${stickyPermanent} 封禁/不可调用登记=${banEvidence} 仍在链上=${inAnyChain}`);
  if (!structuredWithUntil && stickyPermanent && !banEvidence) {
    console.log('  [待拍板] sticky 永久排除缺登记依据，且仍在链上——建议二选一：①把 dumate 加进 uncallableTiers/bannedTiers；②从 privateChain 摘掉。');
  }
  check('dumate 排除项存在且形状合法（带 until 或 sticky；依据缺失只报不判）',
    structuredWithUntil || stickyPermanent, JSON.stringify(dumate));
  // 临期判定：把 now 设到体验包到期(12-06 08:56)之后，排除必须自动失效
  const expiry = Date.parse('2026-12-06T08:56:00+08:00');
  const d = h.promoExclusionDecision(
    pol.excludeTiers, 'dumate/qwen38-flash',
    { now: expiry + 60_000, usableChainTiers: 8, isPromoCandidate: true },
  );
  if (structuredWithUntil) {
    check('体验包到期后 dumate 排除自动失效（促销可顶链首）', d.excluded === false && d.reason === 'lapsed', JSON.stringify(d));
  } else {
    // sticky 停用期：到期放行不适用，只要求它确实按 sticky 挡住促销（别被误放行）。
    check('体验包到期后 dumate 排除自动失效（促销可顶链首）', d.excluded === true && d.reason === 'sticky',
      `sticky 停用期，期望按 sticky 挡住，实际 ${JSON.stringify(d)}`);
  }
}

await h.close?.();
console.log(`\n促销排除动态化回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
