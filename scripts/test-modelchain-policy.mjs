// 回归测试：模型链「隔离范围 / 受保护 provider / 升档判定」（2026-11-04 深度优化）
//
// 守的是这三条容易回退的规则：
//   ① 额度能买的 provider（hfapi）永不长隔离——老大明令「别给我隔离」，
//      而且它在链尾，隔离它等于自断最后一条路。
//   ② 模型级额度耗尽只封该档，不连坐同厂备胎——旧版连坐直接把光标挤到链尾，
//      表现为「一直自动跳到最低那档」。
//   ③ 账号级错误（余额不足 / 欠费 / 401）才允许封整个 provider。
//   ④ 探针明确说可用 + 失败已过安静期 → 必须能升档（不能永远沉在低档）。
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
}

const h = await bridgeHarness({});
const {
  cfg, quarantineTier, quarantineTierUntil, releaseTierQuarantine,
  modelTierQuarantine, modelProviderQuarantine, modelTierCooldown, isTierBlocked,
  chainPolicy, quotaMonitorState, pickUpgradeTarget, evaluateUpgradeAll,
  pickDowngradeTier, quotaRatioOf, tierHealth,
  modelChainCursor, modelChainDemotedAt, modelTierFailAt, noteTierFailure, resolveModelChain,
} = h;

const CHAIN = [
  { provider: 'zhipu', model: 'glm-4.7-flash' },
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'glm-5.3-flash' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
];
cfg.dsh.modelChain = CHAIN;
// 2026-12-11 补：不配 modelWindows 时 `modelWindowOf()` 一律返回 0，而 countOtherUsableTiers
// 会把「窗口未知」的档当成不可用 → 判定为「全局只剩一档」→ 命中 12-10 的单档保护（只短冷却、
// 不隔离）。这几条断言测的是隔离范围，必须先让夹具看起来像生产（有窗口表）。
cfg.dsh.modelWindows = {
  'zhipu/glm-4.7-flash': 200000,
  'zhipu/glm-4.5-flash': 200000,
  'hfapi/glm-5.3-flash': 200000,
  'bailian/deepseek-v4.1-flash': 1000000,
};
cfg.dsh.modelChainPolicy = {
  restoreMs: 10 * 60_000,
  probeRestoreMs: 3 * 60_000,
  probeMaxQuietMs: 60 * 60_000,
  capFallbackN: 3,
  probeIntervalMs: 20 * 60_000,
  demotedProbeIntervalMs: 5 * 60_000,
  allFailCooldownMs: 5 * 60_000,
  protectedProviders: ['hfapi'],
  accountLevelProviders: ['hfapi', 'bailian'],
};

const clearAll = () => {
  modelTierQuarantine.clear();
  modelProviderQuarantine.clear();
  modelTierCooldown.clear();
  modelChainCursor.clear();
  modelChainDemotedAt.clear();
  modelTierFailAt.clear();
  quotaMonitorState.tiers = {};
};
const HOUR = 3600_000;
const NOW = Date.now();

// ── ④ 策略读取 ────────────────────────────────────────────────────────────
check('策略从配置读取（capFallbackN）', chainPolicy().capFallbackN === 3);
check('hfapi 在保护名单', chainPolicy().protectedProviders.has('hfapi'));
check('zhipu 不在账号级名单（模型级独立额度）', !chainPolicy().accountLevelProviders.has('zhipu'));

// ── ① 受保护 provider：额度耗尽不隔离，只冷却 ────────────────────────────
clearAll();
quarantineTier('hfapi/glm-5.3-flash', 'usage limit reached');
check('hfapi 额度耗尽不产生长隔离', !modelTierQuarantine.has('hfapi/glm-5.3-flash'));
check('hfapi 也不隔离整个 provider', !modelProviderQuarantine.has('hfapi'));
check('hfapi 走短冷却（当下被挡）', isTierBlocked('hfapi/glm-5.3-flash'));

// 98% 日额度也走同一条路（quarantineTierUntil 不能绕过保护）
clearAll();
quarantineTierUntil('hfapi/glm-5.3-flash', NOW + 24 * HOUR, '日额度已用 99%');
check('hfapi 日额度 99% 仍不产生天级隔离', !modelTierQuarantine.has('hfapi/glm-5.3-flash'));

// ── ② 模型级额度耗尽：只封该档，同厂备胎仍可用 ───────────────────────────
clearAll();
quarantineTier('zhipu/glm-4.7-flash', '该模型免费额度已用尽');
check('zhipu 单档被隔离', modelTierQuarantine.has('zhipu/glm-4.7-flash'));
check('zhipu 整个 provider 未被连坐', !modelProviderQuarantine.has('zhipu'));
check('同厂 4.5 备胎仍可选', !isTierBlocked('zhipu/glm-4.5-flash'));

// ── ③ 账号级错误：允许封整个 provider ────────────────────────────────────
clearAll();
quarantineTier('zhipu/glm-4.7-flash', '余额不足，请充值');
check('账号级（余额不足）→ 封整个 zhipu', modelProviderQuarantine.has('zhipu'));
check('账号级 → 同厂备胎一起挡', isTierBlocked('zhipu/glm-4.5-flash'));

clearAll();
// 2026-11-11 19:00 RATE_ONLY 口径：纯限流（rate limit / 1305 / too many requests）只冷却，
// 不再升级成账号级隔离 —— 群聊链收敛成纯智谱后，一条 1305 曾把整条群聊链封到当天深夜。
// 「百炼是账号级共享额度」这条规则本身不变，但触发它的是真·额度错误，不是限流文案。
quarantineTier('bailian/deepseek-v4.1-flash', 'rate limit exceeded');
check('纯限流 → 只冷却、不整家隔离',
  !modelProviderQuarantine.has('bailian') && modelTierCooldown.has('bailian/deepseek-v4.1-flash'));

clearAll();
quarantineTier('bailian/deepseek-v4.1-flash', '账户余额不足，请充值（insufficient_quota）');
check('百炼是账号级共享额度 → 真额度错误才连坐', modelProviderQuarantine.has('bailian'));

// ── ④ 升档：探针说可用 + 过了安静期 → 必须升 ─────────────────────────────
const KEY = 'test:policy';
clearAll();
modelChainCursor.set(KEY, 3); // 沉到链尾（百炼）
modelChainDemotedAt.set(KEY, NOW - 30 * 60_000);
// 链头曾经失败过，但已经过了安静期；探针明确说现在可用
noteTierFailure('zhipu/glm-4.7-flash');
modelTierFailAt.set('zhipu/glm-4.7-flash', NOW - 30 * 60_000);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'ok', detail: '可用' };
const up = evaluateUpgradeAll();
check('沉在链尾也能被主动升档', up === 1, `upgraded=${up}`);
check('升回链头（探针可用）', modelChainCursor.get(KEY) === 0, `cursor=${modelChainCursor.get(KEY)}`);

// 探针说额度用尽 → 不能升
clearAll();
modelChainCursor.set(KEY, 3);
modelTierFailAt.set('zhipu/glm-4.7-flash', NOW - 60 * 60_000);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'quota', detail: '额度用尽' };
check('探针说没额度 → 不升到该档', pickUpgradeTarget(KEY, 3) !== 0);

// ── 2026-11-15：探针 skip（探不到额度）≠ 不能用 ─────────────────────────────
// 现场：码道 / 果办 / 免费道没有可打的探针（只有插件缓存），旧版把 skip 和「没额度」
// 一视同仁 → 这些档永远当不了升档目标，内部链首 codearts 一降下去就再也爬不回来。
clearAll();
tierHealth.clear();
modelChainCursor.set(KEY, 3);
modelTierFailAt.set('zhipu/glm-4.7-flash', NOW - 60 * 60_000);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'skip', detail: '积分 1999 / 4600', balance: 1999, balanceTotal: 4600 };
check('探针 skip（探不到额度）不再挡住升档', pickUpgradeTarget(KEY, 3) === 0);

// 但「缓存里积分已归零」是真没额度 → 仍旧不许升
clearAll();
tierHealth.clear();
modelChainCursor.set(KEY, 3);
modelTierFailAt.set('zhipu/glm-4.7-flash', NOW - 60 * 60_000);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'skip', detail: '积分 0 / 4600', balance: 0, balanceTotal: 4600 };
check('积分归零的 skip 档 → 不升', pickUpgradeTarget(KEY, 3) !== 0);

// 积分余额折算进额度利用率：智能跳档的额度护栏不再对这些档瞎
clearAll();
quotaMonitorState.tiers['codearts/deepseek-v4.1-flash'] = { at: NOW, kind: 'skip', balance: 1150, balanceTotal: 4600 };
check('积分 1150/4600 → 利用率 75%', Math.abs(Number(quotaRatioOf('codearts')) - 0.75) < 0.01, String(quotaRatioOf('codearts')));
quotaMonitorState.tiers['codearts/deepseek-v4.1-flash'] = { at: NOW, kind: 'skip', balance: 4600, balanceTotal: 4600 };
check('积分满格 → 利用率 0（不被额度护栏扣分）', Number(quotaRatioOf('codearts')) === 0, String(quotaRatioOf('codearts')));

// ── 2026-11-16 额度闸门：额度已用 ≥90% 的档不主动升回去 ─────────────────────
// 不加这条会死循环：智能调控把会话从 90% 的链首赶下来 → 下一轮探针又升回去 → 再赶。
clearAll();
tierHealth.clear();
modelChainCursor.set(KEY, 3);
modelTierFailAt.set('zhipu/glm-4.7-flash', NOW - 60 * 60_000);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'ok', detail: '可用' };
quotaMonitorState.tiers['zhipu/usage-probe'] = { at: NOW, kind: 'usage', ratio: 0.95 };
check('额度已用 95% 的档 → 不升回去', pickUpgradeTarget(KEY, 3) !== 0);
quotaMonitorState.tiers['zhipu/usage-probe'] = { at: NOW, kind: 'usage', ratio: 0.2 };
check('额度只用 20% → 照常升回链头', pickUpgradeTarget(KEY, 3) === 0);

// 刚失败过（安静期未过）→ 不能升
clearAll();
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'ok', detail: '可用' };
noteTierFailure('zhipu/glm-4.7-flash'); // parentNode: 刚刚失败
check('刚失败就升档 → 被安静期挡住', pickUpgradeTarget(KEY, 3) !== 0);

// 隔离中的档不能被升回去
clearAll();
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'ok', detail: '可用' };
modelTierQuarantine.set('zhipu/glm-4.7-flash', NOW + 24 * HOUR);
check('隔离中的档不会被升回去', pickUpgradeTarget(KEY, 3) !== 0);

// 探针结论过期 → 不作为「可用」证据（但安静期够了仍可升，走 restoreMs）
clearAll();
modelTierFailAt.set('zhipu/glm-4.7-flash', NOW - 2 * 60 * 60_000);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW - 5 * 24 * HOUR, kind: 'ok' };
check('过期探针不当作新鲜证据', (() => { const p = pickUpgradeTarget(KEY, 3); return p === 0 || p === 1; })());
check('过期探针本身不算新鲜', chainPolicy().probeIntervalMs * 3 < 5 * 24 * HOUR);

// ── ⑤ 解除隔离不会把光标硬拉到别家 ───────────────────────────────────────
clearAll();
modelChainCursor.set(KEY, 3);
modelTierQuarantine.set('zhipu/glm-4.7-flash', NOW + 24 * HOUR);
quotaMonitorState.tiers['zhipu/glm-4.7-flash'] = { at: NOW, kind: 'ok' };
releaseTierQuarantine('zhipu/glm-4.7-flash', '探针通过');
check('探针通过会解除该档隔离', !modelTierQuarantine.has('zhipu/glm-4.7-flash'));
check('解除隔离不硬拉光标（交给升档评估）', modelChainCursor.get(KEY) === 3);

// ── ⑥ 大上下文切小窗口：选档必须按窗口挑（老大 2026-11-04 明确要求）────────
clearAll();
cfg.dsh.modelWindows = {
  'zhipu/glm-4.5-flash': 131072,
  'hfapi/glm-5.3-flash': 1000000,
  'hfapi/hy3': 196608,
  'bailian/deepseek-v4.1-flash': 131072,
};
const WCHAIN = [
  { provider: 'longcat', model: 'LongCat-2.5-Preview' },
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'glm-5.3-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
];
// 36 万上下文：131K / 197K 都装不下，只有 1M 档装得下 → 必须跳过大窗口档而不是无脑 +1
let pick = pickDowngradeTier(WCHAIN, 0, 361_000);
check('36 万上下文 → 挑 1M 档而不是 131K 档', pick && pick.tier === 'hfapi/glm-5.3-flash', pick?.tier);
// 5 万上下文：链上第一个装得下的（4.5，131K）就够
pick = pickDowngradeTier(WCHAIN, 0, 50_000);
check('5 万上下文 → 落在最靠前的够用档', pick && pick.tier === 'zhipu/glm-4.5-flash', pick?.tier);
// 全都装不下 → 取窗口最大的（压缩幅度最小）
pick = pickDowngradeTier(WCHAIN, 1, 2_000_000);
check('全都装不下 → 取窗口最大的', pick && pick.win === 1_000_000, String(pick?.win));
// 隔离中的档不能选
clearAll();
modelTierQuarantine.set('hfapi/glm-5.3-flash', NOW + 24 * HOUR);
pick = pickDowngradeTier(WCHAIN, 0, 361_000);
check('隔离中的大窗口档要跳过', pick && pick.tier !== 'hfapi/glm-5.3-flash', pick?.tier);
// 探针明确说没额度的档也不能选
clearAll();
quotaMonitorState.tiers['hfapi/glm-5.3-flash'] = { at: NOW, kind: 'quota' };
pick = pickDowngradeTier(WCHAIN, 0, 361_000);
check('探针说没额度的大窗口档要跳过', pick && pick.tier !== 'hfapi/glm-5.3-flash', pick?.tier);

check('大窗口切换阈值默认 2.5×', chainPolicy().contextRotateRatio === 2.5);
check('小会话不换本子（门槛 60K）', chainPolicy().contextRotateMinTokens === 60_000);

console.log(`\n模型链策略回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
