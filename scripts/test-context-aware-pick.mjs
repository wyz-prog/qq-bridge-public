/**
 * 上下文体积感知选档回归（2026-11-04）
 *
 * 事故背景：私聊每次唤醒都被派到 chain[2] zhipu/glm-4.5-flash（窗口 131072），
 * 而实测单次请求输入已经到 126,962（97%），下一条消息必然 1261。
 * 老逻辑只在「已经 1261 之后」才做窗口感知纠正 —— 每条消息先白撞一次墙，
 * 撞两次还会把会话退役（表现为「鱼失忆」）。
 *
 * 这里锁住三件事：
 *   ① 上下文装得下当前档 → 一律不动（不许来回跳，破坏缓存命中）
 *   ② 装不下 → 直接跳到够用的档，而不是先撞墙
 *   ③ 全链都装不下 → 取窗口最大的可用档
 */
import { bridgeHarness } from './audit-bridge-harness.mjs';

const h = await bridgeHarness({});
const {
  cfg,
  chainIndexForContext,
  modelChainCursor, modelChainDemotedAt, modelTierFailAt, modelTierQuarantine, modelTierCooldown,
  quotaMonitorState, chainPolicy, pickUpgradeTarget,
} = h;

let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? `  ← ${extra}` : ''}`); }
};

const NOW = Date.now();
const HOUR = 3600_000;

// 与生产一致的形状：4.5 是 131K，qwen-flash 是 1M
cfg.dsh.modelChain = [
  { provider: 'longcat', model: 'LongCat-2.5-Preview' },
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'bailian', model: 'qwen-flash' },
];
cfg.dsh.modelWindows = {
  'longcat/LongCat-2.5-Preview': 1_000_000,
  'zhipu/glm-4.5-flash': 131_072,
  'hfapi/hy3': 197_000,
  'bailian/qwen-flash': 1_000_000,
};
cfg.dsh.modelChainPolicy = { ...(cfg.dsh.modelChainPolicy || {}), contextPreferRatio: 1.6 };

const key = 'private:<qq-id>';
function clearAll() {
  modelChainCursor.clear();
  modelChainDemotedAt.clear();
  modelTierFailAt.clear();
  modelTierQuarantine.clear();
  modelTierCooldown.clear();
  if (quotaMonitorState?.tiers) for (const k of Object.keys(quotaMonitorState.tiers)) delete quotaMonitorState.tiers[k];
}
const idleLongcat = () => modelTierQuarantine.set('longcat/LongCat-2.5-Preview', NOW + 3 * 24 * HOUR);

// ── 1. 事故复现：12.7 万上下文，光标在 131K 档 ──────────────
clearAll();
idleLongcat();
modelChainCursor.set(key, 1); // chain[1] zhipu/glm-4.5-flash (131K)
let idx = chainIndexForContext(key, 126_962);
check('12.7 万上下文不再派给 131K 的 4.5（本次事故）', idx !== 1, `index=${idx}`);
check('  而是直接跳到装得下的 1M 档', idx === 3, `index=${idx}`);
check('  跳档后光标同步写回（不必每次重算）', modelChainCursor.get(key) === 3, String(modelChainCursor.get(key)));

// ── 2. 装得下就绝不乱动 ────────────────────────────────
clearAll();
idleLongcat();
modelChainCursor.set(key, 1);
idx = chainIndexForContext(key, 30_000);
check('3 万上下文留在 131K 档（不无谓跳档）', idx === 1, `index=${idx}`);
check('  光标保持原位', modelChainCursor.get(key) === 1, String(modelChainCursor.get(key)));

// 边界：131072 × 1.6 = 209715，刚好等于阈值时仍算装得下
clearAll();
idleLongcat();
modelChainCursor.set(key, 1);
idx = chainIndexForContext(key, Math.floor(131_072 / 1.6));
check('恰好贴到余量阈值时仍留在原档（边界不跳）', idx === 1, `index=${idx}`);

// ── 3. 中间有够用的档就不跳到最大 ──────────────────────────
clearAll();
idleLongcat();
modelChainCursor.set(key, 1);
// 12 万 × 1.6 = 19.2 万 → hy3(197K) 装得下，qwen-flash 也装得下，应取更靠前的 hy3
idx = chainIndexForContext(key, 120_000);
check('有 197K 档够用时优先取它，不跳最大档', idx === 2, `index=${idx}`);

// ── 4. 全链都装不下 → 取窗口最大的 ───────────────────────
clearAll();
idleLongcat();
modelChainCursor.set(key, 1);
idx = chainIndexForContext(key, 2_000_000);
check('200 万上下文 → 取窗口最大的可用档', idx === 3, `index=${idx}`);

// ── 5. 隔离档不能被选中 ─────────────────────────────────
clearAll();
modelChainCursor.set(key, 0);
modelTierQuarantine.set('bailian/qwen-flash', NOW + 24 * HOUR);
idx = chainIndexForContext(key, 500_000);
check('1M 档被隔离时不选它', cfg.dsh.modelChain[idx].model !== 'qwen-flash', `index=${idx}`);

// ── 6. 上下文未知时完全保持原行为 ────────────────────────
clearAll();
idleLongcat();
modelChainCursor.set(key, 1);
idx = chainIndexForContext(key, 0);
check('上下文未知（ctx=0）→ 沿用光标档，不做窗口判断', idx === 1, `index=${idx}`);

// ── 7. 大窗口档自己装得下就不动 ──────────────────────────
clearAll();
modelChainCursor.set(key, 3); // qwen-flash 1M
idx = chainIndexForContext(key, 900_000);
check('1M 档装 90 万仍留在原地', idx === 3, `index=${idx}`);

// ── 8. 余量比例确实来自策略，不是写死 ────────────────────
clearAll();
idleLongcat();
modelChainCursor.set(key, 1);
const savedRatio = chainPolicy().contextPreferRatio;
cfg.dsh.modelChainPolicy = { ...cfg.dsh.modelChainPolicy, contextPreferRatio: 1.0 };
// 12 万 × 1.0 = 12 万 < 131072 → 131K 档「装得下」，不跳
idx = chainIndexForContext(key, 120_000);
check('余量比例调成 1.0 后 12 万不再跳档（比例真的生效）', idx === 1, `index=${idx}`);
cfg.dsh.modelChainPolicy = { ...cfg.dsh.modelChainPolicy, contextPreferRatio: savedRatio };

// ── 9. 升档同样要看窗口（否则会从 1M 被拉回 131K，再撞 1261）────────
// 场景还原：longcat(1M) 被隔离（实测真的隔离了 2.9 天），光标在 qwen-flash(1M)，
// 唯一还能升的只剩 chain[1] glm-4.5(131K) —— 这时绝不能升。
clearAll();
idleLongcat();
modelChainCursor.set(key, 3); // qwen-flash 1M
let up = pickUpgradeTarget(key, 3, 165_000);
check('16.5 万上下文时拒绝从 1M 升回 131K（本次打转的根因）', up === -1, `target=${up}`);
// 同为 1M 的档升上去无害：longcat 没被隔离时应该允许
clearAll();
modelChainCursor.set(key, 3);
up = pickUpgradeTarget(key, 3, 165_000);
check('同为 1M 的 longcat 仍可升（不是一刀切禁升）', up === 0, `target=${up}`);
// 上下文小的时候仍然可以升回前面更划算的档
clearAll();
idleLongcat();
modelChainCursor.set(key, 3);
up = pickUpgradeTarget(key, 3, 20_000);
check('2 万上下文时允许升回前面的档（升档本身没被废掉）', up >= 0, `target=${up}`);
// 上下文未知时不拦（保持旧行为）
clearAll();
idleLongcat();
modelChainCursor.set(key, 3);
up = pickUpgradeTarget(key, 3, 0);
check('上下文未知时升档不做窗口拦截', up >= 0, `target=${up}`);

console.log(`\n上下文感知选档回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
