// 整函数搬出：coolDownTier（38 行，原 src/bridge.js L12841~L12878）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCoolDownTier(deps) {
  const modelTierCooldown = deps.modelTierCooldown;
  const tierThrottleStreak = deps.tierThrottleStreak;
  const log = deps.log;
  const upstreamRetryHintMs = deps.upstreamRetryHintMs;
  const providerOf = deps.providerOf;
  const isGatewayChainTier = deps.isGatewayChainTier;
  const tightenTierConcurrency = deps.tightenTierConcurrency;
  const tightenProviderConcurrency = deps.tightenProviderConcurrency;
  const tightenChainRate = deps.tightenChainRate;
  const GATEWAY_TIER_COOLDOWN_MS = deps.GATEWAY_TIER_COOLDOWN_MS;
  const TIER_THROTTLE_MAX_MS = deps.TIER_THROTTLE_MAX_MS;
  const TIER_THROTTLE_BASE_MS = deps.TIER_THROTTLE_BASE_MS;

  function coolDownTier(tier, why) {
    const now = Date.now();
    // 网关档只压 30 秒、且不按 streak 升级：内部链已经自己退避过一轮，这里再叠加就是双重惩罚。
    if (isGatewayChainTier(tier)) {
      modelTierCooldown.set(tier, now + GATEWAY_TIER_COOLDOWN_MS);
      tierThrottleStreak.set(tier, 1);
      log(`[modelChain] 网关档 ${tier} 本轮失败（${String(why || '').slice(0, 60)}），只压 ${Math.round(GATEWAY_TIER_COOLDOWN_MS / 1000)}s 即放行（内部链自己换档，不按单档罚）`);
      return;
    }
    const prevUntil = Number(modelTierCooldown.get(tier) || 0);
    const inCooldown = prevUntil > now;
    // 2026-12-08（B-3）：同一次事故的重复触错不重复升级阶梯。
    // 现场：搭子 23:51:03 第 3 次（冷却 240s）→ 23:51:04 第 4 次（480s），
    // 同一秒里被多个会话/重试撞了 4 次，而上游自己说「约 36 秒后自动恢复」——
    // 结果 36 秒就能用的档被我们自己关了 8 分钟，别的会话只能干等。
    // 冷却结束超过 10 分钟再失败，按新事故从 1 重新计数，不让历史把冷却永久顶到上限。
    let streak;
    if (inCooldown) streak = Math.max(1, Number(tierThrottleStreak.get(tier) || 1));
    else if (prevUntil > 0 && now - prevUntil > 10 * 60_000) streak = 1;
    else streak = (tierThrottleStreak.get(tier) || 0) + 1;
    tierThrottleStreak.set(tier, streak);
    const hintMs = upstreamRetryHintMs(why);
    const delay = hintMs > 0
      ? Math.min(TIER_THROTTLE_MAX_MS, Math.max(5_000, hintMs))
      : Math.min(TIER_THROTTLE_MAX_MS, TIER_THROTTLE_BASE_MS * Math.pow(2, Math.min(4, streak - 1)));
    // 有上游给的明确恢复时间就以它为准（哪怕比现有冷却短，因为我们之前罚重了）；
    // 没给就保留正在生效的更久冷却，别把已有惩罚缩短。
    modelTierCooldown.set(tier, hintMs > 0 ? now + delay : Math.max(prevUntil, now + delay));
    // 并发感知：撞限流的档立刻把有效并发压到 1（见 tierConcurrencyLimit），
    // 否则冷却放行后多个会话又会一起压上来，陷入「放行→撞墙→再冷却」的循环。
    tightenTierConcurrency(tier, why);
    // 账户维度同样收紧：智谱 1302 是「账户」限速，只压档位照样会因为同厂另一个档
    // 继续占着账户并发而反复撞墙（2026-11-07 补）。
    tightenProviderConcurrency(providerOf(tier), why);
    // 频率维度同步收紧：并发压到 1/4 还不够，撞限流说明这一分钟发太多了（2026-12-05）。
    tightenChainRate(tier, why);
    log(`[modelChain] 档位 ${tier} 限流（第 ${streak} 次），冷却 ${Math.round(delay / 1000)}s 后自动放行${hintMs > 0 ? '（按上游给的恢复时间）' : ''}（${String(why || '').slice(0, 80)}）`);
  }

  return coolDownTier;
}
