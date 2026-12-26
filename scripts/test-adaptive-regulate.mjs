#!/usr/bin/env node
/**
 * 自适应调控回归（2026-11-08）：让调配跟着实时情况变，而不是等下一轮探针。
 * 拆分后口径：纯判定函数在 pure-utils / pure-utils-more / pure-utils-misc，
 * 账本工厂在 note-reactive-failure / other-failure-keys-of，配置工厂在 adaptive-regulate-cfg；
 * 接线断言改读对应拆分模块。
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { shouldReactToTierFailure, upgradeGuardDecision } from '../src/bridge-pure-utils.js';
import { lastBadAtOf } from '../src/bridge-pure-utils-more.js';
import { isDailyResetFailure } from '../src/bridge-pure-utils-misc.js';
import { createNoteReactiveFailure } from '../src/bridge-note-reactive-failure.js';
import { createOtherFailureKeysOf } from '../src/bridge-other-failure-keys-of.js';
import { createAdaptiveRegulateCfg } from '../src/bridge-adaptive-regulate-cfg.js';
import { recentTierFailKeys } from '../src/bridge-state.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { fail += 1; console.log(`  ✗ ${name}\n      ${e?.message ?? e}`); }
};

const cfg = { dsh: { adaptiveRegulate: {
  enabled: true, badWindowMs: 300_000, badThreshold: 2, ownFailThreshold: 2,
  reactiveMinDwellMs: 45_000, upgradeQuietAfterFailMs: 600_000,
  upgradeCheckConcurrency: true, upgradeMaxPerRound: 1, dailyWallAutoRelease: true,
} } };

const ADAPTIVE_REGULATE_DEFAULTS = Object.freeze({
  enabled: true, badWindowMs: 300_000, badThreshold: 2, ownFailThreshold: 2,
  reactiveMinDwellMs: 45_000, upgradeQuietAfterFailMs: 600_000,
  upgradeCheckConcurrency: true, upgradeMaxPerRound: 1, dailyWallAutoRelease: true,
});
const adaptiveRegulateCfg = createAdaptiveRegulateCfg({ cfg, ADAPTIVE_REGULATE_DEFAULTS });
const noteReactiveFailure = createNoteReactiveFailure({ recentTierFailKeys, adaptiveRegulateCfg });
const otherFailureKeysOf = createOtherFailureKeysOf({ recentTierFailKeys, adaptiveRegulateCfg });

console.log('\n── ① 失败即时复评：单会话退避 ≠ 全局故障 ──');
check('配置读缺字段时用默认值，enabled=false 时行为完全关闭', () => {
  const empty = createAdaptiveRegulateCfg({ cfg: { dsh: {} }, ADAPTIVE_REGULATE_DEFAULTS })();
  assert.strictEqual(empty.badThreshold, 2);
  assert.strictEqual(empty.upgradeMaxPerRound, 1);
  const off = shouldReactToTierFailure({ enabled: false, badRecent: 9, otherKeys: 3, capN: 3 });
  assert.strictEqual(off.react, false);
  assert.strictEqual(off.effectiveCapN, 3);
});
check('同一个会话连撞 2 次 → 不反应（老契约：capFallbackN=3 仍生效）', () => {
  const r = shouldReactToTierFailure({ badRecent: 2, ownFails: 2, otherKeys: 0, capN: 3 });
  assert.strictEqual(r.react, false);
  assert.strictEqual(r.effectiveCapN, 3);
});
check('同一个会话连撞 3 次 → 不反应，但 effectiveCapN=3 让外层照常降级', () => {
  const r = shouldReactToTierFailure({ badRecent: 3, ownFails: 3, otherKeys: 0, capN: 3 });
  assert.strictEqual(r.react, false);
  assert.strictEqual(r.effectiveCapN, 3);
});
check('其它会话也撞过 + 同档近期失败 ≥2 → 当场反应，capN 收到 1', () => {
  const r = shouldReactToTierFailure({ badRecent: 2, ownFails: 1, otherKeys: 1, capN: 3 });
  assert.strictEqual(r.react, true);
  assert.strictEqual(r.effectiveCapN, 1);
  assert.match(r.why, /其它会话/);
});
check('其它会话撞过 + 本会话连续 ≥2 次 → 也反应', () => {
  const r = shouldReactToTierFailure({ badRecent: 1, ownFails: 2, otherKeys: 1, capN: 3 });
  assert.strictEqual(r.react, true);
});
check('其它会话撞过但两边都只有 1 次 → 不反应（别一有抖动就跳档）', () => {
  const r = shouldReactToTierFailure({ badRecent: 1, ownFails: 1, otherKeys: 1, capN: 3 });
  assert.strictEqual(r.react, false);
});
check('capN 传非法值保底为 3，threshold 可配置', () => {
  assert.strictEqual(shouldReactToTierFailure({ capN: 0 }).effectiveCapN, 3);
  const r = shouldReactToTierFailure({ badRecent: 5, ownFails: 1, otherKeys: 1, badThreshold: 9, capN: 3 });
  assert.strictEqual(r.react, false);
});
check('跨会话账本按 key 去重，且过期条目不计入', () => {
  recentTierFailKeys.clear();
  const now = Date.now();
  noteReactiveFailure('hfapi/hy3', 'slang:learner', now);
  noteReactiveFailure('hfapi/hy3', 'group:<group-id>', now);
  assert.strictEqual(otherFailureKeysOf('hfapi/hy3', 'group:<group-id>', now), 1);
  assert.strictEqual(otherFailureKeysOf('hfapi/hy3', 'slang:learner', now), 1);
  assert.strictEqual(otherFailureKeysOf('hfapi/hy3', 'private:<qq-id>', now), 2);
  // 5 分钟窗口外的记录不算「现在也在撞」
  assert.strictEqual(otherFailureKeysOf('hfapi/hy3', 'group:<group-id>', now + 400_000), 0);
});

console.log('\n── ② 升档护栏：不升回正在报错 / 已满载的档 ──');
check('目标档安静期内有过任何失败 → 拒绝', () => {
  const now = Date.now();
  const r = upgradeGuardDecision({ lastBadAt: now - 60_000, now, quietAfterFailMs: 600_000 });
  assert.strictEqual(r.allow, false);
  assert.match(r.why, /安静期/);
});
check('失败已过安静期 → 放行', () => {
  const now = Date.now();
  assert.strictEqual(upgradeGuardDecision({ lastBadAt: now - 700_000, now, quietAfterFailMs: 600_000 }).allow, true);
});
check('没失败过 / enabled=false → 放行', () => {
  assert.strictEqual(upgradeGuardDecision({ lastBadAt: 0 }).allow, true);
  assert.strictEqual(upgradeGuardDecision({ enabled: false, lastBadAt: Date.now() }).allow, true);
});
check('档位并发满 → 拒绝', () => {
  const r = upgradeGuardDecision({ tierLoad: 2, tierCap: 2, provLoad: 0, provCap: 0 });
  assert.strictEqual(r.allow, false);
  assert.match(r.why, /档并发已满/);
});
check('账号并发满 → 拒绝（智谱 1302 是账户级）', () => {
  const r = upgradeGuardDecision({ tierLoad: 0, tierCap: 2, provLoad: 2, provCap: 2 });
  assert.strictEqual(r.allow, false);
  assert.match(r.why, /账号并发已满/);
});
check('未配并发上限（cap=0）不凭空发明限制；关掉检查也不拦', () => {
  assert.strictEqual(upgradeGuardDecision({ tierLoad: 99, tierCap: 0, provLoad: 99, provCap: 0 }).allow, true);
  assert.strictEqual(upgradeGuardDecision({ checkConcurrency: false, tierLoad: 9, tierCap: 2 }).allow, true);
});
check('lastBadAtOf 只数失败事件且取最近一条', () => {
  const now = Date.now();
  const s = { events: [
    { t: now - 5000, kind: 'ok' },
    { t: now - 4000, kind: 'throttle' },
    { t: now - 1000, kind: 'other' },
  ] };
  assert.strictEqual(lastBadAtOf(s), now - 1000);
  assert.strictEqual(lastBadAtOf(null), 0);
});

console.log('\n── ③ 日切自动解禁：只认「明确按日重置」的文本 ──');
check('daily_requests / 700/700 requests today / 今日请求数 → true', () => {
  assert.strictEqual(isDailyResetFailure('429: daily request quota exceeded (700/700 requests today)'), true);
  assert.strictEqual(isDailyResetFailure('daily_requests limit reached'), true);
  assert.strictEqual(isDailyResetFailure('今日请求数已用尽'), true);
});
check('余额不足 / 一次性资源包 402 / 分钟级限流 → false（不能每天白撞一次 402）', () => {
  assert.strictEqual(isDailyResetFailure('Insufficient Balance，请充值'), false);
  assert.strictEqual(isDailyResetFailure('402 Usage limit reached'), false);
  assert.strictEqual(isDailyResetFailure('8 requests per minute'), false);
  assert.strictEqual(isDailyResetFailure('该模型免费额度已用尽'), false);
});

console.log('\n── ④ 线上接线与硬约束 ──');
const read = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');
const modelFailure = read('bridge-model-failure.js');
const smartRegulate = read('bridge-smart-regulate.js');
const upgradeTarget = read('bridge-upgrade-target.js');
const allSrc = [modelFailure, smartRegulate, upgradeTarget, read('bridge-stage-03.js'),
  read('bridge-evaluate-upgrade-all.js'), read('bridge-is-tier-quarantined.js'),
  read('bridge-release-tier-quarantine.js'), read('bridge-quarantine-tier-until.js')].join('\n');

check('失败路径真的调了 reactive smartRegulate，且换档后立刻切会话模型', () => {
  const i = modelFailure.indexOf('const react = shouldReactToTierFailure({');
  assert.ok(i >= 0, 'handleModelFailure ④ 里没接失败即时复评');
  const seg = modelFailure.slice(i, i + 1800);
  assert.ok(seg.includes('smartRegulate(key, { reactive: true })'), '没走即时复评入口');
  assert.ok(seg.includes('ensureChatModel(sessionId, key)'), '改了光标却没立刻切当前会话');
  assert.ok(seg.includes('switchAway('), '链上没更健康的档时必须仍走原有降级');
});
check('smartRegulate 支持 reactive：强制压低当前档分数 + 缩短防抖', () => {
  assert.ok(/function smartRegulate\(key, opts = \{\}\)/.test(smartRegulate), '薄壳签名没开 opts');
  assert.ok(smartRegulate.includes('sc.avoidBelow - 1'), 'reactive 没把当前档压到 avoidBelow 以下');
  assert.ok(smartRegulate.includes('adaptiveRegulateCfg().reactiveMinDwellMs'), 'reactive 没缩短防抖');
});
check('升档路径接了护栏，且一轮最多升 1 个会话', () => {
  assert.ok(upgradeTarget.includes('upgradeGuardDecision({'), 'pickUpgradeTarget 没接升档护栏');
  assert.ok(upgradeTarget.includes('tierLoadSnapshot()'), '没检查档位并发');
  assert.ok(allSrc.includes('if (upgraded.length >= maxPerRound) break;'), '没限制每轮升档数量');
});
check('隔离到期清 strikes / failAt，探针恢复也清安静期', () => {
  assert.ok(/tierQuotaStrikes\.delete\(tier\);\s+modelTierFailAt\.delete\(tier\);/.test(allSrc), '到期解禁没清计数');
  const relSeg = allSrc.slice(allSrc.indexOf('function releaseTierQuarantine('),
    allSrc.indexOf('function quarantineTierUntil('));
  assert.ok(relSeg.includes('modelTierFailAt.delete(tier)'), '探针恢复路径漏了');
});
check('config.json 的 adaptiveRegulate 参数齐全且为正', () => {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const ad = c.dsh?.adaptiveRegulate;
  assert.ok(ad && ad.enabled === true, '自适应调控必须启用');
  for (const k of ['badWindowMs', 'badThreshold', 'ownFailThreshold', 'reactiveMinDwellMs',
    'upgradeQuietAfterFailMs', 'upgradeMaxPerRound']) {
    assert.ok(Number(ad[k]) > 0, `${k} 必须为正数`);
  }
  assert.strictEqual(ad.upgradeMaxPerRound, 1);
});
check('硬约束没被绕过：hfapi 已摘除 / neverPaid / 群聊禁付费', () => {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  assert.ok(!c.dsh.modelChainPolicy.protectedProviders.some((x) => /hfapi/i.test(String(x))), 'hfapi 已从保护名单摘除');
  assert.strictEqual(c.dsh.smartRegulate.neverPaid, true);
  assert.strictEqual(c.dsh.smartRegulate.respectProtected, true);
  assert.strictEqual(c.dsh.modelChainPolicy.kindCeiling.group, 'before-paid');
  assert.ok(allSrc.includes('if (isProtectedProvider(providerOf(tier))) {'), 'quarantineTier 的保护名单早退还在');
});
check('32K 小窗口档不在群聊免费段（避免 1261 循环）', () => {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const chain = c.dsh.modelChain.map((t) => `${t.provider}/${t.model}`);
  const paid = new Set(c.dsh.modelChainPolicy.paidTiers || []);
  const paidProv = c.dsh.modelChainPolicy.paidProviders || [];
  const groupFree = chain.filter((t) => !paid.has(t) && !paidProv.includes(t.split('/')[0]));
  groupFree.forEach((t, i) => {
    const w = Number(c.dsh.modelWindows?.[t] || 0);
    if (w >= 124 * 1024) return;
    assert.ok(w === 0 && i === groupFree.length - 1 && t.startsWith('our-free-model/'), `${t} 窗口太小`);
  });
  assert.ok(!(c.dsh.privateChain || []).some((t) => t.provider === 'siliconflow'), '私聊链不再含 32K 小窗档');
});

console.log(`\n自适应调控回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
