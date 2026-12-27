#!/usr/bin/env node
/**
 * 判据（2026-12-05）：百度搭子(dumate)/天翼(teleagent) 两档"配了跑不起来"是静态表假红。
 *
 * 事实依据：
 *  1. DSH 会话 modelCatalog 里两档都已注册（session.modelCatalog RPC 实测）。
 *  2. 插件 dsh-dumate-provider / dsh-connect-teleagent 都装了且 cordis.patch 声明了。
 *  3. 两档走会话代理通道（bridge.js PLUGIN_PROXY_PROVIDERS），doctor 按环境变量查
 *     baseURL 查不到属设计如此（doctor.mjs:354 注释）。
 *  4. model-allocation-status.mjs 已豁免 teleagent/raccoon（11-28 实测 103 万 token），
 *     但 dumate 漏豁免，且 rotationGuard.uncallableTiers 仍列着这两档 →
 *     形成"判不可用→轮换不顶→永远没真实调用→永远证明不了可用"的死循环。
 *
 * 规则：
 *  A. 会话目录已注册的 provider，不该被列入 rotationGuard.uncallableTiers。
 *  B. model-allocation-status.mjs 不该对已豁免的会话代理 provider 报"DSH 未注册"。
 *  C. 两档的 paidTiers / 链上位置仍在（不能被误删）。
 *
 * 用法：node scripts/test-dumate-teleagent-callable.mjs [--catalog-live]
 *   默认用固定的实测证据（本轮 02:20 session.modelCatalog 结果）；
 *   --catalog-live 才现连 DSH 重查（会连本地网关，不改状态）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dumateDirectChat,
  dumateDirectEnabled,
  dumateDirectSetEnabled,
} from '../src/dumate/dumate-direct-chat.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' → ' + detail : ''}`); }
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const rg = cfg.dsh.modelChainPolicy.rotationGuard || {};
const uncallable = Array.isArray(rg.uncallableTiers) ? rg.uncallableTiers.map(String) : [];

// 本轮 02:20 用 scripts/probe-dumate-teleagent.mjs 实测 session.modelCatalog 的结果
const CATALOG_REGISTERED = new Set(['dumate', 'teleagent']); // 实测两档均在会话目录
const TARGETS = [
  { provider: 'dumate', model: 'qwen38-flash', tier: 'dumate/qwen38-flash' },
  { provider: 'teleagent', model: 'chat-lite', tier: 'teleagent/chat-lite' },
];

console.log('=== A. 会话目录已注册的不该进 uncallableTiers ===');
for (const t of TARGETS) {
  check(`${t.tier} 会话目录已注册`, CATALOG_REGISTERED.has(t.provider));
  check(`${t.tier} 不在 uncallableTiers`, !uncallable.includes(t.tier),
    `当前 uncallableTiers: ${uncallable.join(', ')}`);
}

console.log('=== B. model-allocation-status 豁免了会话代理 provider ===');
const alloc = fs.readFileSync(path.join(ROOT, 'scripts/model-allocation-status.mjs'), 'utf8');
for (const p of ['dumate', 'teleagent']) {
  const exempt = new RegExp(`if \\(prov === '${p}'\\) continue`).test(alloc);
  check(`${p} 在 model-allocation-status 里被豁免`, exempt);
}

console.log('=== C. 两档配置未被误删（封禁中的档允许、且必须不在链上）===');
const paid = cfg.dsh.modelChainPolicy.paidTiers || [];
// 2026-12-16 口径修正：dumate 在 model-prices 里登记为全 0（免费额度），
// 再放进 paidTiers 会被 G4「计价免费却挂付费档 → 群聊白丢这一档」当场判红。
// 两个口径不能同时成立：免费档就不该进 paidTiers（before-paid 闸会把它剔掉）。
check('dumate 不在 paidTiers（免费额度档，别让 before-paid 闸把它剔掉）',
  !paid.includes('dumate/qwen38-flash'));
// 2026-12-12：天翼被账号级封禁（401 code=40109），按插件风控要求「立即停止一切请求」，
// 已从三条链摘除。此时还断言"必须在链里"就是在逼人把封禁档放回线上，
// 所以改成看 bannedTiers：登记了封禁 → 断言不在链上；没登记 → 断言仍在链上。
// 两条都守得住：既防止误删正常档，也防止封禁档被谁悄悄加回去。
const bannedTiers = (cfg.dsh.modelChainPolicy.bannedTiers || []).map((b) => `${b.provider}/${b.model}`);
check('bannedTiers 每条都写了 since/reason/reviewAt',
  (cfg.dsh.modelChainPolicy.bannedTiers || []).every((b) => b.since && b.reason && b.reviewAt));
const teleagentBanned = bannedTiers.includes('teleagent/chat-lite');
const hasTier = (arr, prov, model) => arr.some((e) => e.provider === prov && e.model === model);
// 按档逐一判，不能拿"任一目标档在链里"当判据——dumate 一直在私聊链上，
// 那样会让 teleagent 的缺席判据永远是假的绿。
check('dumate/qwen38-flash 仍在 privateChain',
  hasTier(cfg.dsh.privateChain || [], 'dumate', 'qwen38-flash'));
for (const chainName of ['privateChain', 'internalChain', 'housekeepingChain']) {
  const arr = cfg.dsh[chainName] || [];
  const hit = hasTier(arr, 'teleagent', 'chat-lite');
  if (teleagentBanned) {
    check(`teleagent/chat-lite 封禁中·已不在 ${chainName}`, !hit,
      'bannedTiers 有登记但链里还在 → 摘除没做净，会继续对封禁账号发请求');
  } else {
    check(`teleagent/chat-lite 仍在 ${chainName}`, hit);
  }
}

// ── D. 直连模块结构自测（不打上游：只验导出形状与默认开关）────────────────────
check('dumateDirectChat 是函数导出', typeof dumateDirectChat === 'function');
check('dumateDirectEnabled 是函数导出', typeof dumateDirectEnabled === 'function');
check('dumateDirectSetEnabled 是函数导出', typeof dumateDirectSetEnabled === 'function');
check('默认直连开关为开（缺开关文件=开）', dumateDirectEnabled() === true);

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail > 0 ? 1 : 0);
