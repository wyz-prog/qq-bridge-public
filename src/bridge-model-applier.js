// 第 78 刀：把 ensureChatModel 的「主循环 + 终态收尾」搬出。
// 原文 src/bridge.js L19826~L19895（70 行），依赖 24 个。
//
// 语义：最多两次 api.sessions.selectModel；effort 不被支持时去掉再试一次；
// 成功记缓存并返回 applied；两次都挂则 not-found / failed。
import { markTierBlocked } from './bridge-islands-peel-1.js';
import { BRIDGE_DIRECT_ONLY_PROVIDERS } from './bridge-chain-resolve.js';
import { normalizeProviderId } from './bridge-pure-utils-misc.js';
export function createModelApplier({
  unwrap,
  api,
  modelAppliedSessions,
  modelSelectionEpoch,
  sessionModelCache,
  writeAppliedBaseline,
  sessionModelReadCache,
  sessionOnVisionModel,
  sessionStickyVision,
  resolveModelChain,
  log,
  logThrottled,
  sleep,
  // 网关别名内部换档：selectModel 报 model-unavailable 时不按单档拉黑（与 chain-advance 同口径）。
  isGatewayChainTier,
}) {
  /**
   * @param {object} args
   * @param {string} args.sessionId
   * @param {string} args.provider
   * @param {string} args.model
   * @param {any} args.effort
   * @param {string} args.key
   * @param {string} args.sig
   * @param {string} [args.source]  picked.source，仅用于日志
   * @param {boolean} args.onVision
   * @returns {Promise<'applied'|'not-found'|'failed'>}
   */
  const isGatewayTier = typeof isGatewayChainTier === 'function' ? isGatewayChainTier : () => false;

  return async function applyModel({ sessionId, provider, model, effort, key, sig, source, onVision }) {
    // 投影名归一到宿主旧名（防御：智能调控等其它路径可能把投影名塞进来）。
    provider = normalizeProviderId(provider);
    // 2026-12-20 治本：桥侧直连档（loomy-direct 等）在 DSH 的 provider 表里不存在，
    // session/selectModel 必回 model-unavailable。以前是「撞了才知道」，还要白烧一轮 + 按住 10 分钟。
    // 这里在入口就拦掉：不调 API、不打冷却，只留一行能看懂的日志。
    // 链解析层（bridge-chain-resolve.js）已先过滤；这里是第二道闸，防其它路径（智能调控等）塞进来。
    if (BRIDGE_DIRECT_ONLY_PROVIDERS.has(String(provider))) {
      log(`[model] ${provider}/${model} 是桥侧直连档，不能作为 DSH 会话模型（跳过，不烧一轮）`);
      return 'failed';
    }
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        // 2026-12-11：effort 为空（网关档 / 显式不指定）时不要再带这个字段 ——
        // 带 null 也算「指定了强度」，有些中转仍会拒。
        const selArgs = { sessionId, provider, model };
        if (effort != null && String(effort).trim()) selArgs.reasoningEffort = effort;
        const result = unwrap(await api.sessions.selectModel(selArgs), 'session.selectModel');
        modelAppliedSessions.set(sessionId, { sig, epoch: modelSelectionEpoch });
        // 记下 DSH 回报的真实生效模型，供失败归因使用（见 sessionModelCache 注释）。
        sessionModelCache.set(sessionId, {
          provider: String(result.selected?.provider || provider),
          model: String(result.selected?.model || model),
          at: Date.now(),
          actualProvider: String(result.selected?.provider || provider),
          actualModel: String(result.selected?.model || model),
        });
        writeAppliedBaseline(
          sessionId,
          key,
          String(result.selected?.provider || provider),
          String(result.selected?.model || model),
          result.selected?.reasoningEffort ?? effort,
        );
        sessionModelReadCache.delete(sessionId);
        // 常规模型刚被强制应用过，视觉标记必须归零，否则下一轮有图时会误判「已经在视觉模型上」
        // 而跳过切换，把 image part 塞给纯文本模型（实测直接 session/attachment-invalid）。
        sessionOnVisionModel.set(sessionId, false);
        if (onVision) {
          sessionStickyVision.set(sessionId, {
            key, provider: String(result.selected?.provider || provider),
            model: String(result.selected?.model || model), effort: result.selected?.reasoningEffort ?? effort, at: Date.now(),
          });
        }
        log(`已设置会话模型 ${sessionId} -> ${result.selected.provider}/${result.selected.model} (${result.selected.reasoningEffort ?? '默认'})${source && source !== 'default' ? `［${source}］` : ''}`);
        // 选中档必须还在该会话当前的有效链里。不在 = 配置漂移或旧档位被恢复：
        // 2026-11-16 19:27 私聊落到已被 privateExcludeProviders 排除的 hfapi/glm-5.3-flash，
        // 就是这么发生的（日志里只有一句「chain[3]」，看不出链只有 3 档）。
        try {
          if (key) {
            const active = resolveModelChain(key).map((e) => `${e.provider}/${e.model}`);
            const pick = `${result.selected.provider}/${result.selected.model}`;
            // 2026-12-18：识图孪生档（provider 以 -vision 结尾，如 modelscope-vision/…）
            // 按设计就不在文字链里 —— 链里放的是它的本体（modelscope/Qwen3.8-27B）。
            // 以前每轮看图都打一句「配置漂移」，把真漂移淹掉了。孪生豁免，其余照报。
            const isVisionTwin = /-vision$/.test(String(result.selected.provider || provider));
            if (active.length && !active.includes(pick) && !isVisionTwin) {
              log(`[modelChain] ⚠️ ${key} 选中 ${pick} 不在有效链内（配置漂移）：${active.join(' > ')}`);
            }
          }
        } catch {}
        return 'applied';
      } catch (error) {
        lastError = error;
        const msg = String(error?.message ?? error ?? '');
        // 降级链上的模型不一定支持 reasoning effort（实测 hfapi/glm-5.3-flash 会直接
        // `session/model-unavailable: ... does not support reasoning effort "low"`）。
        // 这不是路由不可用，只是参数不兼容：去掉 effort 再试一次，别让它把整条链卡死、
        // 白白掉到最后一个候选（deepseek-account）去。
        if (/does not support reasoning effort/i.test(msg) && effort != null) {
          log(`模型 ${provider}/${model} 不支持 reasoning effort「${effort}」，改为不指定再试一次`);
          effort = undefined;
          continue;
        }
        logThrottled(`select-fail:${sessionId}:${msg.slice(0, 80)}`, 5 * 60_000, `设置会话模型失败 ${sessionId}（第 ${attempt}/2 次）: ${msg}`);
        // 2026-12-19：`session/model-unavailable: Select an available model before sending`
        // = DSH 里根本没有这个 provider/model（不是限流、不是额度）。智能调控按健康分挑到了它，
        // 每轮先失败、再兜底，用户看到的就是「回答到一半不出话」。
        // 落一笔 10 分钟冷却，让选档下次别再挑这个不存在的档。
        if (/model-unavailable|Select an available model/i.test(msg)) {
          const tierRef = `${provider}/${model}`;
          if (isGatewayTier(tierRef)) {
            log(`[modelChain] ${tierRef} 是网关别名，model-unavailable 不按单档拉黑（内部换档，不除名）`);
          } else {
            markTierBlocked(tierRef, 10 * 60_000, 'model-unavailable');
            log(`[modelChain] ${tierRef} 在 DSH 里不可用（model-unavailable）→ 按住 10 分钟，别再选它`);
          }
        }
        if (attempt < 2) await sleep(1000);
      }
    }
    const message = String(lastError?.message ?? lastError ?? '');
    if (/not[- ]?found/i.test(message)) {
      // 终态失败：记下 epoch，避免退役前（或退役失败时）被反复重试刷屏。
      modelAppliedSessions.set(sessionId, modelSelectionEpoch);
      return 'not-found';
    }
    return 'failed';
  };
}