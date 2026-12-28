// test-quota-exhausted.mjs —— 第 74 刀：createQuotaExhaustedHandler 直测
// 覆盖：普通额度耗尽换档、压缩摘要档 1~2 次原地重试、3 次换会话、penaltyName 为空不隔离 provider。
import { createQuotaExhaustedHandler } from '../src/bridge-quota-exhausted.js';
import { compactQuotaStreak } from '../src/bridge-state.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

compactQuotaStreak.clear();

const makeDeps = (over = {}) => {
  const calls = [];
  const rec = (name) => (...a) => { calls.push([name, ...a]); };
  const deps = {
    isTierQuotaExhausted: () => true,
    quarantineTier: rec('quarantineTier'),
    quotaMonitorState: { tiers: { 'zhipu/glm-5': { balance: 50 }, 'qoder/sum': { balance: 30 }, 'other/x': { balance: 9 } } },
    refreshAutoPromotion: rec('refreshAutoPromotion'),
    recoverPromptOverflow: () => true,
    ...over,
  };
  return { deps, names: () => calls.map((c) => c[0]), calls };
};

// 1. 普通额度耗尽：隔离 + 余额归 0 + 换档
{
  const { deps, names } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: 'zhipu/glm-5', penaltyTier: { provider: 'zhipu' }, failedTier: null, compactionFailed: false, key: 'k', msg: 'quota', switchAway: (why) => ({ switched: 'next', why }) });
  await okA(r && r.switched === 'next' && r.why === '额度耗尽', '普通：走 switchAway');
  await okA(names().includes('quarantineTier'), '普通：隔离档');
  await okA(deps.quotaMonitorState.tiers['zhipu/glm-5'].balance === 0, '普通：本池余额归 0');
  await okA(deps.quotaMonitorState.tiers['qoder/sum'].balance === 30, '普通：别家余额不动');
  await okA(names().includes('refreshAutoPromotion'), '普通：重算促销');
}

// 2. penaltyName 为空：不隔离档，但仍归 0 + 换档
{
  const { deps, names } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: '', penaltyTier: { provider: 'zhipu' }, failedTier: null, compactionFailed: false, key: 'k', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(!names().includes('quarantineTier'), '空档名：不隔离档');
  await okA(deps.quotaMonitorState.tiers['zhipu/glm-5'].balance === 0, '空档名：仍按 provider 归 0');
  await okA(r.switched === 'next', '空档名：仍换档');
}

// 3. 压缩摘要档第 1 次：原地重试 30s
{
  compactQuotaStreak.clear();
  const { deps } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: 'qoder/sum', penaltyTier: { provider: 'qoder' }, failedTier: null, compactionFailed: true, key: 'ck', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(r.switched === null && r.waitMs === 30_000, '压缩第1次：原地重试 30s');
  await okA(compactQuotaStreak.get('ck')?.count === 1, '压缩第1次：计数 1');
}

// 4. 压缩摘要档第 2 次：仍原地重试
{
  const { deps } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: 'qoder/sum', penaltyTier: { provider: 'qoder' }, failedTier: null, compactionFailed: true, key: 'ck', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(r.switched === null && r.waitMs === 30_000, '压缩第2次：仍原地重试');
  await okA(compactQuotaStreak.get('ck')?.count === 2, '压缩第2次：计数 2');
}

// 5. 压缩摘要档第 3 次：恢复会话并停
{
  let recovered = 0;
  const { deps } = makeDeps({ recoverPromptOverflow: () => { recovered++; return true; } });
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: 'qoder/sum', penaltyTier: { provider: 'qoder' }, failedTier: null, compactionFailed: true, key: 'ck', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(r.switched === null && r.reason === '压缩摘要档持续额度耗尽', '压缩第3次：停并说明原因');
  await okA(recovered === 1, '压缩第3次：调 recoverPromptOverflow');
  await okA(!compactQuotaStreak.has('ck'), '压缩第3次：计数清零');
}

// 6. 超过 10 分钟的旧计数不累加
{
  compactQuotaStreak.clear();
  compactQuotaStreak.set('old', { count: 2, at: Date.now() - 11 * 60_000 });
  const { deps } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: 'qoder/sum', penaltyTier: { provider: 'qoder' }, failedTier: null, compactionFailed: true, key: 'old', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(r.waitMs === 30_000, '旧计数：窗口外重新计为 1，仍原地重试');
  await okA(compactQuotaStreak.get('old')?.count === 1, '旧计数：重置为 1');
}

// 7. failedTier 兜底：penaltyTier 为空时用 failedTier 的 provider
{
  const { deps } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  h({ penaltyName: '', penaltyTier: null, failedTier: { provider: 'other' }, compactionFailed: false, key: 'k', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(deps.quotaMonitorState.tiers['other/x'].balance === 0, '兜底：failedTier provider 也归 0');
}

// 8. 促销重算抛异常不阻断换档
{
  const { deps } = makeDeps({ refreshAutoPromotion: () => { throw new Error('promo boom'); } });
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: 'zhipu/glm-5', penaltyTier: { provider: 'zhipu' }, failedTier: null, compactionFailed: false, key: 'k', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(r && r.switched === 'next', '促销异常：仍换档');
}

// 9. 无匹配 provider：原行为仍会重算促销（deadProvider 非空即重算），但没有任何档被改
{
  const { deps, names } = makeDeps();
  const h = createQuotaExhaustedHandler(deps);
  const r = h({ penaltyName: '', penaltyTier: { provider: 'nobody' }, failedTier: null, compactionFailed: false, key: 'k', msg: 'quota', switchAway: () => ({ switched: 'next' }) });
  await okA(names().includes('refreshAutoPromotion'), '无匹配：原行为仍重算促销');
  await okA(deps.quotaMonitorState.tiers['other/x'].balance === 9, '无匹配：无档被改');
  await okA(r.switched === 'next', '无匹配：仍换档');
}

console.log(`✓ ${n} 条断言全部通过`);