// 整函数搬出：resolveSessionModel（63 行，原 src/bridge.js L16704~L16766）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createResolveSessionModel(deps) {
  const log = deps.log;
  const resolveModelChain = deps.resolveModelChain;
  const chainIndexForContext = deps.chainIndexForContext;
  const avoidSaturatedTier = deps.avoidSaturatedTier;
  const avoidRateLimitedTier = deps.avoidRateLimitedTier;
  const isGatewayChainTier = deps.isGatewayChainTier;
  const cfg = deps.cfg;
  const REASONING_EFFORT_DEFAULT = deps.REASONING_EFFORT_DEFAULT;
  const normalizeReasoningEffort = deps.normalizeReasoningEffort;

  function resolveSessionModel(key) {
    const useChain = Array.isArray(cfg.dsh?.modelChain) && cfg.dsh.modelChain.length > 0;
    const overrides = Array.isArray(cfg.dsh?.modelOverrides) ? cfg.dsh.modelOverrides : [];
    if (key) {
      for (const entry of overrides) {
        const prefix = String(entry?.prefix || '');
        if (!prefix || !String(key).startsWith(prefix)) continue;
        // inherit：桥接不调用 selectModel，直接沿用 DSH 侧默认模型。
        // 配了 modelChain 时以链为准 —— 链是明确钦定的优先级（hfapi→百炼→免费→账号），不能被 inherit 绕过；
        // 这里必须 continue 跳过整条 override，否则会掉进下面「entry.provider 缺失 → 回退 cfg.dsh.model」的分支，
        // 链等于没配（2026-10-29 第一次改就踩了这个坑：日志仍是 zhipu/glm-4.5-flash）。
        if (entry.inherit) {
          if (!useChain) return { inherit: true, source: `override[${prefix}]-inherit` };
          continue;
        }
        let effort = cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT;
        if (entry.reasoningEffort != null) {
          try { effort = normalizeReasoningEffort(entry.reasoningEffort); } catch { log(`⚠️ dsh.modelOverrides[${prefix}] 的 reasoningEffort 非法，已回退 ${effort}`); }
        }
        return {
          provider: String(entry.provider || cfg.dsh?.provider || 'deepseek-account'),
          model: String(entry.model || cfg.dsh?.model || 'deepseek-flash'),
          effort,
          source: `override[${prefix}]`,
        };
      }
    }
    if (useChain) {
      const chain = resolveModelChain(key);
      // 2026-11-04：这里必须用「上下文体积感知」的选档，而不是原始光标。
      // 原始光标只跳过隔离/冷却，完全不看窗口装不装得下当前上下文——
      // 私聊实测 12.7 万 token 却被派去 131K 的 glm-4.5，每条消息先白撞一次 1261。
      const index = chainIndexForContext(key);
      // 最后一道闸：这一档已经满员就顺延（2026-11-07 并发感知，见 avoidSaturatedTier）。
      const gated = avoidSaturatedTier(key, chain, index);
      // 频率闸：并发没满但这一分钟发太多了，同样顺延到有额度的档（2026-12-05）。
      const rated = avoidRateLimitedTier(key, chain, gated);
      // 2026-12-15（防堵车）：频率闸也会往后顺延，可能落到一个「档满 / 该厂并发满」的档上——
      // 之前没有再验一次，等于把刚过的并发闸白过了，结果请求排进一个已经挤满的档。
      // 这里补一道并发复检（幂等；真满了会继续往前挪）。社区口径同：先过所有闸再发请求。
      const rechecked = avoidSaturatedTier(key, chain, rated);
      {
        const tierProvider = String(chain[rechecked].provider);
        const tierModel = String(chain[rechecked].model);
        // 2026-12-11：聚合网关档（gwchat/*）不吃 reasoning effort —— 每轮 DSH 先报
        // 「session/model-unavailable: does not support reasoning effort "low"」再重试一次，
        // 等于每轮白烧一个请求（实测私聊每轮都出现一次）。这里直接不指定。
        const gatewayTier = (() => { try { return isGatewayChainTier(`${tierProvider}/${tierModel}`); } catch { return false; } })();
        return {
          provider: tierProvider,
          model: tierModel,
          effort: gatewayTier ? null : String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT),
          source: `chain[${rechecked}]`,
        };
      }
    }
    return {
      provider: String(cfg.dsh?.provider || 'deepseek-account'),
      model: String(cfg.dsh?.model || 'deepseek-flash'),
      effort: String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT),
      source: 'default',
    };
  }

  return resolveSessionModel;
}
