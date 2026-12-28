/**
 * 模型降级链离线测试。
 *
 * 背景（2026-10-29）：用户要求模型调用优先级固定为
 *   免费模型（智谱 glm-4.5-flash / hfapi 免费 hy3）→ 百炼抵扣券 → hfapi 付费 → 本人 deepseek 账号（最后兜底）。
 * DSH 的 compaction.modelPolicies 是按 provider/model 精确匹配阈值的表，不构成降级链；
 * provider 层也没有 fallback 配置。所以降级实现在桥接的 resolveSessionModel / advanceModelChain。
 *
 * 覆盖：链头优先、逐级降级、链尾返回 null、inherit 不绕过链、降级超时回链头、未配链时回退单模型。
 */
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0;
let fail = 0;
const out = [];
function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) pass++; else fail++;
  out.push(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `（期望 ${expected}，实际 ${actual}）`}`);
}

const CHAIN = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
  { provider: 'hfapi', model: 'glm-5.3-flash' },
  { provider: 'deepseek-account', model: 'deepseek-flash' },
];
const KEY = 'private:123';
const label = (picked) => `${picked.provider}/${picked.model}`;

let bridge, legacy, inheritPick;
try {
bridge = await bridgeHarness({
  config: {
    dsh: {
      authToken: 'fixture-only',
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'low',
      modelChain: CHAIN,
      // 刻意留一条 inherit：配了链时它必须被跳过，不能把模型拉回默认档。
      modelOverrides: [{ prefix: 'private:', inherit: true }],
    },
  },
});

// ── 1. 链头优先：免费模型打头，且不被 dsh.provider/model 抢走 ─────────
const first = bridge.resolveSessionModel(KEY);
check('首次唤醒走免费链头 zhipu/glm-4.5-flash', label(first), 'zhipu/glm-4.5-flash');
check('来源标记为 chain[0]', first.source, 'chain[0]');
check('inherit 不会把模型拉回 dsh 默认（deepseek-account）', Boolean(first.inherit), false);

// ── 2. 逐级降级：免费 → 免费备份 → 百炼 → hf 付费 → 账号 ──────────────
const second = bridge.advanceModelChain(KEY, '容量不足');
check('第 1 次降级 → hfapi 免费 hy3', second ? `${second.provider}/${second.model}` : 'null', 'hfapi/hy3');
check('降级后 resolveSessionModel 跟着走', label(bridge.resolveSessionModel(KEY)), 'hfapi/hy3');

const third = bridge.advanceModelChain(KEY, '容量不足');
check('第 2 次降级 → 百炼抵扣券', third ? `${third.provider}/${third.model}` : 'null', 'bailian/deepseek-v4.1-flash');

const fourth = bridge.advanceModelChain(KEY, '容量不足');
check('第 3 次降级 → hfapi 付费 glm-5.3', fourth ? `${fourth.provider}/${fourth.model}` : 'null', 'hfapi/glm-5.3-flash');

const fifth = bridge.advanceModelChain(KEY, '容量不足');
check('第 4 次降级 → 最后兜底 deepseek 账号', fifth ? `${fifth.provider}/${fifth.model}` : 'null', 'deepseek-account/deepseek-flash');

// ── 3. 链尾不再前进 ─────────────────────────────────────────────────
check('链尾再降级返回 null', bridge.advanceModelChain(KEY, '容量不足'), null);
check('链尾仍是 deepseek 账号', label(bridge.resolveSessionModel(KEY)), 'deepseek-account/deepseek-flash');
check('游标停在链尾下标 4', bridge.modelChainCursor.get(KEY), 4);

// ── 4. 游标按会话隔离 ───────────────────────────────────────────────
check('另一会话不受影响，仍在链头', label(bridge.resolveSessionModel('private:999')), 'zhipu/glm-4.5-flash');

// ── 5. 还原链头（降级超时后回到免费模型）────────────────────────────
// 2026-11-02 起语义变了：不再盲跳链头，只升到「真正冷却过」的最靠前档位
// （否则链头还挂着 429 就会被立刻再降一格，表现为「只会降不会升」）。
// 所以这里必须让各档的失败时间也一起过期，才是「30 分钟前失败、现在已恢复」的真实场景。
bridge.modelChainDemotedAt.set(KEY, Date.now() - 31 * 60_000);
if (bridge.modelTierFailAt) {
  for (const k of bridge.modelTierFailAt.keys()) bridge.modelTierFailAt.set(k, Date.now() - 31 * 60_000);
}
bridge.maybeRestoreModelChain?.(KEY);
check('降级满 30 分钟且各档已冷却 → 回到链头', label(bridge.resolveSessionModel(KEY)), 'zhipu/glm-4.5-flash');

// ── 6. 未配链时回退单模型（保持旧行为）──────────────────────────────
legacy = await bridgeHarness({
  config: {
    dsh: { authToken: 'fixture-only', provider: 'zhipu', model: 'glm-4.5-flash', reasoningEffort: 'low' },
  },
});
check('未配 modelChain 时用 dsh.provider/model', label(legacy.resolveSessionModel('private:123')), 'zhipu/glm-4.5-flash');
check('未配链时 advanceModelChain 返回 null', legacy.advanceModelChain('private:123', 'x'), null);

inheritPick = await bridgeHarness({
  config: {
    dsh: { authToken: 'fixture-only', modelOverrides: [{ prefix: 'private:', inherit: true }] },
  },
});
check('未配链时 inherit 仍然 inherit', inheritPick.resolveSessionModel('private:123').inherit, true);
} finally {
  if (bridge) await bridge.close();
  if (legacy) await legacy.close();
  if (inheritPick) await inheritPick.close();
}

console.log(out.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
