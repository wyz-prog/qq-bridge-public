#!/usr/bin/env node
// test-tier-concurrency.mjs — 并发感知分档回归（2026-11-07）。
// 按本区惯例：从 bridge.js 按行原样切函数段，用 new Function 注入 stub，
// 跑的是线上同一份实现，不手抄一遍。
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createTierConcurrencyLimit } from '../src/bridge-tier-concurrency-limit.js';
import { createProviderConcurrencyLimit } from '../src/bridge-provider-concurrency-limit.js';
import { createTightenTierConcurrency } from '../src/bridge-tighten-tier-concurrency.js';
import { createTightenProviderConcurrency } from '../src/bridge-tighten-provider-concurrency.js';
import { createTierLoadSnapshot } from '../src/bridge-tier-load-snapshot.js';
import { createProviderLoadSnapshot } from '../src/bridge-provider-load-snapshot.js';
import { createAvoidSaturatedTier } from '../src/bridge-avoid-saturated-tier.js';
import { createConcurrencySnapshot } from '../src/bridge-concurrency-snapshot.js';
import { createModelPickerSnapshot } from '../src/bridge-model-picker-snapshot.js';
import { createDesktopPickerStatus } from '../src/bridge-desktop-picker-status.js';
import { bridgeSource } from './lib/bridge-source.mjs';

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = bridgeSource();
const _LINES = SRC.split(/\r?\n/);

// 【2026-12-19】并发闸门整段已按函数拆进 src/bridge-*.js（每个都是 createXxx(deps) 工厂），
// 原来的「按行切 SEG 塞 new Function」彻底失效。改为**直接装配线上同一批工厂**——
// 测的仍是生产实现本身，不是抄写版；各常量与 2026-12-15 的取值保持与 bridge-stage-03.js 一致。
const TIER_CONCURRENCY_DEFAULT = 2;
const TIER_CONCURRENCY_ACTIVE_MS = 45_000;
const TIER_CONCURRENCY_PENALTY_MS = 10 * 60_000;
const CONCURRENCY_MOVE_DWELL_MS = 30_000;
const CONCURRENCY_MOVE_MAX_PER_MIN = 3;
const DESKTOP_PICKER_FRESH_MS = 90_000;
const tightenedConcurrencyLimit = (cur) => Math.max(1, Math.ceil(Number(cur) / 4));

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

const CHAIN = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },        // 0
  { provider: 'zhipu', model: 'glm-4.7-flash' },        // 1
  { provider: 'longcat', model: 'LongCat-2.5-Preview' },// 2
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },// 3
];

/**
 * 把 bridge.js 里的并发闸门段装进沙箱，stub 掉它依赖的闭包变量。
 * @param {object} opt
 *  cfg     —— config.dsh 段
 *  active  —— [{ key, index }]，模拟「正在跑回合」的会话
 *  blocked —— 被隔离的 tier 集合
 *  windows —— { 'provider/model': 窗口 }
 *  ctx     —— currentContextTokens 返回值
 */
function makeHarness(opt = {}) {
  const {
    cfg = {}, active = [], blocked = [], windows = {}, ctx = 0, desktop = null, chain: customChain = null,
  } = opt;
  const state = { sessions: {} };
  const turnLastEventAt = new Map();
  const modelChainCursor = new Map();
  const logs = [];
  active.forEach((x, i) => {
    const sid = `sess-${i}`;
    state.sessions[x.key] = sid;
    turnLastEventAt.set(sid, Date.now());
    modelChainCursor.set(x.key, x.index);
  });
  const blockedSet = new Set(blocked);
  const dshCfg = { dsh: cfg };
  const CHAIN_USE = customChain || CHAIN;
  const logThrottled = (id, ms, msg) => logs.push(msg);
  const resolveModelChain = () => CHAIN_USE;
  const isTierBlocked = (tier) => blockedSet.has(tier);
  const modelWindowOf = (p, m) => Number(windows[`${p}/${m}`] || 0);
  const chainPolicy = () => ({ contextPreferRatio: 1 });
  const currentContextTokens = () => ctx;
  const saveModelChainState = () => {};
  const tierCapPenalty = new Map();
  const providerCapPenalty = new Map();
  const concurrencyMovedAt = new Map();
  const concurrencyMoveLog = new Map();

  const tierConcurrencyLimit = createTierConcurrencyLimit({ tierCapPenalty, cfg: dshCfg, TIER_CONCURRENCY_DEFAULT });
  const providerConcurrencyLimit = createProviderConcurrencyLimit({ providerCapPenalty, cfg: dshCfg });
  const tightenTierConcurrency = createTightenTierConcurrency({
    tierCapPenalty, logThrottled, tierConcurrencyLimit, tightenedConcurrencyLimit, TIER_CONCURRENCY_PENALTY_MS,
  });
  const tightenProviderConcurrency = createTightenProviderConcurrency({
    providerCapPenalty, logThrottled, providerConcurrencyLimit, tightenedConcurrencyLimit, TIER_CONCURRENCY_PENALTY_MS,
  });
  const tierLoadSnapshot = createTierLoadSnapshot({
    modelChainCursor, resolveModelChain, turnLastEventAt, TIER_CONCURRENCY_ACTIVE_MS, state,
  });
  const providerLoadSnapshot = createProviderLoadSnapshot({ tierLoadSnapshot });
  const avoidSaturatedTier = createAvoidSaturatedTier({
    concurrencyMovedAt, modelChainCursor, logThrottled, tierLoadSnapshot, providerLoadSnapshot,
    providerConcurrencyLimit, tierConcurrencyLimit, currentContextTokens, chainPolicy, isTierBlocked, modelWindowOf,
    CONCURRENCY_MOVE_DWELL_MS, concurrencyMoveLog, CONCURRENCY_MOVE_MAX_PER_MIN, saveModelChainState,
  });
  const concurrencySnapshot = createConcurrencySnapshot({
    tierCapPenalty, providerCapPenalty, tierLoadSnapshot, resolveModelChain, tierConcurrencyLimit,
    providerLoadSnapshot, providerConcurrencyLimit, TIER_CONCURRENCY_ACTIVE_MS,
  });
  // 桌面侧回传：只 stub 读取，不碰磁盘。
  const desktopPickerStatus = createDesktopPickerStatus({
    DESKTOP_PICKER_STATUS_PATH: '/stub-state/desktop-picker-status.json',
    DESKTOP_PICKER_FRESH_MS,
    readJsonSafe: (file, dflt) => (desktop || dflt),
  });
  const modelPickerSnapshot = createModelPickerSnapshot({
    tierLoadSnapshot, desktopPickerStatus, providerLoadSnapshot, resolveModelChain, tierConcurrencyLimit,
    providerConcurrencyLimit, isTierBlocked, TIER_CONCURRENCY_ACTIVE_MS, tierCapPenalty,
  });

  return {
    TIER_CONCURRENCY_DEFAULT, tierCapPenalty, providerCapPenalty, concurrencyMovedAt,
    tierConcurrencyLimit, tightenTierConcurrency, tierLoadSnapshot,
    providerConcurrencyLimit, providerLoadSnapshot, tightenProviderConcurrency,
    avoidSaturatedTier, concurrencySnapshot, modelPickerSnapshot,
    modelChainCursor, logs,
  };
}


// eslint-disable-next-line no-unused-vars
const T = (p, m) => `${p}/${m}`;

console.log('\n── 并发上限解析 ──');
check('无配置 → 走内置默认 2', () => {
  const h = makeHarness();
  assert.strictEqual(h.TIER_CONCURRENCY_DEFAULT, 2);
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 2);
});
check('config.tierConcurrency 按整档名覆盖', () => {
  const h = makeHarness({ cfg: { tierConcurrency: { 'modelscope/ZhipuAI/GLM-5.2': 5 } } });
  assert.strictEqual(h.tierConcurrencyLimit('modelscope/ZhipuAI/GLM-5.2'), 5);
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 2); // 未配置的仍走默认
});
check('config.tierConcurrency 支持只写模型名', () => {
  const h = makeHarness({ cfg: { tierConcurrency: { 'glm-4.7-flash': 4 } } });
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.7-flash'), 4);
});
check('tierConcurrencyDefault 可改全局默认', () => {
  const h = makeHarness({ cfg: { tierConcurrencyDefault: 6 } });
  assert.strictEqual(h.tierConcurrencyLimit('unknown/x'), 6);
});
check('非法值（0 / 负数 / 字符串）不生效，回退默认', () => {
  const h = makeHarness({ cfg: { tierConcurrency: { 'zhipu/glm-4.5-flash': 0 }, tierConcurrencyDefault: -3 } });
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 2);
  assert.strictEqual(h.tierConcurrencyLimit('zzz/yyy'), 2);
});

console.log('\n── 自适应惩罚（撞限流按比例收紧，下限 1）──');
check('撞限流后按比例收紧（4 → 1，下限 1）', () => {
  const h = makeHarness({ cfg: { tierConcurrency: { 'zhipu/glm-4.5-flash': 4 } } });
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 4);
  h.tightenTierConcurrency('zhipu/glm-4.5-flash', '1302');
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 1);
});
check('档位上限 30 撞限流 → 8（不再一刀切到 1）', () => {
  const h = makeHarness({ cfg: { tierConcurrency: { 'zhipu/glm-4.7-flash': 30 } } });
  h.tightenTierConcurrency('zhipu/glm-4.7-flash', '1305');
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.7-flash'), 8);
});
check('惩罚到期自动放开（不永久压制）', () => {
  const h = makeHarness({ cfg: { tierConcurrency: { 'zhipu/glm-4.5-flash': 4 } } });
  h.tightenTierConcurrency('zhipu/glm-4.5-flash', '1302');
  h.tierCapPenalty.set('zhipu/glm-4.5-flash', { limit: 1, until: Date.now() - 1000 });
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 4);
  assert.strictEqual(h.tierCapPenalty.has('zhipu/glm-4.5-flash'), false, '过期条目要清掉，别无限攒');
});
check('惩罚下限是 1，不会压到 0（否则这一档永久不可用）', () => {
  const h = makeHarness();
  h.tierCapPenalty.set('zhipu/glm-4.5-flash', { limit: 0, until: Date.now() + 60000 });
  assert.strictEqual(h.tierConcurrencyLimit('zhipu/glm-4.5-flash'), 1);
});

console.log('\n── 负载快照 ──');
check('只统计「45 秒内有事件」的会话', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }] });
  assert.strictEqual(h.tierLoadSnapshot().get('zhipu/glm-4.5-flash'), 1);
  assert.strictEqual(makeHarness({ active: [] }).tierLoadSnapshot().size, 0, '没有活跃会话就是空表');
});
check('多个会话挤同一档 → 负载累加', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }] });
  assert.strictEqual(h.tierLoadSnapshot().get('zhipu/glm-4.5-flash'), 2);
});

console.log('\n── 满载避让 ──');
check('未满载 → 不移动', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }] });
  assert.strictEqual(h.avoidSaturatedTier('private:b', CHAIN, 0), 0);
});
check('满载 → 顺延到链上第一个有空位的档', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }] });
  const idx = h.avoidSaturatedTier('private:b', CHAIN, 0);
  assert.strictEqual(idx, 1, 'zhipu/glm-4.5-flash 满 2 路，应顺延到 glm-4.7-flash');
});
check('顺延时跳过被隔离的档', () => {
  const h = makeHarness({
    active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }],
    blocked: ['zhipu/glm-4.7-flash'],
  });
  assert.strictEqual(h.avoidSaturatedTier('private:b', CHAIN, 0), 2, '1 号被隔离 → 应跳到 2 号 longcat');
});
check('顺延时跳过同样满载的档', () => {
  const h = makeHarness({
    active: [
      { key: 'private:a', index: 0 }, { key: 'group:b', index: 0 },
      { key: 'private:c', index: 1 }, { key: 'group:d', index: 1 },
    ],
  });
  assert.strictEqual(h.avoidSaturatedTier('private:e', CHAIN, 0), 2, '0/1 都满 → 落 2 号');
});
check('整条链都满 → 保持原档，不假装有位置', () => {
  const active = [];
  // 每个档塞满：默认上限 2
  CHAIN.forEach((t, i) => { active.push({ key: `private:p${i}a`, index: i }); active.push({ key: `group:g${i}b`, index: i }); });
  const h = makeHarness({ active });
  assert.strictEqual(h.avoidSaturatedTier('private:late', CHAIN, 0), 0);
});
check('上下文装不下小窗口 → 跳过该档（别为避并发去撞 1261）', () => {
  const h = makeHarness({
    active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }],
    ctx: 300000,
    windows: { 'zhipu/glm-4.7-flash': 200000, 'longcat/LongCat-2.5-Preview': 1000000 },
  });
  assert.strictEqual(h.avoidSaturatedTier('private:b', CHAIN, 0), 2, '200K < 300K → 跳过 1 号，落 1M 的 longcat');
});
check('30 秒防抖：当前档没满就不挪（不因为刚挪过而乱跳）', () => {
  const h = makeHarness(); // 没人占用 → index 0 没满
  h.concurrencyMovedAt.set('private:b', Date.now());
  assert.strictEqual(h.avoidSaturatedTier('private:b', CHAIN, 0), 0, '没满就该待在原档');
});
check('防堵车：当前档真满了 → 防抖不挡路，照样往前挪', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }] });
  h.concurrencyMovedAt.set('private:b', Date.now()); // 刚挪过 0ms
  assert.strictEqual(h.avoidSaturatedTier('private:b', CHAIN, 0), 1,
    '防抖期内但当前档已满 → 必须挪，否则白堵 30 秒');
});
check('限频：一分钟内已挪 3 次 → 不再挪（防抖改成限频，不是硬卡时间窗）', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }] });
  const now = Date.now();
  h.concurrencyMovedAt.set('private:b', now);
  // 模拟本分钟已经挪过 3 次
  for (let k = 0; k < 3; k += 1) h.avoidSaturatedTier('private:b', CHAIN, 0);
  assert.strictEqual(h.avoidSaturatedTier('private:b', CHAIN, 0), 0, '超过每分钟 3 次就不再挪');
});
check('整链满载 → 改走占用率最低的档（不压在已满的当前档上排队）', () => {
  // 特意把空档放在**前面**：正常「往后顺延」找不到，只有 least-loaded 全链回扫才救得回来。
  const C = [
    { provider: 'longcat', model: 'LongCat-2.5-Preview' }, // 0 空闲（但在我前面）
    { provider: 'zhipu', model: 'glm-4.7-flash' },         // 1 当前，厂并发已满
    { provider: 'bailian', model: 'deepseek-v4.1-flash' }, // 2 档位已满
  ];
  const h = makeHarness({
    cfg: { providerConcurrency: { zhipu: 1 }, tierConcurrency: { 'bailian/deepseek-v4.1-flash': 1 } },
    active: [{ key: 'private:a', index: 1 }, { key: 'group:b', index: 2 }],
    chain: C,
  });
  assert.strictEqual(h.avoidSaturatedTier('group:new', C, 1), 0,
    '整链满时应回扫到占用率最低的 longcat，而不是在 zhipu 上排队');
});

console.log('\n── 账户级并发（同 provider 共用一条通道）──');
check('未配置 providerConcurrency → 不设上限（不知道就不瞎限）', () => {
  const h = makeHarness();
  assert.strictEqual(h.providerConcurrencyLimit('zhipu'), 0);
  assert.strictEqual(h.providerConcurrencyLimit('bailian'), 0);
});
check('providerConcurrency 生效：账户并发满 → 同厂另一档也不能去', () => {
  // 智谱账户级 2 路：0 号 1 个 + 1 号 1 个 = 账户已满
  const h = makeHarness({
    cfg: { providerConcurrency: { zhipu: 2 } },
    active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 1 }],
  });
  // 从 0 号出发：档内只占 1（上限 2，档位不算满），但账号 2/2 已满 → 必须顺延
  assert.strictEqual(h.avoidSaturatedTier('private:c', CHAIN, 0), 2, '账号满 → 跳过整个 zhipu，落 longcat');
});
check('账户没满 → 档位没满就照常留在原档', () => {
  const h = makeHarness({
    cfg: { providerConcurrency: { zhipu: 2 } },
    active: [{ key: 'private:a', index: 0 }],
  });
  assert.strictEqual(h.avoidSaturatedTier('private:c', CHAIN, 0), 0);
});
check('撞账户级限流 → provider 按比例收紧（没配过的不凭空发明）', () => {
  const h = makeHarness({ cfg: { providerConcurrency: { zhipu: 2 } } });
  assert.strictEqual(h.tightenProviderConcurrency('zhipu', '1302'), true);
  assert.strictEqual(h.providerConcurrencyLimit('zhipu'), 1);
  assert.strictEqual(h.tightenProviderConcurrency('longcat', '1302'), false, '未配置的 provider 不收紧');
  assert.strictEqual(h.providerConcurrencyLimit('longcat'), 0);
});
check('provider 上限 30 撞限流 → 8（不再一刀切到 1），重复撞不重复罚', () => {
  const h = makeHarness({ cfg: { providerConcurrency: { zhipu: 30 } } });
  assert.strictEqual(h.tightenProviderConcurrency('zhipu', '1305'), true);
  assert.strictEqual(h.providerConcurrencyLimit('zhipu'), 8);
  assert.strictEqual(h.tightenProviderConcurrency('zhipu', '1305'), false, '已有更严的惩罚就不再重复写');
  assert.strictEqual(h.providerConcurrencyLimit('zhipu'), 8);
});
check('provider 惩罚到期自动放开', () => {
  const h = makeHarness({ cfg: { providerConcurrency: { zhipu: 2 } } });
  h.tightenProviderConcurrency('zhipu', '1302');
  h.providerCapPenalty.set('zhipu', { limit: 1, until: Date.now() - 1000 });
  assert.strictEqual(h.providerConcurrencyLimit('zhipu'), 2);
});
check('concurrencySnapshot 给出 provider 维度视图', () => {
  const h = makeHarness({
    cfg: { providerConcurrency: { zhipu: 2 } },
    active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }],
  });
  const s = h.concurrencySnapshot();
  const z = s.providers.find((x) => x.provider === 'zhipu');
  assert.strictEqual(z.limit, 2);
  assert.strictEqual(z.inUse, 2);
  assert.strictEqual(z.saturated, true);
});

console.log('\n── 诊断视图 ──');
check('concurrencySnapshot 给出 limit / inUse / saturated', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }] });
  const s = h.concurrencySnapshot();
  assert.strictEqual(s.ok, true);
  const z = s.tiers.find((x) => x.tier === 'zhipu/glm-4.5-flash');
  assert.strictEqual(z.limit, 2);
  assert.strictEqual(z.inUse, 2);
  assert.strictEqual(z.saturated, true);
});

// ── 可选择性清单（/api/model-picker 的唯一真相源）──────────────────────────
// 这个清单会被「下拉框该灰掉谁」直接消费，判错就是把用户坑在「点了报错」上，
// 所以三条判据（隔离 / 档位满 / 账户满）必须分别有用例钉死。
console.log('\n── 跨链互斥（同一 provider 共用一份额度：别人在用，别的链就别抢）──');
// 2026-12-15 老大口径：四条链各挂一处 raccoon 没问题，但**用的时候要知道别人在用**。
// 不动链的前提是这条闸真的成立：provider 维度跨会话聚合，别的 key 占着就顺延。
const CROSS_CHAIN = [
  { provider: 'zhipu', model: 'glm-4.7-flash' },            // 0
  { provider: 'raccoon', model: 'sn-sensenova-6-9-flash' }, // 1
  { provider: 'officeace', model: 'glm-5.3' },              // 2
];
check('私聊会话正占小浣熊 → 群聊会话选档顺延，不撞同一份并发', () => {
  const h = makeHarness({
    cfg: { providerConcurrency: { raccoon: 1 } },
    active: [{ key: 'private:10086', index: 1 }],
    chain: CROSS_CHAIN,
  });
  const out = h.avoidSaturatedTier('group:20001', CROSS_CHAIN, 1);
  assert.strictEqual(out, 2, `群聊应跳过被私聊占着的 raccoon，实际落在 ${out}`);
});
check('群聊会话正占小浣熊 → 私聊会话同样顺延（对称，不因为谁先来就偏袒）', () => {
  const h = makeHarness({
    cfg: { providerConcurrency: { raccoon: 1 } },
    active: [{ key: 'group:20001', index: 1 }],
    chain: CROSS_CHAIN,
  });
  const out = h.avoidSaturatedTier('private:10086', CROSS_CHAIN, 1);
  assert.strictEqual(out, 2, `私聊应跳过被群聊占着的 raccoon，实际落在 ${out}`);
});
check('没人占用时照常走原档（互斥不误伤正常调度）', () => {
  const h = makeHarness({ cfg: { providerConcurrency: { raccoon: 1 } }, chain: CROSS_CHAIN });
  assert.strictEqual(h.avoidSaturatedTier('group:20001', CROSS_CHAIN, 1), 1);
});

console.log('\n── 可选择性清单（modelPickerSnapshot）──');
check('空闲时全部可选，且 limit/inUse 如实', () => {
  const h = makeHarness();
  const s = h.modelPickerSnapshot();
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.tiers.length, CHAIN.length);
  assert.ok(s.tiers.every((t) => t.selectable === true && t.reason === ''));
  const z = s.tiers.find((t) => t.tier === 'zhipu/glm-4.5-flash');
  assert.strictEqual(z.limit, 2);
  assert.strictEqual(z.inUse, 0);
});
check('档位占满 → 该档不可选，reason=tier-full', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }] });
  const s = h.modelPickerSnapshot();
  const z = s.tiers.find((t) => t.tier === 'zhipu/glm-4.5-flash');
  assert.strictEqual(z.inUse, 2);
  assert.strictEqual(z.saturated, true);
  assert.strictEqual(z.selectable, false);
  assert.strictEqual(z.reason, 'tier-full');
  // 同厂另一档没被占，也没设账户上限 → 仍可选（别整家一起灰）
  const z2 = s.tiers.find((t) => t.tier === 'zhipu/glm-4.7-flash');
  assert.strictEqual(z2.selectable, true);
});
check('账户并发满 → 同厂另一档名义 inUse=0 也不可选（最易漏判）', () => {
  const h = makeHarness({
    cfg: { providerConcurrency: { zhipu: 2 } },
    active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }],
  });
  const s = h.modelPickerSnapshot();
  const z2 = s.tiers.find((t) => t.tier === 'zhipu/glm-4.7-flash');
  assert.strictEqual(z2.inUse, 0);
  assert.strictEqual(z2.providerInUse, 2);
  assert.strictEqual(z2.selectable, false);
  assert.strictEqual(z2.reason, 'provider-full');
  // 别家 provider 不受牵连
  assert.strictEqual(s.tiers.find((t) => t.tier === 'longcat/LongCat-2.5-Preview').selectable, true);
});
check('被隔离 → 不可选，reason=blocked（与并发无关也拦）', () => {
  const h = makeHarness({ blocked: ['longcat/LongCat-2.5-Preview'] });
  const s = h.modelPickerSnapshot();
  const l = s.tiers.find((t) => t.tier === 'longcat/LongCat-2.5-Preview');
  assert.strictEqual(l.blocked, true);
  assert.strictEqual(l.selectable, false);
  assert.strictEqual(l.reason, 'blocked');
});
check('隔离 + 档位满同时成立 → reason 两条都报（别只报一个）', () => {
  const h = makeHarness({
    blocked: ['zhipu/glm-4.5-flash'],
    active: [{ key: 'private:a', index: 0 }, { key: 'group:b', index: 0 }],
  });
  const z = h.modelPickerSnapshot().tiers.find((t) => t.tier === 'zhipu/glm-4.5-flash');
  assert.strictEqual(z.reason, 'blocked+tier-full');
});
check('只读：调用前后不写文件、不动游标、不记日志', () => {
  const h = makeHarness({ active: [{ key: 'private:a', index: 1 }] });
  const before = JSON.stringify([...h.modelChainCursor.entries()]);
  h.modelPickerSnapshot();
  assert.strictEqual(JSON.stringify([...h.modelChainCursor.entries()]), before);
  assert.strictEqual(h.logs.length, 0);
});

// 桌面侧回传（2026-11-24）：桥接看不见桌面在跑的模型调用，这是唯一会**误报为可选**的路径。
// 反过来，一次异常退出留下的旧文件绝不能让某档永远显示满 —— 两条都要钉死。
const desktopFresh = (inflight, extra = {}) => ({ at: Date.now(), pid: 1, version: '0.2.0', mode: 'live', inflight, ...extra });
check('桌面侧占用叠加：桥接 1 路 + 桌面 1 路 = 满档 → 不可选', () => {
  const h = makeHarness({
    active: [{ key: 'private:a', index: 0 }],
    desktop: desktopFresh({ 'zhipu/glm-4.5-flash': 1 }),
  });
  const z = h.modelPickerSnapshot().tiers.find((t) => t.tier === 'zhipu/glm-4.5-flash');
  assert.strictEqual(z.bridgeInUse, 1);
  assert.strictEqual(z.desktopInUse, 1);
  assert.strictEqual(z.inUse, 2);
  assert.strictEqual(z.selectable, false);
  assert.strictEqual(z.reason, 'tier-full');
});
check('桌面侧占用也计入账户级并发（同厂另一档跟着变不可选）', () => {
  const h = makeHarness({
    cfg: { providerConcurrency: { zhipu: 2 } },
    active: [{ key: 'private:a', index: 0 }],
    desktop: desktopFresh({ 'zhipu/glm-4.5-flash': 1 }),
  });
  const z2 = h.modelPickerSnapshot().tiers.find((t) => t.tier === 'zhipu/glm-4.7-flash');
  assert.strictEqual(z2.providerInUse, 2);
  assert.strictEqual(z2.selectable, false);
  assert.strictEqual(z2.reason, 'provider-full');
});
check('旧回传文件（>3 分钟）一律不信：不让一次异常退出把档位永久判满', () => {
  const h = makeHarness({
    desktop: { at: Date.now() - 10 * 60_000, inflight: { 'zhipu/glm-4.5-flash': 9 } },
  });
  const s = h.modelPickerSnapshot();
  assert.strictEqual(s.desktop, null);
  const z = s.tiers.find((t) => t.tier === 'zhipu/glm-4.5-flash');
  assert.strictEqual(z.desktopInUse, 0);
  assert.strictEqual(z.selectable, true);
});
check('桌面侧在线时把它的诊断与隐藏清单原样透出（控制台要能看出来）', () => {
  const h = makeHarness({
    desktop: desktopFresh(
      { 'zhipu/glm-4.5-flash': 2 },
      { providers: { zhipu: { dir: 5, snap: 3, hit: 3, hidden: 1 } }, hidden: { 'zhipu/glm-4.5-flash': { why: 'full(+2)' } } },
    ),
  });
  const s = h.modelPickerSnapshot();
  assert.ok(s.desktop, '应带出桌面快照');
  assert.strictEqual(s.desktop.inflightTotal, 2);
  assert.strictEqual(s.desktop.providers.zhipu.hit, 3);
  assert.strictEqual(s.desktop.hidden['zhipu/glm-4.5-flash'].why, 'full(+2)');
});
check('没装插件 / 没回传 → desktop 为 null，桥接口径照常工作', () => {
  const s = makeHarness().modelPickerSnapshot();
  assert.strictEqual(s.desktop, null);
  assert.ok(s.tiers.every((t) => t.desktopInUse === 0));
});

console.log('\n── 源码不变量（防止改动被绕过）──');
check('coolDownTier 里确实调用了 tightenTierConcurrency', () => {
  const i = SRC.indexOf('function coolDownTier(');
  assert.ok(i > 0, '找不到 coolDownTier');
  // 2026-12-08：函数里补了「上游恢复时间 / 冷却期内不重复升级」两段，正文变长，窗口从 900 放到 3000。
  const seg = SRC.slice(i, i + 3000);
  assert.ok(seg.includes('tightenTierConcurrency('), '撞限流没有收紧并发上限');
});
check('resolveSessionModel 里确实调用了 avoidSaturatedTier', () => {
  const i = SRC.indexOf('function resolveSessionModel(');
  assert.ok(i > 0);
  const seg = SRC.slice(i, i + 4000);
  assert.ok(seg.includes('avoidSaturatedTier('), '选档没有过并发闸门');
});
check('并发闸门位于选档之后、不发请求之前（不回退成「先请求再发现满载」）', () => {
  // 2026-12-05 频率闸上线后返回值改用 chain[rated]：旧断言找的 chain[gated] 已不存在。
  const i = SRC.indexOf('const gated = avoidSaturatedTier(');
  const r = SRC.indexOf('const rated = avoidRateLimitedTier(');
  // 2026-12-15（防堵车）：频率闸之后补了「并发复检」，返回体用 chain[rechecked]。
  // 判据顺着改成四段顺序：并发闸 → 频率闸 → 并发复检 → 返回。
  const q = SRC.indexOf('const rechecked = avoidSaturatedTier(');
  const j = SRC.indexOf('provider: tierProvider');
  assert.ok(i > 0 && r > i && q > r && j > q,
    '闸门与返回值顺序不对：应 并发闸 → 频率闸 → 并发复检 → 返回 tierProvider');
});

console.log(`\n${fail === 0 ? '✅' : '❌'} 并发感知分档：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
