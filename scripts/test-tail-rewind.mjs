/**
 * 链尾破尾回绕回归（2026-11-08）。
 *
 * 背景：私聊是「完整链」，旧逻辑规定降级只能往后走。光标一旦滑到链尾，后面没有了 →
 * 判「全链不可用」→ park 5/10/20 分钟，期间所有唤醒被冷却直接拒掉，用户看到的就是
 * 「私聊不理人」。2026-11-08 00:05:39 实测：光标停在 [7] hfapi/glm-5.3-flash，
 * 而 [1] zhipu/glm-4.7-flash 连续两次真实成功、[6] bailian 探针 ok —— 有档不用。
 *
 * 本测试锁住四件事：
 *   ① 没探针佐证时不瞎回绕（保持旧行为，宁可等也不拿真实回合去赌）；
 *   ② 探针 ok 且不脏 → 回绕，且优先链头（免费优先）；
 *   ③ 30 分钟内真实失败 ≥2 次的档不回绕；付费档永不回绕；
 *   ④ 同一会话 60s 内只回绕一次（防乒乓），非链尾的正常降级不受影响。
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
  { provider: 'deepseek-account', model: 'deepseek-flash' },
];
const TAIL = CHAIN.length - 1;
const label = (r) => (r ? `${r.provider}/${r.model}` : 'null');

const bridge = await bridgeHarness({
  config: {
    dsh: {
      authToken: 'fixture-only',
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      modelChain: CHAIN,
      modelChainPolicy: {
        paidTiers: ['deepseek-account/deepseek-flash'],
        paidProviders: ['deepseek-account'],
      },
    },
  },
});

const { advanceModelChain, modelChainCursor, quotaMonitorState, tierHealth, recordTierOutcome } = bridge;
const probeOk = (tier) => { quotaMonitorState.tiers[tier] = { at: Date.now(), kind: 'ok', detail: '可用', ratio: 0 }; };
const probeClear = (tier) => { delete quotaMonitorState.tiers[tier]; };
const probeClearAll = () => { quotaMonitorState.tiers = {}; };
const atTail = (key) => { modelChainCursor.set(key, TAIL); };

try {
// ── 1. 无探针佐证 → 不回绕（旧行为，宁可 park 也别乱撞）──────────────────
const K1 = 'private:<qq-id>';
probeClearAll();
atTail(K1);
check('无探针佐证时链尾降级仍返回 null', label(advanceModelChain(K1, '限流')), 'null');
check('无探针时游标不动，仍停在链尾', modelChainCursor.get(K1), TAIL);

// ── 2. 链头探针 ok → 回绕到免费链头 ────────────────────────────────────
const K2 = 'private:<qq-id>';
atTail(K2);
probeOk('zhipu/glm-4.5-flash');
check('链头探针 ok → 回绕到 zhipu/glm-4.5-flash', label(advanceModelChain(K2, '限流')), 'zhipu/glm-4.5-flash');
check('回绕后游标落到链头 [0]', modelChainCursor.get(K2), 0);

// ── 3. 探针 ok 但 30 分钟内真实失败 ≥2 次 → 不回绕 ──────────────────────
const K3 = 'private:<qq-id>';
atTail(K3);
recordTierOutcome('zhipu/glm-4.5-flash', 'other');
recordTierOutcome('zhipu/glm-4.5-flash', 'other');
check('30 分钟内失败 2 次的档不参与回绕', label(advanceModelChain(K3, '限流')), 'null');
check('被护栏拦下时游标保持链尾', modelChainCursor.get(K3), TAIL);

// ── 4. 付费档永不回绕 ────────────────────────────────────────────────
const K4 = 'private:<qq-id>';
atTail(K4);
probeClearAll();
probeOk('deepseek-account/deepseek-flash');
check('付费档探针 ok 也不回绕过去（不烧老大本人余额）', label(advanceModelChain(K4, '限流')), 'null');
check('付费档被拦后游标保持链尾', modelChainCursor.get(K4), TAIL);

// ── 5. 同一会话 60s 内只回绕一次（防乒乓）──────────────────────────────
const K5 = 'private:<qq-id>';
atTail(K5);
probeClearAll();
tierHealth.delete('zhipu/glm-4.5-flash'); // 清掉上一条用例留下的 2 次失败证据
probeOk('zhipu/glm-4.5-flash');
check('首次回绕成功', label(advanceModelChain(K5, '限流')), 'zhipu/glm-4.5-flash');
atTail(K5);
check('60s 内再次滑到链尾不重复回绕', label(advanceModelChain(K5, '限流')), 'null');

// ── 6. 非链尾的正常降级不受影响 ────────────────────────────────────────
const K6 = 'private:<qq-id>';
probeClearAll();
modelChainCursor.set(K6, 1);
check('非链尾照常往后降一级（不看探针）', label(advanceModelChain(K6, '容量不足')), 'bailian/deepseek-v4.1-flash');
check('非链尾降级后游标 +1', modelChainCursor.get(K6), 2);

// ── 7. 回绕目标健康状态未被污染（护栏②只读不写）──────────────────────
check('护栏判定不新增健康事件（只读）', (tierHealth.get('bailian/deepseek-v4.1-flash') || {}).events?.length ?? 0, 0);

// ── 8. 2026-12-12：光标停在链【中间】但后续全隔离时也要回绕 ──────────────
// 实测 private:<qq-id> 光标停在 [3] raccoon（整厂隔离），后面 4 档也全在隔离/冷却，
// 旧逻辑只在「链尾」才回绕，中间档直接判「往后无可用档」→ 中断私聊 → 用户看到
// 「本轮运行失败 当前请求的额度已用尽」。此时链头 [0] 探针 ok 且可用，却回头无门。
// 修：往后无路时也走 strict 回绕扫全链（同一套护栏：探针 ok + 30min 失败<2 + 并发未满 + 免费段）。
const K7 = 'private:<qq-id>';
probeClearAll();
tierHealth.delete('zhipu/glm-4.5-flash');
modelChainCursor.set(K7, 1); // 链中间，不是链尾
// 把 [1] 之后全部标成隔离/冷却：用 quota kind，pickDowngradeTier 会跳过
for (let i = 2; i < CHAIN.length; i += 1) {
  const t = `${CHAIN[i].provider}/${CHAIN[i].model}`;
  quotaMonitorState.tiers[t] = { at: Date.now(), kind: 'quota', detail: '额度耗尽', ratio: 1 };
}
probeOk('zhipu/glm-4.5-flash'); // 链头可用
const mid = advanceModelChain(K7, '额度耗尽');
check('链中间+后续全隔离+链头探针ok → 回绕到链头（不再中断）', label(mid), 'zhipu/glm-4.5-flash');

} finally {
  await bridge.close();
}
console.log(out.join('\n'));
console.log(`\n链尾回绕回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
