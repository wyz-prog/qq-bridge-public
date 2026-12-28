#!/usr/bin/env node
// test-smart-regulate.mjs — 实时健康层 + 智能调控回归。
// 按本区惯例：从 bridge.js 按行原样切函数段，用 new Function 注入 stub，
// 跑的是线上同一份实现，不手抄一遍。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 2026-12-15：SMART_REGULATE_DEFAULTS 与 decideSmartSwitch 已搬进 src/bridge-pure.js
// （零依赖纯函数层，文件头写明只收不读闭包状态的函数）。bridge.js 只剩从
// smartRegulateCfg 起的 7 个闭包内函数，切段边界随之改到「smartRegulateCfg … smartLastSwitchAt」。
// 两个纯函数名直接从 bridge-pure.js import，作为 new Function 的参数注入 —— 仍然跑线上同一份实现，不手抄。
import { SMART_REGULATE_DEFAULTS as PURE_SMART_DEFAULTS, decideSmartSwitch as PURE_DECIDE } from '../src/bridge-pure.js';
import { createSmartRegulateCfg } from '../src/bridge-smart-regulate-cfg.js';
import { createRecordTierOutcome } from '../src/bridge-record-tier-outcome.js';
import { createRecentBadCount } from '../src/bridge-recent-bad-count.js';
import { createSmartRegulate } from '../src/bridge-smart-regulate.js';
import { tierHealthScore } from '../src/bridge-islands-peel-1.js';
import { serializeRouteDecision } from '../src/bridge-pure-utils.js';
import { streaksFromEvents } from '../src/bridge-pure-utils-more.js';
import { HEALTH_UPGRADE_BLOCK_MS } from '../src/bridge-islands-core.js';
import { readBridgeSource } from './lib/bridge-source.mjs';
const SRC = readBridgeSource();
const LINES = SRC.split(/\r?\n/);

const START = 'function smartRegulateCfg() {';
const END = 'const smartLastSwitchAt = new Map();';
const _a = LINES.findIndex((l) => l.trim() === START);
const _b = LINES.findIndex((l) => l.trim() === END);
// 【2026-12-19】健康层已拆成多个 createXxx(deps) 工厂模块，原「按行切 SEG」失效。
// 下面 harness() 改为直接装配线上同一批工厂；SEG 退化为「整份线上拼源」，
// 仅供本文件里那些「某段文本必须存在」的存在性断言使用。
const _SEG = SRC;
// 2026-12-15：两条接线断言的锚点已随拆分搬进独立模块，这里按文件读原文（仍断言线上同一份实现，
// 不是手抄期望值）。model-health 端点 → console-routes-model-chain.js；reserved2 发送日志 →
// console-routes-social-send-message.js。
const MODEL_CHAIN_SRC = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-model-chain.js'), 'utf8');
const SEND_MSG_SRC = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-social-send-message.js'), 'utf8');
// P0a 的 new Function 切片里要用到 SMART_REGULATE_DEFAULTS，但它已搬出 SEG。
// 用线上真常量重新序列化一份前置声明，值不手抄。
const _SMART_DEFAULTS_SRC = `const SMART_REGULATE_DEFAULTS = Object.freeze(${JSON.stringify(PURE_SMART_DEFAULTS, null, 2)});`;
// 从标记位置按大括号配平切出完整函数体（按「下一个顶层 function」切会带进函数外代码）。
function braceBlock(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return '';
  const j = src.indexOf('{', i);
  if (j < 0) return '';
  let depth = 0;
  for (let k = j; k < src.length; k += 1) {
    if (src[k] === '{') depth += 1;
    else if (src[k] === '}') { depth -= 1; if (depth === 0) return src.slice(i, k + 1); }
  }
  return src.slice(i);
}

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

function harness(config) {
  const cfg = { dsh: config === undefined ? {} : { smartRegulate: config } };
  const smartRegulateCfg = createSmartRegulateCfg({ SMART_REGULATE_DEFAULTS: PURE_SMART_DEFAULTS, cfg });
  const tierHealth = new Map();
  const recordTierOutcome = createRecordTierOutcome({
    tierHealth, streaksFromEvents, smartRegulateCfg, scheduleTierHealthSave: () => {},
  });
  const recentBadCount = createRecentBadCount({ HEALTH_UPGRADE_BLOCK_MS });
  const smartRegulate = createSmartRegulate({
    smartRegulateCfg,
    adaptiveRegulateCfg: () => ({ enabled: false, reactiveMinDwellMs: 30000 }),
    resolveModelChain: () => [],
    modelChainIndexOf: () => 0,
    chainPolicy: () => ({ paidTiers: [], protectedProviders: [] }),
    currentContextTokens: () => 0,
    effectivePromotion: () => null,
    quotaRatioOf: () => null,
    recentBadCount,
    isTierBlocked: () => false,
    modelWindowOf: () => null,
    tierQuality: () => null,
    ROUTE_DECISIONS_FILE: path.join(os.tmpdir(), `route-decisions-noop-${process.pid}.jsonl`),
    getModelSelectionEpoch: () => 1,
    setModelSelectionEpoch: () => {},
    saveModelChainState: () => {},
  });
  return {
    SMART_REGULATE_DEFAULTS: PURE_SMART_DEFAULTS, smartRegulateCfg, tierHealth, recordTierOutcome,
    tierHealthScore, decideSmartSwitch: PURE_DECIDE, serializeRouteDecision, recentBadCount,
    HEALTH_UPGRADE_BLOCK_MS, smartRegulate,
  };
}

const baseCfg = {
  enabled: true, mode: 'apply', minDwellMs: 120000,
  hysteresis: 15, avoidBelow: 60, recoverAbove: 75,
  neverPaid: true, respectProtected: true, windowMs: 3600000, logWindowMs: 600000,
};
const CHAIN = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'longcat', model: 'LongCat-2.5-Preview' },
  { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
];

console.log('\n── 配置安全阀 ──');
check('配置段缺失 → 回退内置默认（enabled/mode=apply/neverPaid）', () => {
  const h = harness(undefined);
  // harness 传 undefined 时 cfg.dsh.smartRegulate 为 undefined
  const c = h.smartRegulateCfg();
  assert.strictEqual(c.enabled, true);
  assert.strictEqual(c.mode, 'apply');
  assert.strictEqual(c.neverPaid, true);
  assert.strictEqual(c.respectProtected, true);
});
check('mode 写非法值 → 回退 apply，不悄悄关掉/乱开', () => {
  assert.strictEqual(harness({ ...baseCfg, mode: 'AUTO' }).smartRegulateCfg().mode, 'apply');
  assert.strictEqual(harness({ ...baseCfg, mode: 'shadow' }).smartRegulateCfg().mode, 'shadow');
  assert.strictEqual(harness({ ...baseCfg, mode: 'off' }).smartRegulateCfg().mode, 'off');
});
check('数值键写坏（负数/NaN/字符串）→ 用默认值，不把阈值变成 0', () => {
  const c = harness({ ...baseCfg, hysteresis: -3, minDwellMs: 'abc', avoidBelow: 999 }).smartRegulateCfg();
  assert.strictEqual(c.hysteresis, 15);
  assert.strictEqual(c.minDwellMs, 120000);
  assert.strictEqual(c.avoidBelow, 100); // 上限夹到 100，不是 999
});

console.log('\n── 实时健康分（纯函数）──');
check('没有观测过的档 → 中性 70，不把新档判死', () => {
  const h = harness(baseCfg);
  assert.strictEqual(h.tierHealthScore(null, Date.now()), 70);
  assert.strictEqual(h.tierHealthScore({ events: [] }, Date.now()), 70);
});
check('连续成功 → 分数高于基线 78；连续 quota → 显著低于', () => {
  const h = harness(baseCfg);
  const now = Date.now();
  const ok = { events: Array.from({ length: 5 }, (_, i) => ({ t: now - i * 1000, kind: 'ok' })), streakOk: 5, streakBad: 0, lastOkAt: now };
  const bad = { events: Array.from({ length: 5 }, (_, i) => ({ t: now - i * 1000, kind: 'quota' })), streakOk: 0, streakBad: 5, lastOkAt: 0 };
  const sOk = h.tierHealthScore(ok, now, { windowMs: 3600000 });
  const sBad = h.tierHealthScore(bad, now, { windowMs: 3600000 });
  assert.ok(sOk > 78, `成功档分数 ${sOk} 应 > 78`);
  assert.ok(sBad < 40, `额度耗尽档分数 ${sBad} 应 < 40`);
  assert.ok(sOk - sBad > 40);
});
check('隔离/冷却中（blockedUntil 在未来）→ 再扣 30 分', () => {
  const h = harness(baseCfg);
  const now = Date.now();
  const e = { t: now, kind: 'ok' };
  const plain = h.tierHealthScore({ events: [e], streakOk: 1, lastOkAt: now }, now);
  const blocked = h.tierHealthScore({ events: [e], streakOk: 1, lastOkAt: now, blockedUntil: now + 60_000 }, now);
  assert.strictEqual(plain - blocked, 30);
});
check('时间衰减：一小时前的失败影响远小于刚发生的', () => {
  const h = harness(baseCfg);
  const now = Date.now();
  const old = h.tierHealthScore({ events: [{ t: now - 3_500_000, kind: 'quota' }], streakBad: 0 }, now, { windowMs: 3600000 });
  const fresh = h.tierHealthScore({ events: [{ t: now, kind: 'quota' }], streakBad: 0 }, now, { windowMs: 3600000 });
  assert.ok(fresh < old, `新失败 ${fresh} 应比旧失败 ${old} 更扣分`);
});
check('分数恒在 0~100，不会溢出', () => {
  const h = harness(baseCfg);
  const now = Date.now();
  const many = { events: Array.from({ length: 40 }, () => ({ t: now, kind: 'hard' })), streakBad: 40 };
  const s = h.tierHealthScore(many, now, { windowMs: 3600000 });
  assert.ok(s >= 0 && s <= 100);
});
// 2026-12-05「报错前丝滑切换」：延迟信号（ewmaMs）此前记了却没进健康分，
// 导致「一直变慢但还没报错」的档健康分照样高、没人提前让位。社区做法是把
// P95 延迟折算进 health_score。这里钉死：慢档必须比同事件快档分数低。
check('延迟恶化（ewmaMs 高）→ 健康分低于同事件快档（报错前师德）', () => {
  const h = harness(baseCfg);
  const now = Date.now();
  const ev = [{ t: now, kind: 'ok' }];
  const fast = h.tierHealthScore({ events: ev, streakOk: 1, lastOkAt: now, ewmaMs: 900 }, now);
  const slow = h.tierHealthScore({ events: ev, streakOk: 1, lastOkAt: now, ewmaMs: 50_000 }, now);
  assert.ok(slow < fast, `慢档 ${slow} 应低于快档 ${fast}（延迟没进分）`);
  assert.ok(fast - slow >= 5, `延迟惩罚太弱：快 ${fast} / 慢 ${slow} 差不足 5`);
});
check('smartRegulate 有发送前预检入口（preSend），且阈值参数可配', () => {
  const c = harness(baseCfg).smartRegulateCfg();
  assert.ok(Number(c.latencyGuardMs) > 0, '缺 latencyGuardMs 配置，发送前延迟闸无法工作');
});
check('ensureChatModel 选档前确实调了发送前预检（钉死调用点）', () => {
  // 【2026-12-19】ensureChatModel 已搬进 src/bridge-chat-model-ensure.js（形态：getPickVisionForTurn()({... resolveSessionModel(key)})）。
  const seg = fs.readFileSync(path.join(ROOT, 'src', 'bridge-chat-model-ensure.js'), 'utf8');
  const i = seg.indexOf('resolveSessionModel(key)');
  assert.ok(i > 0, '找不到选档行');
  assert.ok(seg.slice(0, i).includes('smartRegulate(key, { preSend: true })'),
    '选档前没做延迟预检 → 慢档要等真报错才换，报错前切换落空');
});

console.log('\n── 智能调控判定（纯函数 · 硬约束优先）──');
check('当前档健康 → 一律不切（避免无谓跳档）', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: () => 90 });
  assert.strictEqual(dec, null);
});
check('mode=off / enabled=false → 不切', () => {
  const h1 = harness({ ...baseCfg, mode: 'off' });
  assert.strictEqual(h1.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h1.smartRegulateCfg(), scoreOf: () => 30 }), null);
  const h2 = harness({ ...baseCfg, enabled: false });
  assert.strictEqual(h2.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h2.smartRegulateCfg(), scoreOf: () => 30 }), null);
});
check('当前档不健康 → 建议切到健康分最高的档', () => {
  const h = harness(baseCfg);
  const scores = { 0: 35, 1: 88, 2: 82, 3: 79 };
  const dec = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => scores[i] });
  assert.ok(dec, '应该有建议');
  assert.strictEqual(dec.index, 1);
  assert.strictEqual(dec.tier, 'longcat/LongCat-2.5-Preview');
  assert.strictEqual(dec.from, 35);
  assert.ok(/健康分/.test(dec.reason));
});
check('neverPaid：付费档健康分再高也不主动选', () => {
  const h = harness(baseCfg);
  const scores = { 0: 35, 1: 60, 2: 60, 3: 99 };
  const dec = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => scores[i],
    paidTiers: ['bailian/deepseek-v4.1-flash'],
  });
  assert.strictEqual(dec, null, '唯一高分档是付费档，不该被智能调控选中');
});
check('respectProtected：hfapi 保护名单不参与健康分调度', () => {
  const h = harness(baseCfg);
  const chain = [{ provider: 'zhipu', model: 'glm-4.5-flash' }, { provider: 'hfapi', model: 'hy3' }];
  const dec = h.decideSmartSwitch({
    chain, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 99),
    protectedProviders: ['hfapi'],
  });
  assert.strictEqual(dec, null);
});
check('隔离/冷却档被排除（isBlocked）', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: () => 99,
    isBlocked: (t) => t.startsWith('longcat') || t.startsWith('modelscope') || t.startsWith('bailian'),
  });
  assert.strictEqual(dec, null);
});
check('窗口装不下当前上下文的档被排除', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: () => 99, need: 300000,
    windowOf: () => 131072,
  });
  assert.strictEqual(dec, null);
});
check('hysteresis：分差不够不切；recoverAbove：目标分不够不切', () => {
  const h = harness(baseCfg);
  const near = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 50 : 60) });
  assert.strictEqual(near, null, '差 10 < hysteresis 15');
  const low = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 70) });
  assert.strictEqual(low, null, '目标 70 < recoverAbove 75');
});
check('确定性：并列高分取链上靠前的档', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 90) });
  assert.strictEqual(dec.index, 1);
  const again = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 90) });
  assert.strictEqual(again.index, dec.index);
});

console.log('\n── 事件驱动打点 ──');
check('成功/失败分别累计 streakOk / streakBad，并记 lastOkAt', () => {
  const h = harness(baseCfg);
  h.recordTierOutcome('p/a', 'ok', 1200);
  h.recordTierOutcome('p/a', 'ok', 800);
  let s = h.tierHealth.get('p/a');
  assert.strictEqual(s.streakOk, 2);
  assert.strictEqual(s.streakBad, 0);
  assert.ok(s.lastOkAt > 0);
  assert.ok(s.ewmaMs > 0);
  h.recordTierOutcome('p/a', 'quota');
  s = h.tierHealth.get('p/a');
  assert.strictEqual(s.streakOk, 0);
  assert.strictEqual(s.streakBad, 1);
  assert.strictEqual(s.events.length, 3);
});
check('事件滚动窗口裁剪：窗口外的旧事件被丢弃，且最多留 40 条', () => {
  const h = harness({ ...baseCfg, windowMs: 1000 });
  const s0 = h.recordTierOutcome('p/b', 'ok');
  s0.events.unshift({ t: Date.now() - 5000, kind: 'quota', ms: 0 });
  h.recordTierOutcome('p/b', 'ok');
  assert.ok(h.tierHealth.get('p/b').events.every((e) => Date.now() - e.t < 1000));
});
check('空 tier 不打点，不抛异常', () => {
  const h = harness(baseCfg);
  assert.strictEqual(h.recordTierOutcome('', 'ok'), null);
  assert.strictEqual(h.tierHealth.size, 0);
});

console.log('\n── 源码不变量（防「代码没接上」）──');
check('探针续期带 { renew: true }，且 quarantineTier 认 opts.renew', () => {
  assert.ok(SRC.includes('隔离到期前复测仍不可用') && SRC.includes('{ renew: true }'), '续期分支必须传 renew');
  assert.ok(SRC.includes('opts.renew === true'), 'quarantineTier 必须区分续期，不加罚');
  // 2026-11-08：quarantineTier 前置了「按日重置不累计 strikes」分支，
  // const strikes 不再是 opts.renew 打头；语义没变（非续期仍 +1），放宽前缀匹配。
  assert.ok(/const strikes = [\s\S]{0,140}opts\.renew === true[\s\S]{0,260}\(tierQuotaStrikes\.get\(tier\) \|\| 0\) \+ 1/.test(SRC), '只有非续期才 +1 strike');
});
check('真实失败按类别入账、成功回复入账（事件驱动，不靠加密探针）', () => {
  // 2026-11-07：打点目标从「候选档」改成「归因校验后的 penaltyName / 实际服务的 served」，
  // 口径更严了（不再把智谱的 1302 记到别的厂商头上），断言随之更新。
  assert.ok(SRC.includes('recordTierOutcome(penaltyName,'), '失败打点必须存在且落在归因校验后的档上');
  assert.ok(/isTierQuotaExhausted\(msg\) \? 'quota'[\s\S]{0,220}'throttle'[\s\S]{0,220}'hard'/.test(SRC), '失败要按 quota/throttle/hard 分类');
  assert.ok(SRC.includes("recordTierOutcome(served, 'ok')"), '成功打点必须落在实际服务的档上');
});
check('调控挂到两处（成功回复 + 探针周期），且相互互斥不打架', () => {
  assert.ok(SRC.includes('if (smartRegulate(key)) return;'), '成功回复路径先调控、切了就不再升档');
  assert.ok(SRC.includes('if (smartRegulate(key)) continue;'), '探针周期路径也要评估');
  assert.ok(SRC.includes('modelSelectionEpoch += 1;'), 'apply 后必须让 ensureChatModel 重新选模');
});
check('实时快照端点只读：只返回 healthSnapshot()，无写操作/无凭证字段', () => {
  // 2026-12-15：端点由 AST 切段器搬进 console-routes-model-chain.js，路由注册成
  // 'GET /api/model-health': (ctx) => H0(deps, ctx)，handler 是 H0。切片改到 H0 函数体。
  assert.ok(MODEL_CHAIN_SRC.includes("'GET /api/model-health'"), '端点必须存在且是 GET');
  const block = braceBlock(MODEL_CHAIN_SRC, 'const H0 = async (deps, ctx) =>');
  assert.ok(block.length > 0, '端点 handler 必须存在');
  // 2026-11-07：端点额外拼了并发视图（concurrency: concurrencySnapshot()），
  // 断言从「必须一字不差 sendJson(healthSnapshot())」放宽为「必须返回健康快照」，
  // 但下面两条只读约束不放松。
  assert.ok(block.includes('sendJson(') && block.includes('healthSnapshot()'), '必须返回健康快照');
  assert.ok(!/authToken|consoleToken|apiKey|writeFile|unlink/.test(block), '端点不得外泄凭证或写盘');
});
check('调控薄壳不改选模函数签名，shadow 模式绝不改光标', () => {
  // 【2026-12-19】smartRegulate 主体已搬进 src/bridge-smart-regulate.js（工厂内定义）。
  const seg = fs.readFileSync(path.join(ROOT, 'src', 'bridge-smart-regulate.js'), 'utf8');
  assert.ok(seg.includes("if (sc.mode === 'shadow')"), 'shadow 分支必须存在');
  assert.ok(seg.includes('return null;'), 'shadow 返回 null 才不会触发「本轮不再升档」');
  assert.ok(!seg.includes('api.sessions.selectModel'), '调控层不许直接 selectModel');
  assert.ok(seg.includes('modelChainCursor.set'), 'apply 通过光标生效');
});

console.log('\n── 配置落盘 ──');
check('config.json：smartRegulate 生效、旧死配置 shadowScoring 已移除', () => {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const s = c.dsh?.smartRegulate;
  assert.ok(s, 'smartRegulate 段必须存在');
  assert.strictEqual(s.enabled, true);
  assert.ok(['apply', 'shadow', 'off'].includes(s.mode));
  assert.strictEqual(s.neverPaid, true, '绝不主动选付费档是硬约束');
  assert.strictEqual(s.respectProtected, true, 'hf 保护名单是硬约束');
  assert.ok(Number(s.minDwellMs) > 0 && Number(s.hysteresis) > 0, '防抖参数必须为正');
  assert.strictEqual(c.dsh.shadowScoring, undefined, '旧死配置不该残留');
});
check('modelChainPolicy 的硬约束仍在（付费档名单 / hf 已摘除）', () => {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const p = c.dsh?.modelChainPolicy || {};
  assert.ok(Array.isArray(p.paidTiers) && p.paidTiers.length > 0, '付费档名单必须在');
  assert.ok(Array.isArray(p.protectedProviders) && !p.protectedProviders.some((x) => /hfapi/i.test(String(x))), 'hfapi 已从保护名单摘除');
});

console.log('\n── 探索：没试过的档不能被挡在门外（2026-11-07）──');
check('未观测档按探索分进候选（旧版固定 70 分 < 75，永远选不上）', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(),
    scoreOf: () => 30, seenOf: (i) => i !== 1,
  });
  assert.ok(dec, '还有一档从没被真实调用过，应该去试，否则那份额度白放着');
  assert.strictEqual(dec.index, 1);
  assert.strictEqual(dec.explored, true);
  assert.ok(/未试过/.test(dec.reason));
});
check('不传 seenOf → 与旧版行为完全一致（默认全部视为见过）', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 70) });
  assert.strictEqual(dec, null, '目标 70 < recoverAbove 75，不该切');
});
check('探索照样守硬约束：隔离 / 付费 / 保护名单 全部排除', () => {
  const h = harness(baseCfg);
  assert.strictEqual(h.decideSmartSwitch({ chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: () => 30, seenOf: () => false, isBlocked: () => true }), null);
  assert.strictEqual(h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: () => 30, seenOf: () => false,
    paidTiers: CHAIN.map((t) => `${t.provider}/${t.model}`),
  }), null);
  assert.strictEqual(h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: () => 30, seenOf: () => false,
    protectedProviders: CHAIN.map((t) => t.provider),
  }), null);
});
check('额度护栏：额度快用满的档扣分，几乎没用的档加分', () => {
  const h = harness(baseCfg);
  const hot = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(),
    scoreOf: (i) => (i === 0 ? 30 : i === 1 ? 90 : 40), quotaOf: (i) => (i === 1 ? 0.95 : null),
  });
  assert.strictEqual(hot, null, '额度已用 95% 的档再塞请求只会更糟');
  const cool = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(),
    scoreOf: (i) => (i === 0 ? 30 : 80), quotaOf: (i) => (i === 1 ? 0.1 : null),
  });
  assert.ok(cool, '额度几乎没用过的档应优先被选中');
  assert.strictEqual(cool.index, 1);
});
check('额度未知（null）不加不减，行为不受影响', () => {
  const h = harness(baseCfg);
  const dec = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 90), quotaOf: () => null,
  });
  assert.strictEqual(dec.index, 1);
});
check('探索档也要守额度护栏：积分花光的档不能因为「没试过」就跳过去', () => {
  const h = harness(baseCfg);
  // 2026-11-15：码道 / 果办这类档探针拿不到实时额度，只能读缓存积分；
  // 旧写法只在「已观测」分支扣分 → 积分花光的档照样按探索分被选中。
  const dec = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(),
    scoreOf: () => 30, seenOf: (i) => i !== 1, quotaOf: (i) => (i === 1 ? 1 : null),
  });
  assert.strictEqual(dec, null, '额度已用 100% 的探索档必须被扣到 recoverAbove 以下');
  const low = h.decideSmartSwitch({
    chain: CHAIN, cur: 0, cfg: h.smartRegulateCfg(),
    scoreOf: () => 30, seenOf: (i) => i !== 1, quotaOf: (i) => (i === 1 ? 0.2 : null),
  });
  assert.ok(low && low.index === 1 && low.explored, '额度还闲着的探索档照常去试');
});

console.log('\n── 健康层落盘（重启不再从零学）──');
check('打点后触发节流落盘钩子，且沙箱内缺失时安全跳过', () => {
  assert.ok(SRC.includes('if (typeof scheduleTierHealthSave === \'function\') scheduleTierHealthSave();'),
    'recordTierOutcome 必须尝试落盘，并用 typeof 探测兼容离线用例');
  assert.ok(SRC.includes('function scheduleTierHealthSave()'), '缺节流落盘函数');
  const i = SRC.indexOf('function scheduleTierHealthSave()');
  assert.ok(/30_000/.test(SRC.slice(i, i + 400)), '必须节流，不能每次打点都写盘');
});
check('落盘/恢复都带上 health 段', () => {
  // 【2026-12-19】save/loadModelChainState 已搬进 src/bridge-model-chain-state.js。
  const stateSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-model-chain-state.js'), 'utf8');
  // 注意顺序：本文件里 loadModelChainState 在前、saveModelChainState 在后。
  const saveAt = stateSrc.indexOf('function saveModelChainState(');
  const loadAt = stateSrc.indexOf('function loadModelChainState(');
  const save = stateSrc.slice(saveAt, stateSrc.indexOf('function ', saveAt + 10) > 0 ? stateSrc.length : stateSrc.length);
  const _load = stateSrc.slice(loadAt, saveAt);
  assert.ok(/health\[t\]\s*=/.test(save), 'saveModelChainState 没写 health');
  // 载荷里 health 后面可能还有别的字段（2026-11-17 加了 visionBlind 就排在它后面），
  // 断言只要求「health 确实进了 JSON.stringify 的对象」，不绑定字段顺序。
  assert.ok(/health\s*[,}]/.test(save), 'health 没进 JSON 载荷');
  const loadAt2 = stateSrc.indexOf('function loadModelChainState(');
  const loadSeg = stateSrc.slice(loadAt2, saveAt);
  assert.ok(loadSeg.includes('raw?.health'), 'loadModelChainState 没恢复 health');
  assert.ok(loadSeg.includes('tierHealth.set('), '恢复后没写回内存');
});
check('没有光标的会话也要打点（旧版 early return 让私聊永远不入账）', () => {
  const i = SRC.indexOf('function maybeRestoreModelChain(');
  assert.ok(i > 0, '找不到 maybeRestoreModelChain');
  const seg = SRC.slice(i, i + 900);
  // 注释里会引用旧写法，先剥掉注释行再断言真正的代码
  const code = seg.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(!/if \(!modelChainCursor\.has\(key\)\) return;/.test(code), '不该再「没光标就直接 return」');
  assert.ok(/modelChainCursor\.set\(key, 0\)/.test(code), '应补默认光标（0=链头，不改变选模结果）后继续');
});
check('reserved2 发送成功后打 ok（否则健康层只有失败、分数只往下走）', () => {
  assert.ok(SRC.includes('function recordServeSuccessFor('), '缺少 reserved2 成功打点函数');
  // 2026-12-15：发送端点搬进 console-routes-social-send-message.js，日志点跟着走；
  // 打点函数仍在 bridge.js。改成在发送模块里找日志点、断言其后调了打点。
  // 这个文件里「[reserved2] 工具统一发送」出现三处：部分成功(L179) / 全成功日志(L267) / appendActivity(L270)。
  // 全成功日志是唯一带 "${key}: 成功" 形态的，用它定位，再断言其后紧跟成功打点。
  const i = SEND_MSG_SRC.indexOf('工具统一发送 ${key}: 成功');
  assert.ok(i > 0, '找不到 reserved2 发送日志点');
  assert.ok(SEND_MSG_SRC.slice(i, i + 400).includes('recordServeSuccessFor('), '发送成功处没有打点');
});
check('smartRegulate 传了 seenOf / quotaOf（否则探索与额度护栏都不生效）', () => {
  // 【2026-12-19】主体已搬进 src/bridge-smart-regulate.js
  const SR_MOD = fs.readFileSync(path.join(ROOT, 'src', 'bridge-smart-regulate.js'), 'utf8');
  const i = SR_MOD.indexOf('function smartRegulate(key');
  // 用「到决策调用结束」切段：固定 1800 字符会被后来加的额度闸门挤断，
  // 之前就因此误报过一次「没传 seenOf」。
  const seg = SR_MOD.slice(i, SR_MOD.indexOf('if (!dec) return null;', i));
  assert.ok(seg.includes('seenOf:'), '没传 seenOf → 探索失效');
  assert.ok(seg.includes('quotaOf:'), '没传 quotaOf → 额度护栏失效');
  assert.ok(seg.includes('tierHealth.has('), 'seenOf 应以「有没有真实观测」为准');
});
check('额度闸门：当前档额度 ≥ quotaGuardRatio 也要主动下移（不只在故障时动）', () => {
  // 【2026-12-19】主体已搬进 src/bridge-smart-regulate.js
  const SR_MOD = fs.readFileSync(path.join(ROOT, 'src', 'bridge-smart-regulate.js'), 'utf8');
  const i = SR_MOD.indexOf('function smartRegulate(key');
  const seg = SR_MOD.slice(i, SR_MOD.indexOf('function evaluateUpgradeAll(', i));
  assert.ok(/quotaRatioOf\(curProvider\)/.test(seg), '没读当前档的额度利用率');
  assert.ok(/const quotaLow = /.test(seg), '没有额度闸门判定（码道这种健康 100 分的档就永远不会走）');
  assert.ok(/curScore: forceDown \? Math\.min\(scoreOf\(cur\), sc\.avoidBelow - 1\) : null/.test(seg),
    '额度闸门没把当前档分压到 avoidBelow 以下，decideSmartSwitch 会直接原样返回 null');
  assert.ok(/额度已用/.test(seg), '日志里要能看出「是额度让位」而不是普通避让');
});
check('升档侧同步守额度闸门（否则升回 90% 的档又被赶下来，来回抖）', () => {
  const UP_MOD = fs.readFileSync(path.join(ROOT, 'src', 'bridge-upgrade-target.js'), 'utf8');
  const i = UP_MOD.indexOf('function pickUpgradeTarget(');
  const seg = UP_MOD.slice(i, i + 5000);
  assert.ok(seg.includes('quotaAtLimit(chain[i].provider)'), 'pickUpgradeTarget 没接额度闸门');
});

check('当前账号已不可用时，不往同厂另一个档跳（1302 是账户级限速）', () => {
  const h = harness(baseCfg);
  const chain = [
    { provider: 'zhipu', model: 'glm-4.5-flash' },
    { provider: 'zhipu', model: 'glm-4.7-flash' },
    { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  ];
  // 不传 curProviderUnusable → 允许 4.5 → 4.7（旧行为）
  const lib = h.decideSmartSwitch({
    chain, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 90),
    providerOfTier: (i) => chain[i].provider,
  });
  assert.strictEqual(lib.index, 1, '默认不启用该护栏');
  const strict = h.decideSmartSwitch({
    chain, cur: 0, cfg: h.smartRegulateCfg(), scoreOf: (i) => (i === 0 ? 30 : 90),
    providerOfTier: (i) => chain[i].provider, curProviderUnusable: true,
  });
  assert.strictEqual(strict.index, 2, '账号已限速时，应跳过同厂 4.7，直接到别的厂');
});
check('smartRegulate 会把「当前档最近 ≥2 次失败」译成 curProviderUnusable', () => {
  // 【2026-12-19】主体已搬进 src/bridge-smart-regulate.js
  const SR_MOD = fs.readFileSync(path.join(ROOT, 'src', 'bridge-smart-regulate.js'), 'utf8');
  const i = SR_MOD.indexOf('function smartRegulate(key');
  // 2026-11-08：薄壳开头加了 reactive 分支，固定 2000 字符窗口会把后半段截断；
  // 直接切到下一个函数边界，避免以后每加一段注释就红一次。
  const seg = SR_MOD.slice(i, SR_MOD.indexOf('function evaluateUpgradeAll(', i));
  assert.ok(seg.includes('curProviderUnusable:'), '没传 curProviderUnusable → 同厂换档护栏失效');
  assert.ok(seg.includes('recentBadCount('), '应以真实失败事件为据，而不是猜');
});

console.log('\n── 升档护栏（降下去不许立刻升回正在报错的档）──');
check('recentBadCount 只数失败、不数成功、只数窗口内', () => {
  const h = harness(baseCfg);
  const now = Date.now();
  const snap = {
    events: [
      { t: now - 1000, kind: 'ok' },
      { t: now - 2000, kind: 'throttle' },
      { t: now - 3000, kind: 'quota' },
      { t: now - 40 * 60_000, kind: 'hard' }, // 窗口外
    ],
  };
  assert.strictEqual(h.recentBadCount(snap, now, 30 * 60_000), 2);
  assert.strictEqual(h.recentBadCount(null, now), 0);
  assert.strictEqual(h.recentBadCount({}, now), 0);
});
check('窗口默认 30 分钟（比 smartRegulate 的 1 小时短，能尽快升回去）', () => {
  const h = harness(baseCfg);
  assert.strictEqual(h.HEALTH_UPGRADE_BLOCK_MS, 30 * 60_000);
});
check('pickUpgradeTarget 里确实接了这道护栏', () => {
  const UP_MOD = fs.readFileSync(path.join(ROOT, 'src', 'bridge-upgrade-target.js'), 'utf8');
  const i = UP_MOD.indexOf('function pickUpgradeTarget(');
  assert.ok(i > 0);
  const seg = UP_MOD.slice(i, i + 2600);
  assert.ok(seg.includes('recentBadCount(tierHealth.get(tier)'), '升档没有健康护栏 → 会反复升回正在限流的档');
  assert.ok(seg.includes('>= 2'), '阈值应写死为「最近 ≥2 次失败」');
});

// 2026-12-05 P2：质量软因子 —— 只排序、不越硬约束
{
  const h = harness(baseCfg);
  const sc = h.smartRegulateCfg();
  const chain = [
    { provider: 'zhipu', model: 'glm-4.5-flash' },
    { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
    { provider: 'bailian', model: 'deepseek-v4.1-flash' }
  ];
  check('P2 质量软因子：同分两档，质量高的胜出', () => {
    const dec = h.decideSmartSwitch({
      chain, cur: 0, cfg: sc,
      scoreOf: () => 40, // 当前档 40（低于 avoidBelow），候选也 40 → 原本都不够 recoverAbove
      // 让候选 1/2 基础分相同且够高，仅质量分拉开
      qualityOf: (i) => i === 1 ? 70 : i === 2 ? 30 : null,
      paidTiers: [], protectedProviders: [], seenOf: () => true, quotaOf: () => null
    });
    // 两档基础分都 40 < recoverAbove(68) → 软因子再高也不该让不健康的档上位
    assert.strictEqual(dec, null, '软因子不得把低于恢复线的档拉上来');
  });
  check('P2 质量软因子：在健康候选间排序', () => {
    const dec = h.decideSmartSwitch({
      chain, cur: 0, cfg: sc,
      scoreOf: (i) => i === 0 ? 40 : 75, // 候选 1/2 都 75（健康）
      qualityOf: (i) => i === 1 ? 80 : i === 2 ? 40 : null,
      paidTiers: [], protectedProviders: [], seenOf: () => true, quotaOf: () => null
    });
    assert.ok(dec, '应有降级决策');
    assert.strictEqual(dec.tier, 'modelscope/ZhipuAI/GLM-5.2', `质量高的档应胜出，实得 ${dec?.tier}`);
  });
  check('P2 软因子不越硬约束：付费档质量再高也不选', () => {
    const dec = h.decideSmartSwitch({
      chain, cur: 0, cfg: sc,
      scoreOf: (i) => i === 0 ? 40 : 75,
      qualityOf: (i) => i === 2 ? 100 : 40, // 付费档质量 100
      paidTiers: ['bailian/deepseek-v4.1-flash'], protectedProviders: [],
      seenOf: () => true, quotaOf: () => null
    });
    assert.ok(dec?.tier !== 'bailian/deepseek-v4.1-flash', `付费档不得被质量分选中，实得 ${dec?.tier}`);
  });
}

// 2026-12-05 P0a：决策留痕序列化 —— 社区要求逐次决策可复现（eligible+scores+reason）
{
  const h = harness(baseCfg);
  assert.ok(typeof h.serializeRouteDecision === 'function', 'P0a 缺 serializeRouteDecision 纯函数');
  const chain = [{ provider: 'zhipu', model: 'glm-4.7-flash' }, { provider: 'router', model: 'loomy-glm' }];
  const row = h.serializeRouteDecision({
    at: 123456, key: 'group:1129242008', chain,
    scores: [{ tier: chain[0], score: 52 }, { tier: chain[1], score: 80 }],
    selected: chain[1], cur: 0, from: 52, reason: '健康分52→80', trigger: 'latencyHigh',
    mode: 'apply', policyVersion: '2026-12-05'
  });
  check('P0a smartRegulate 主体确实调用留盘（防调用点被删还绿）', () => {
    assert.ok(SRC.includes('appendFileSync(ROUTE_DECISIONS_FILE'), '决策留痕调用点缺失');
    assert.ok(SRC.includes('const ROUTE_DECISIONS_FILE'), '决策留痕文件路径常量缺失');
  });
  check('P0a 决策行含社区要求的可复现字段', () => {
    assert.ok(row.k === 'route' && row.t === 123456 && row.key === 'group:1129242008');
    assert.ok(row.scene === 'group', `场景应从 key 提取，实得 ${row.scene}`);
    assert.ok(JSON.stringify(row.chain) === JSON.stringify(['zhipu/glm-4.7-flash', 'router/loomy-glm']));
    assert.ok(row.scores.length === 2 && row.scores[1].score === 80, '候选打分必须逐个记');
    assert.ok(row.selected === 'router/loomy-glm' && row.reason.includes('52→80'));
    assert.ok(row.trigger === 'latencyHigh' && row.policyVersion === '2026-12-05');
  });
}

// 2026-12-05 P0a 真运行回归：静态文本检查（上面那条）抓不到「scoreRows 里 scoreOf(t)
// 传的是 tier 对象而不是索引」——该 TypeError 被留痕内层 catch 静默吞掉，文件永远不创建，
// 而纯函数 serializeRouteDecision 的单测照样全绿。这里切出真实 smartRegulate 函数段，
// 注入 stub 真跑一次，断言决策行确实落盘且每档打分都在。
check('P0a 决策留盘真能落盘：scoreRows 必须按索引取分（传对象会被静默吞）', () => {
  const tmp = path.join(os.tmpdir(), `route-decisions-verify-${process.pid}.jsonl`);
  try { fs.unlinkSync(tmp); } catch { /* 容忍不存在 */ }
  const chain = [
    { provider: 'zhipu', model: 'glm-4.7-flash' },
    { provider: 'router', model: 'loomy-glm' },
  ];
  // 【2026-12-19】改装配线上 createSmartRegulate（不再切函数段）：判据仍是「真跑一次、决策行必须落盘」。
  const cfg = { dsh: { smartRegulate: { ...baseCfg, minDwellMs: 0 } } };
  const h2 = {};
  h2.smartRegulateCfg = createSmartRegulateCfg({ SMART_REGULATE_DEFAULTS: PURE_SMART_DEFAULTS, cfg });
  // 工厂返回 { smartRegulate }（不是裸函数）
  const smartMod = createSmartRegulate({
    smartRegulateCfg: h2.smartRegulateCfg,
    adaptiveRegulateCfg: () => ({ enabled: false, reactiveMinDwellMs: 30000 }),
    resolveModelChain: () => chain,
    modelChainIndexOf: () => 0,
    chainPolicy: () => ({ paidTiers: [], protectedProviders: [] }),
    currentContextTokens: () => 0,
    effectivePromotion: () => null,
    quotaRatioOf: () => null,
    recentBadCount: createRecentBadCount({ HEALTH_UPGRADE_BLOCK_MS }),
    isTierBlocked: () => false,
    modelWindowOf: () => null,
    tierQuality: () => null,
    ROUTE_DECISIONS_FILE: tmp,
    getModelSelectionEpoch: () => 1,
    setModelSelectionEpoch: () => {},
    saveModelChainState: () => {},
  });
  try {
    smartMod.smartRegulate('group:1129242008');
    assert.ok(fs.existsSync(tmp), '决策留痕文件未创建：scoreRows 构建抛错被内层 catch 吞掉');
    const rows = fs.readFileSync(tmp, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.length >= 1, '没有决策行');
    const row = rows[0];
    assert.strictEqual(row.k, 'route');
    assert.strictEqual(row.scores.length, chain.length, '每个候选档都要记分');
    assert.ok(row.scores.every((x) => Number.isFinite(x.score)), `候选打分必须是数字：${JSON.stringify(row.scores)}`);
    assert.strictEqual(row.scores[0].tier, 'zhipu/glm-4.7-flash');
    assert.strictEqual(row.scores[1].tier, 'router/loomy-glm');
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* 清理 */ }
  }
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);


