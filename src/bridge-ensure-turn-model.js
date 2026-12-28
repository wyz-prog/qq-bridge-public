// 整函数搬出：ensureTurnModel（56 行，原 src/bridge.js L15748~L15803）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { normalizeProviderId } from './bridge-pure-utils-misc.js';
export function createEnsureTurnModel(deps) {
  const sessionOnVisionModel = deps.sessionOnVisionModel;
  const sessionModelCache = deps.sessionModelCache;
  const writeAppliedBaseline = deps.writeAppliedBaseline;
  const sessionModelReadCache = deps.sessionModelReadCache;
  const log = deps.log;
  const unwrap = deps.unwrap;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const resolveSessionModel = deps.resolveSessionModel;
  const SEND_IMAGES = deps.SEND_IMAGES;
  const VISION_MODEL_FALLBACK = deps.VISION_MODEL_FALLBACK;
  const api = deps.api;
  const VISION_MODEL = deps.VISION_MODEL;
  const cfg = deps.cfg;
  const REASONING_EFFORT_DEFAULT = deps.REASONING_EFFORT_DEFAULT;

  async function ensureTurnModel(sessionId, key, hasImages) {
    if (!SEND_IMAGES) return false;
    // 用户 2026-11-05 明令「我不是要你换模型」：不再为了看图把会话临时切到视觉模型。
    // 图片要么已由 Agnes 转述成文字（auto 策略），要么由 DSH 侧「✓ 识图」wrapper 接管；
    // 转述失败时原图会被过滤掉（只发文字标签），不会塞给纯文本模型导致整轮失败。
    if (!VISION_MODEL_FALLBACK) return false;
    if (!hasImages) {
      if (sessionOnVisionModel.get(sessionId) !== true) return false;
      const back = resolveSessionModel(key);
      if (back.inherit) return false;
      try {
        await api.sessions.selectModel({ sessionId, provider: normalizeProviderId(back.provider), model: back.model, reasoningEffort: back.effort });
        sessionOnVisionModel.set(sessionId, false);
        // 切回也要更新归因缓存：否则这一轮真出事时，会把故障算到上一个模型头上。
        sessionModelCache.set(sessionId, { provider: back.provider, model: back.model, at: Date.now(), actualProvider: back.provider, actualModel: back.model });
        writeAppliedBaseline(sessionId, key, back.provider, back.model, back.effort);
        sessionModelReadCache.delete(sessionId);
        log(`图片轮结束，会话模型切回 ${back.provider}/${back.model}（${key}）`);
      } catch (error) {
        log(`切回常规模型失败 ${sessionId}（${key}）: ${error?.message ?? error}`);
      }
      return false;
    }
    if (sessionOnVisionModel.get(sessionId) === true) return true;
    const norm = resolveSessionModel(key);
    if (!norm.inherit && norm.provider === VISION_MODEL.provider && norm.model === VISION_MODEL.model) {
      // 这一路本来就是视觉模型，不用切。
      sessionOnVisionModel.set(sessionId, true);
      return true;
    }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const args = { sessionId, provider: VISION_MODEL.provider, model: VISION_MODEL.model };
      // 有些中转模型不认 reasoning effort（hfapi/glm-5.3-flash 直接 model-unavailable），
      // 第一次带上、失败一次就去掉再试 —— 和 ensureChatModel 同一套兜底口径。
      if (attempt === 1) args.reasoningEffort = String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT);
      try {
        const result = unwrap(await api.sessions.selectModel(args), 'session.selectModel');
        sessionOnVisionModel.set(sessionId, true);
        // 视觉轮的归因也要准：这一轮真跑在 hy3 上，失败就该记在 hy3 头上，
        // 否则会把额度问题算到常规模型上（反之亦然）。
        sessionModelCache.set(sessionId, { provider: VISION_MODEL.provider, model: VISION_MODEL.model, at: Date.now(), actualProvider: VISION_MODEL.provider, actualModel: VISION_MODEL.model });
        writeAppliedBaseline(sessionId, key, VISION_MODEL.provider, VISION_MODEL.model, undefined);
        sessionModelReadCache.delete(sessionId);
        modelAppliedSessions.delete(sessionId); // 下一轮纯文字必须重新应用常规模型
        log(`这一轮有图，会话模型临时切到 ${result.selected.provider}/${result.selected.model}（${key}）`);
        return true;
      } catch (error) {
        const msg = String(error?.message ?? error);
        if (/does not support reasoning effort/i.test(msg) && attempt === 1) continue;
        // 切不过去就别硬塞 image part —— 塞了整轮直接失败，比看不见图更糟。
        log(`切到视觉模型失败（${key}）: ${msg}；这一轮只发文字标签，不发图`);
        return false;
      }
    }
    return false;
  }

  return ensureTurnModel;
}
