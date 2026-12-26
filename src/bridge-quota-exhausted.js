// 第 74 刀：把 handleModelFailure 的「① 账号级额度耗尽」处理块搬出。
// 原文 src/bridge.js L19163~L19202（40 行），依赖 17 个。
//
// 语义：某档返回 LongCat 402 / 智谱 1113 / 余额不足 → 隔离整个 provider 到次日并立刻换档。
// 压缩路径（compactionFailed）特殊：死的是摘要档，会话档没坏，所以隔离摘要档后原地重试。
import { compactQuotaStreak } from './bridge-state.js';
import { logThrottled } from './bridge-log.js';

export function createQuotaExhaustedHandler({
  isTierQuotaExhausted,
  quarantineTier,
  quotaMonitorState,
  refreshAutoPromotion,
  recoverPromptOverflow,
}) {
  return function handleQuotaExhausted({
    penaltyName,
    penaltyTier,
    failedTier,
    compactionFailed,
    key,
    msg,
    switchAway,
  }) {
    if (penaltyName) quarantineTier(penaltyName, msg);
    // 2026-11-19：额度真的见底时，立刻把这一池的实时余额记成 0 并重算促销，
    // 否则促销方案里「临期富余」还按早上签到的 50 分算，会把没积分的档一直顶在链首。
    // 2026-11-20：必须用**归因后的档**（penaltyTier），不能用 failedTier ——
    // 压缩失败时会话档是 zhipu，真回额度错误的是摘要档 qoder，拿会话档去记 0
    // 会把一个还有额度的免费池打成「没积分」，促销立刻换人。
    try {
      const deadProvider = String(penaltyTier?.provider || failedTier?.provider || '').trim();
      if (deadProvider) {
        for (const [t, v] of Object.entries(quotaMonitorState?.tiers || {})) {
          if (String(t).split('/')[0] !== deadProvider) continue;
          v.balance = 0;
          v.balanceLive = true;
          v.balanceCacheAt = Date.now();
        }
        refreshAutoPromotion('额度耗尽');
      }
    } catch { /* 促销重算失败不影响换档 */ }
    // 2026-11-20：压缩路径的额度耗尽 → 死的是**摘要档**，会话档没坏。
    // 旧版照样 switchAway('额度耗尽')，把好好的 zhipu 一路降到链尾；
    // 更要命的是摘要档从没进隔离，于是每次重试都撞同一面墙（群聊「连续失败好几轮」）。
    // 现在：隔离摘要档（上面已做）+ 原地重试，摘要改走 housekeeping 链的下一个活档。
    if (compactionFailed) {
      const prev = compactQuotaStreak.get(key);
      const n = prev && Date.now() - Number(prev.at || 0) < 10 * 60_000 ? Number(prev.count || 0) + 1 : 1;
      compactQuotaStreak.set(key, { count: n, at: Date.now() });
      if (n >= 3) {
        compactQuotaStreak.delete(key);
        const reset = recoverPromptOverflow(key);
        logThrottled(`compact-quota-reset:${key}`, 60_000,
          `[modelChain] ${key} 压缩摘要档连续 ${n} 次额度耗尽（${penaltyName || '认不出摘要档'}）→ ${reset ? '已静默换新会话（归档记忆不丢）' : '10 分钟内刚换过会话，等人看一眼'}`);
        return { switched: null, reason: '压缩摘要档持续额度耗尽' };
      }
      logThrottled(`compact-quota:${key}`, 60_000,
        `[modelChain] ${key} 压缩摘要档 ${penaltyName || '(链上无此厂商，未罚任何档)'} 额度耗尽 → 会话档不动，隔离摘要档后重试（第 ${n}/3 次）`);
      return { switched: null, reason: '压缩摘要档额度耗尽', waitMs: 30_000 };
    }
    return switchAway('额度耗尽');
  };
}