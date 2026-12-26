// 整函数搬出：refreshAutoPromotion（80 行，原 src/bridge.js L13943~L14022）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRefreshAutoPromotion(deps) {
  const log = deps.log;
  const logThrottled = deps.logThrottled;
  const promotionPlanKey = deps.promotionPlanKey;
  const modelChainCursor = deps.modelChainCursor;
  const sessionModelCache = deps.sessionModelCache;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const promotionPolicyCfg = deps.promotionPolicyCfg;
  const maintainPoolLedger = deps.maintainPoolLedger;
  const readPoolLedger = deps.readPoolLedger;
  const computePromotionCandidates = deps.computePromotionCandidates;
  const promotionTierOf = deps.promotionTierOf;
  const isTierBlocked = deps.isTierBlocked;
  const persistAutoPromotion = deps.persistAutoPromotion;
  const schedulePromotionExpiry = deps.schedulePromotionExpiry;
  const saveModelChainState = deps.saveModelChainState;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;
  const getAutoPromotionPlan = deps.getAutoPromotionPlan;
  const setAutoPromotionPlan = deps.setAutoPromotionPlan;

  function refreshAutoPromotion(why = '重算') {
    const pol = promotionPolicyCfg();
    if (!pol.enabled) return getAutoPromotionPlan();
    let cands = [];
    try {
      // 先对账再决策：过期批次/已销完的批次、探针余额都在这步自动落回台账，
      // 所以「明天手动删 batches」这种手尾没有了。
      const ledger = maintainPoolLedger(readPoolLedger(), Date.now(), why);
      cands = computePromotionCandidates(ledger, Date.now(), pol);
    } catch (e) {
      log('⚠️ 自动促销计算失败，本轮保持原方案：' + (e?.message ?? e));
      return getAutoPromotionPlan();
    }
    const picked = [];
    for (const c of cands) {
      if (picked.length >= pol.maxTiers) break;
      const tier = promotionTierOf(c.provider);
      if (!tier) continue;
      // 2026-12-14：促销不许把「正在冷却/隔离」的档顶到链首。
      // 现场 22:54 启动时 dumate 刚连续失败 7 次被临时降级，促销照样把它顶到私聊链首，
      // 下一轮又撞空正文——链序被促销覆盖，等于「越坏越靠前」。
      if (isTierBlocked(tier)) {
        logThrottled(`promo-skip:${tier}`, 10 * 60_000,
          `[modelChain] 促销跳过 ${tier}：该档正在冷却/隔离，不顶链首（等它恢复再参与）`);
        continue;
      }
      picked.push({ ...c, tier });
    }
    const now = Date.now();
    let plan = null;
    if (picked.length) {
      const until = Math.min(Math.min(...picked.map((c) => c.until)), now + pol.maxWindowDays * 86400_000);
      const tiers = picked.map((c) => c.tier);
      plan = {
        at: now, reason: why, until, tiers,
        pools: picked.map((c) => ({
          provider: c.provider, tier: c.tier, balance: c.balance, surplus: c.surplus,
          burn: c.burn, daysLeft: c.daysLeft, batchBalance: c.batchBalance,
          expiresAt: new Date(c.until).toISOString(),
        })),
      };
      for (const k of pol.kinds) plan[k] = { until, tiers: tiers.slice() };
    }
    const prevKey = promotionPlanKey(getAutoPromotionPlan());
    const nextKey = promotionPlanKey(plan);
    setAutoPromotionPlan(plan);
    if (nextKey === prevKey) {
      if (plan) persistAutoPromotion(plan);
      return plan;
    }
    persistAutoPromotion(plan);
    try {
      // 促销是「宏观调控」：方案一变，聊天会话必须按新链首重选 ——
      // 只改链不抬 epoch 的话，已 selectModel 的会话会继续用旧档，积分照样烂在池里。
      let moved = 0;
      for (const key of [...modelChainCursor.keys()]) {
        if (/^(private|group):/.test(String(key)) && Number(modelChainCursor.get(key) || 0) !== 0) {
          modelChainCursor.set(key, 0);
          moved += 1;
        }
      }
      let cleared = 0;
      for (const sid of sessionModelCache.keys()) {
        if (modelAppliedSessions.delete(sid)) cleared += 1;
      }
      if (moved || cleared) saveModelChainState();
      setModelSelectionEpoch(getModelSelectionEpoch() + 1);
      schedulePromotionExpiry();
      if (plan) {
        log(`[modelChain] 🎫 自动促销（${why}）：${plan.tiers.join(' > ')} 顶到聊天链首，截止 ${new Date(plan.until).toISOString().slice(0, 16)}Z；`
          + picked.map((c) => `${c.provider} 余 ${c.balance}（约 ${c.daysLeft} 天到期，内部+杂活只能烧 ${c.burn}/天，临期富余 ${c.surplus}）`).join('；')
          + `；${moved} 个会话光标回链首、${cleared} 个应用记录作废`);
      } else {
        log('[modelChain] 🎫 自动促销解除：已无临期且消化不完的积分，聊天链回日常档');
      }
    } catch (e) {
      log('⚠️ 自动促销方案生效失败：' + (e?.message ?? e));
    }
    return plan;
  }

  return refreshAutoPromotion;
}
