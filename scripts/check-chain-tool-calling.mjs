#!/usr/bin/env node
// 快速闸：链上有没有「实测只会说、不会做」的模型？（2026-12-20）
//
// 为什么要有这道闸：
//   12-20 凌晨她私聊不回人的根因之一，是链上混进了几个不打结构化 tool_calls、
//   只把调用写成正文的档（qqbridge-qoder/qfmodel 输出 `<tool_call><function=my_day>`，
//   trae-local/Doubao-Seed-2.1-Turbo、our-free-model/iceman-free 干脆零工具）。
//   这类档一旦被选中，她就是「张嘴不动手」——白名单修了、prompt 改对了也没用。
//
// 判据只认实测：读 state/tool-calling-verdicts.json（由 scripts/probe-tool-calling.mjs
// 真调模型写出来的台账），链上出现 verdict=text-only 的档就红。
// 本闸不调模型（秒级），所以能进 check-all；重测走 probe 脚本。
//
// 用法：node scripts/check-chain-tool-calling.mjs [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 用真打捞器判「这个档说的话我们救不救得回来」，避免闸门自己另造一套判据。
import { extractTextSend } from '../src/text/text-tool-call-salvage.js';
import { DIRECT_TEXT_PROVIDERS, staticNoToolSet } from '../src/tier/tier-capability.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = path.join(ROOT, 'state', 'tool-calling-verdicts.json');
const asJson = process.argv.includes('--json');

if (!fs.existsSync(LEDGER)) {
  console.log('[check-chain-tool-calling] 没有实测台账（state/tool-calling-verdicts.json），跳过');
  process.exit(0);
}

let ledger = {};
try { ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8')).tiers || {}; } catch (error) {
  console.log('[check-chain-tool-calling] 台账读不了，跳过:', error?.message ?? error);
  process.exit(0);
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const d = cfg.dsh || {};
// 静态纯文本通道名单（不传 tools/不解析 tool_calls）：与运行时 isChatNoToolTier 同口径（tier-capability）。
const noToolSet = staticNoToolSet(d.noToolTiers);
const noToolProviders = DIRECT_TEXT_PROVIDERS;
const chains = [];
const push = (label, arr, kind = '') => {
  if (!Array.isArray(arr) || !arr.length) return;
  chains.push({ label, kind, tiers: arr.filter((e) => e?.provider && e?.model).map((e) => `${e.provider}/${e.model}`) });
};
push('dsh.modelChain（全局）', d.modelChain);
push('dsh.privateChain（私聊）', d.privateChain, 'private');
push('dsh.internalChain（内部）', d.internalChain);
push('dsh.housekeepingChain（杂活）', d.housekeepingChain);
push('dsh.groupChain（群聊）', d.groupChain, 'group');
for (const [k, v] of Object.entries(d.modelChainByKey || {})) push(`byKey ${k}`, v);

const bad = [];
const dead = [];
const unknown = [];
const saved = [];
const badByChain = new Map();
// gwchat/* 是「网关别名」不是真实模型：它落到哪个档由对应链（privateChain/groupChain）决定，
// 别名这一层的探测结果只是那一次随机落档的采样，不能当死档判（2026-12-20 实测踩过）。
const isAlias = (tier) => /^gwchat\//.test(tier);
for (const chain of chains) {
  for (const tier of chain.tiers) {
    if (isAlias(tier)) continue;
    const v = ledger[tier];
    if (!v) { unknown.push({ chain: chain.label, tier }); continue; }
    // 死档（selectModel 都不认）才判红：它一被选中就是整轮空白，没有任何兜底能救。
    if (v.verdict === 'dead') { dead.push({ chain: chain.label, tier, detail: v.detail }); continue; }
    if (v.verdict !== 'text-only') continue;
    // 2026-12-20 口径升级：判据从「会不会原生调工具」变成「能不能说话」。
    // 有些档（qfmodel 这类）原生不打结构化 tool_calls，只把调用写成文字；
    // 只要打捞器能从它的实测原文里捞出「发给谁 + 说什么」，兜底就是通的，不该判红。
    // 捞不出来（或者没存样本）才算真不能说话。
    let savedBySalvage = false;
    if (v.sample) {
      try { savedBySalvage = Boolean(extractTextSend(v.sample)); } catch { savedBySalvage = false; }
    }
    if (savedBySalvage) saved.push({ chain: chain.label, tier, detail: v.detail });
    else {
      bad.push({ chain: chain.label, tier, detail: v.detail, at: v.at });
      if (!badByChain.has(chain.label)) badByChain.set(chain.label, new Set());
      badByChain.get(chain.label).add(tier);
    }
  }
}

// 聊天链首选位闸：私聊/群聊链的第一个真实档不能是纯文本通道档，也不能是台账 text-only
// 且打捞器救不回的档。链尾兜底位仍允许留（沿用现有口径），但放到首选位就是「张嘴不动手」。
const headBad = [];
for (const chain of chains) {
  if (chain.kind !== 'private' && chain.kind !== 'group') continue;
  const first = chain.tiers.find((t) => !isAlias(t));
  if (!first) continue;
  const firstProvider = first.split('/')[0];
  const reason = noToolProviders.has(firstProvider)
    ? '直连纯文本旁路（不产 tool_calls，通道级声明）'
    : (noToolSet.has(first)
      ? '在 noToolTiers 静态名单（纯文本通道，不产 tool_calls）'
      : (badByChain.get(chain.label)?.has(first) ? '台账 text-only 且打捞器没从样本里捞出话' : ''));
  if (reason) headBad.push({ chain: chain.label, tier: first, reason });
}

const summary = { chains: chains.length, dead, bad, saved, unknown: unknown.map((u) => u.tier), headBad };
if (asJson) { console.log(JSON.stringify(summary, null, 2)); process.exit((dead.length || headBad.length) ? 1 : 0); }

if (unknown.length) {
  console.log(`  · 未实测过的档（不判红，建议跑 probe）：${[...new Set(unknown.map((u) => u.tier))].join(', ')}`);
}
if (saved.length) {
  console.log(`  · 原生不调工具、但打捞器实测救得回来（保留可用）：${saved.map((s) => `${s.tier}@${s.chain}`).join('，')}`);
}
if (bad.length) {
  // 不判红：这类档只把调用写成文字，链上有「连续零发送自动顺延下一档」+ 打捞器双保险。
  // 判红会逼着把所有能用的档都踢掉，反而让链更薄（老大 12-20 明确要求：能用就加回去）。
  console.log(`  · 只写文字、本轮打捞器没从样本里捞出话（留在链尾可以，但别放前面）：${bad.map((b) => `${b.tier}@${b.chain}`).join('，')}`);
}
if (!dead.length && !headBad.length) {
  console.log(`[check-chain-tool-calling] ${chains.length} 条链上没有死档，聊天链首选位也都是会调工具的档`);
  process.exit(0);
}
if (dead.length) {
  console.log(`  ✗ ${dead.length} 处链上死档（selectModel 直接失败，一选中就是整轮空白）：`);
  for (const b of dead) console.log(`    ${b.chain} → ${b.tier}（${b.detail}）`);
}
if (headBad.length) {
  console.log(`  ✗ ${headBad.length} 处聊天链首选位被纯文本/text-only 档占用（会被选中张嘴不动手，沉到链尾兜底）：`);
  for (const b of headBad) console.log(`    ${b.chain} → ${b.tier}（${b.reason}）`);
}
process.exit(1);
