#!/usr/bin/env node
// 判据（2026-12-06）：杂活链（housekeeping:）纳入临期积分促销。
// 用户「可以加杂活链，但是要看它能不能正常工作」。
//
// 背景：resolveModelChain 与 smartRegulate 的 promoKind 判定只认 group:/private:/internal:，
// 不认 housekeeping: → 即便 config.dsh.promotion.housekeeping 或 autoPromotionPlan.housekeeping
// 有档，杂活链也不会被顶到链首，积分烂在池里。
//
// 判据用 bridgeHarness 调真实 bridge.js 函数（不读源码文本，拒绝字面假绿）：
//  A. promoKindOf('housekeeping:x') === 'housekeeping'（新增纯函数，两处判定共用）
//  B. resolveModelChain('housekeeping:__probe__') 在人工促销窗口内把促销档顶到链首
//  C. resolveModelChain('private:__probe__') 仍正常顶促销档（不回归）
//  D. promoKindOf 对 group/private/internal 保持原值（不回归）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
};

// 2026-12-15：促销样例档改为 modelscope/Qwen/Qwen3.8-27B（原写死 ZhipuAI/GLM-5.2，上游已撤供给）。
// 换档原因（三次踩空）：① dumate 随 2026-12-12 账号封禁处置摘链，用它做样例先被剔除→假红；
// ② ZhipuAI/GLM-5.2 上游 400 has no provider supported，resolveModelChain 会跳过它→假红；
// ③ 样例必须选「不在 excludeTiers、非封禁、窗口已登记、在链上但不在首」的档，Qwen3.8-27B 三条都满足。
// 造一个促销专用 config：人工窗口把魔搭顶到 private 与 housekeeping。
const until = Date.now() + 60 * 60_000;
const promoCfg = JSON.parse(JSON.stringify(base));
promoCfg.dsh.promotion = {
  ...(promoCfg.dsh.promotion || {}),
  private: { until, tiers: ['modelscope/Qwen/Qwen3.8-27B'] },
  housekeeping: { until, tiers: ['modelscope/Qwen/Qwen3.8-27B'] },
};

const h = await bridgeHarness({ config: promoCfg });

console.log('=== A. promoKindOf 认 housekeeping ===');
if (typeof h.promoKindOf === 'function') {
  check("promoKindOf('housekeeping:x') === 'housekeeping'", h.promoKindOf('housekeeping:x') === 'housekeeping', String(h.promoKindOf && h.promoKindOf('housekeeping:x')));
} else {
  check('promoKindOf 已导出', false, 'harness 未暴露 promoKindOf');
}

console.log('=== A2. promotionPolicyCfg().kinds 保留 housekeeping（白名单 filter 第三处）===');
{
  const kinds = h.promotionPolicyCfg().kinds;
  check('kinds 含 housekeeping', Array.isArray(kinds) && kinds.includes('housekeeping'), JSON.stringify(kinds));
}

console.log('=== B. 杂活链促销注入 ===');
try {
  const hk = h.resolveModelChain('housekeeping:__probe__').map((e) => `${e.provider}/${e.model}`);
  check('杂活链首是促销档', hk[0] === 'modelscope/Qwen/Qwen3.8-27B', `实际链首=${hk[0]} 链=${hk.slice(0, 3).join('>')}`);
} catch (e) {
  check('杂活链 resolveModelChain 不抛错', false, String(e?.message ?? e));
}

console.log('=== C. 私聊链促销不回归 ===');
try {
  const pv = h.resolveModelChain('private:__probe__').map((e) => `${e.provider}/${e.model}`);
  check('私聊链首仍是促销档', pv[0] === 'modelscope/Qwen/Qwen3.8-27B', `实际链首=${pv[0]} 链=${pv.slice(0, 3).join('>')}`);
} catch (e) {
  check('私聊链 resolveModelChain 不抛错', false, String(e?.message ?? e));
}

console.log('=== D. promoKindOf 对原有三种 key 不回归 ===');
if (typeof h.promoKindOf === 'function') {
  check("group: → 'group'", h.promoKindOf('group:1129242008') === 'group');
  check("private: → 'private'", h.promoKindOf('private:x') === 'private');
  check("internal: → 'internal'", h.promoKindOf('internal:x') === 'internal');
  check('空 key → 空', !h.promoKindOf(''));
} else {
  check('promoKindOf 可用', false);
}

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail > 0 ? 1 : 0);
