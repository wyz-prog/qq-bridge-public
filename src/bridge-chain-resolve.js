// bridge-chain-resolve.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（resolveModelChainBase）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。

import { venueOf, normalizeProviderId } from './bridge-pure-utils-misc.js';

const REQUIRED_DEPS = ["dropExpiredLimitedFree","cfg","SELF_PAID_PROVIDERS"];

// 2026-12-20 治本：这几个 provider 只存在于**桥接侧直连**（src/loomy-direct.js 自己发 HTTP 到讯飞），
// DSH 的 provider 表里没有它们。若被塞进 DSH 会话 `session/selectModel`，必回
// `model-unavailable`，整轮空输出。本集合只服务 model-applier 入口闸：拦直连档走 selectModel。
//
// 2026-12-22：loomy-direct 由网关路由（console-gateway-route L285 `callLoomy`）直连承接，
// 聊天链解析层不再把它摘掉——网关遍历时直接走直连分支，不落 selectModel。
// 以后新增「桥侧直连、且网关有专属直连分支」的档，可留在链上；没有网关分支的直连档，
// 仍应加进本集合，由 model-applier 闸拦在 selectModel 之前。
export const BRIDGE_DIRECT_ONLY_PROVIDERS = new Set(['loomy-direct']);

export function createChainResolve(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const dropExpiredLimitedFree = deps.dropExpiredLimitedFree;
  const cfg = deps.cfg;
  const SELF_PAID_PROVIDERS = deps.SELF_PAID_PROVIDERS;

function resolveCore(key) {
    // 全局链（阶级制度）：免费优先 → 百炼 → 其他免费 → 本人账号兜底。
    const globalChain = (Array.isArray(cfg.dsh?.modelChain) ? cfg.dsh.modelChain : [])
      .filter((entry) => entry && entry.provider && entry.model)
      .map((entry) => ({ provider: normalizeProviderId(String(entry.provider)), model: String(entry.model) }));
    // 私聊 provider 排除名单（2026-11-09 老大要求「私聊不走智谱，只走 hf 和百炼」）。
    // 只从 privateChain 里删智谱档**没用**：下面 remainder 会把群聊链里剩下的智谱档
    // 原样续接回私聊链尾，等于删了白删、下次降级照样落到智谱上。
    // 所以必须在这里一并过滤，才能保证私聊的文本与识图（识图按选中档派生 <provider>-vision）
    // 都不再碰这些 provider。仅对 private:* 生效，群聊链完全不受影响。
    // 2026-11-11 18:45（老大「智普只能给群聊」）：排除名单改为**按 key 前缀**生效，
    //   private:  → dsh.privateExcludeProviders（2026-11-09 起含 zhipu）
    //   internal: → dsh.internalExcludeProviders（默认 ['zhipu']）
    // 为什么要扩到 internal：per-key 专用链耗尽后的 remainder 会沿全局链续接，
    // 群聊链收敛成纯智谱后，黑话学习这类内部任务就会把智谱吃掉（今天实测 46 步里 32 步落智谱），
    // 等于「智普又给非群聊用了」。群聊键（group:*）不受影响。
    const keyPrefix = key ? String(key).split(':')[0] : '';
    const excludeCfg = keyPrefix === 'private'
      ? cfg.dsh?.privateExcludeProviders
      : keyPrefix === 'internal'
        ? (Array.isArray(cfg.dsh?.internalExcludeProviders) ? cfg.dsh.internalExcludeProviders : ['zhipu'])
        : null;
    const privateExcludedProviders = Array.isArray(excludeCfg)
      ? new Set(excludeCfg.map((x) => String(x)))
      : null;
    // 2026-11-16：排除名单同时接受 `provider` 与 `provider/model` 两种写法。
    // 起因：群聊链尾加了 router/loomy-spark 兜底后，私聊的 remainder 会把群聊链尾原样
    // 续接过来 —— 群聊的兜底档就变成了私聊的第三档（违反「一档一链不共用」）。
    // provider 级排除会把同厂的 loomy-glm 一起排掉（私聊只剩一档），所以必须能精确到档。
    const isPrivatelyExcluded = (e) => !!privateExcludedProviders
      && (privateExcludedProviders.has(String(e.provider))
        || privateExcludedProviders.has(`${e.provider}/${e.model}`));
    // per-key 专用链是「优先梯队」：如私聊优先公益 api、其次百炼，不含本人付费账号。
    // 但专用链耗尽后**继续沿全局链尝试其余模型**（含窗口/额度独立的免费模型，最后才本人账号），
    // 而不是到链尾就放弃——否则免费模型账号级日限额（700/700）耗尽时，换同账号的小模型没用，
    // 小吉会卡死（2026-11-02 修，老大反馈「模型报错自动切换还是没做好」）。
    if (key && cfg.dsh?.modelChainByKey && Array.isArray(cfg.dsh.modelChainByKey[key])) {
      const perKey = cfg.dsh.modelChainByKey[key]
        .filter((entry) => entry && entry.provider && entry.model)
        .map((entry) => ({ provider: normalizeProviderId(String(entry.provider)), model: String(entry.model) }));
      if (perKey.length) {
        // internalSealed：内部任务/黑话学习「一档一链」，不再把别的链的档续接到链尾。
        // 老大原话「我们这么多链，就非要抢嘛」——宁可本轮任务失败，也不去占群聊/私聊的档。
        if (cfg.dsh?.internalSealed && String(key).startsWith('internal:')) {
          return dropExpiredLimitedFree(perKey);
        }
        const seen = new Set(perKey.map((e) => `${e.provider}/${e.model}`));
        // 2026-11-04 修：保留 11-02「专用链耗尽后继续沿全局链降级」的能力（防小吉卡死），
        // 但续接段**剔除本人付费账号** —— 10-30 红线「私聊永不扣本人余额」。
        // 全局链里的免费档 / 百炼兜底照常可用，只是不能把自费账号当最后一级。
        const remainder = globalChain.filter(
          (e) => !seen.has(`${e.provider}/${e.model}`) && !SELF_PAID_PROVIDERS.has(e.provider)
            && !isPrivatelyExcluded(e));
        return dropExpiredLimitedFree([...perKey, ...remainder]);
      }
    }
    // 内部任务统一链（2026-11-15 老大定「智谱免费模型主要供给群聊，内部任务用新接的 agent 链」）：
    //   internal: 前缀在没有 per-key 专用链时走 dsh.internalChain。
    //   以前没有这条链 → 掉进 modelChain（纯智谱），内部任务和群聊抢同一份 700/日额度。
    if (key && String(key).startsWith('internal:') && Array.isArray(cfg.dsh?.internalChain)) {
      const perKey = cfg.dsh.internalChain
        .filter((entry) => entry && entry.provider && entry.model)
        .map((entry) => ({ provider: normalizeProviderId(String(entry.provider)), model: String(entry.model) }));
      if (perKey.length) {
        // internalSealed=true：链尾不续接全局链，内部任务只用自己的档。
        if (cfg.dsh?.internalSealed) return dropExpiredLimitedFree(perKey);
        const seen = new Set(perKey.map((e) => `${e.provider}/${e.model}`));
        const remainder = globalChain.filter(
          (e) => !seen.has(`${e.provider}/${e.model}`) && !SELF_PAID_PROVIDERS.has(e.provider)
            && !isPrivatelyExcluded(e));
        return dropExpiredLimitedFree([...perKey, ...remainder]);
      }
    }
    // 私聊统一链（2026-11-05 老大拍板「私聊换百炼」）：
    //   hy3 这类免费档调工具不稳 —— 只写正文不调发送、一口气拆 9 条、
    //   说要发表情却不发，全是它。私聊人少、质量优先，所以把稳的档放前面；
    //   群聊量大、成本敏感，仍旧走全局链的「免费优先」。
    //   modelChainByKey 里的单项配置优先于这条（更精确）。
    if (key && venueOf(key).isPrivate && Array.isArray(cfg.dsh?.privateChain)) {
      const perKey = cfg.dsh.privateChain
        .filter((entry) => entry && entry.provider && entry.model)
        .map((entry) => ({ provider: normalizeProviderId(String(entry.provider)), model: String(entry.model) }));
      if (perKey.length) {
        const seen = new Set(perKey.map((e) => `${e.provider}/${e.model}`));
        const remainder = globalChain.filter(
          (e) => !seen.has(`${e.provider}/${e.model}`) && !SELF_PAID_PROVIDERS.has(e.provider)
            && !isPrivatelyExcluded(e));
        return dropExpiredLimitedFree([...perKey, ...remainder]);
      }
    }
    if (globalChain.length) return dropExpiredLimitedFree(globalChain);
    // 没配链就退化成单模型（与旧行为一致）。
    return [{
      provider: String(cfg.dsh?.provider || 'deepseek-account'),
      model: String(cfg.dsh?.model || 'deepseek-flash'),
    }];
  }

  // 2026-12-22 起：聊天链解析层不再摘除桥侧直连档。loomy-direct 由网关路由的
  // 专属直连分支（console-gateway-route `callLoomy`）承接，遍历时直接直连发送、
  // 不落 selectModel。「直连档禁止进 DSH 会话 selectModel」的拦截统一在
  // model-applier 入口闸（BRIDGE_DIRECT_ONLY_PROVIDERS），不在链解析层做。
  function resolveModelChainBase(key) {
    return resolveCore(key);
  }

  return { resolveModelChainBase };
}
