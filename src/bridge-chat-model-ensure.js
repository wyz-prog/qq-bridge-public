// 整函数搬出：ensureChatModel（99 行，原 src/bridge.js L17585~L17683）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnsureChatModel(deps) {
  const logThrottled = deps.logThrottled;
  const sessionStickyVision = deps.sessionStickyVision;
  const tierHealth = deps.tierHealth;
  const log = deps.log;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const STICKY_VISION_MAX_MS = deps.STICKY_VISION_MAX_MS;
  const VISION_WRAPPER = deps.VISION_WRAPPER;
  const VISION_PROVEN_TWINS = deps.VISION_PROVEN_TWINS;
  const VISION_PREWARM_MAX_CTX = deps.VISION_PREWARM_MAX_CTX;
  const detectManualModelChange = deps.detectManualModelChange;
  const resolveSessionModel = deps.resolveSessionModel;
  const manualPinOf = deps.manualPinOf;
  const recentBadCount = deps.recentBadCount;
  const visionWrapperFor = deps.visionWrapperFor;
  const currentContextTokens = deps.currentContextTokens;
  const reconcileDynamicTier = deps.reconcileDynamicTier;
  const smartRegulate = deps.smartRegulate;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getCfg = deps.getCfg;
  const getPickVisionForTurn = deps.getPickVisionForTurn;
  const getApplyVisionWrapper = deps.getApplyVisionWrapper;
  const getApplyModel = deps.getApplyModel;
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;

  async function ensureChatModel(sessionId, key = null, opts = {}) {
    const needVision = opts?.needVision === true;
    // 老大手动换过就今天不覆盖（见 detectManualModelChange）。检测失败照常走链。
    try { await detectManualModelChange(sessionId, key); }
    catch (error) { logThrottled(`manual-pin:${String(key).split(':')[0]}`, 10 * 60_000, `[modelChain] 手动改模型检测失败（不影响本轮）：${error?.message ?? error}`); }
    // 2026-12-05 报错前丝滑切换：选档前先做一次延迟预检。当前档只是「一直慢」还没报错时，
    // 提前让位到更健康的档，避免用户等到它真的超时/1261。smartRegulate 自带 minDwellMs
    // 防抖 + decideSmartSwitch 的窗口/额度/付费护栏，不会来回横跳、也不会切进付费档。
    // 任何异常都吞掉：预检是增强，绝不能让本轮消息因为预检失败而中断。
    if (key) {
      try { smartRegulate(key, { preSend: true }); }
      catch (error) { logThrottled(`presend-guard:${String(key).split(':')[0]}`, 10 * 60_000, `[smart] 发送前预检异常（不影响本轮）：${error?.message ?? error}`); }
    }
    let picked = getPickVisionForTurn()({ needVision, picked: resolveSessionModel(key), key, cfg: getCfg() });
    // 借了就留着：本会话已经借过识图档，文字轮也继续用它，不切回链档。
    // 老大当天手动换过模型（manualPin）时不粘：他的选择高于省缓存。
    const stickyVision = (() => {
      if (key && manualPinOf(key)) { sessionStickyVision.delete(sessionId); return null; }
      const s = sessionStickyVision.get(sessionId);
      if (!s) return null;
      if (Date.now() - s.at > STICKY_VISION_MAX_MS) { sessionStickyVision.delete(sessionId); return null; }
      // 借来的档近期真实失败 ≥2 次 → 不粘，让它回落到聊天链，别把整个会话卡在坏档上。
      if (recentBadCount(tierHealth.get(`${s.provider}/${s.model}`)) >= 2) { sessionStickyVision.delete(sessionId); return null; }
      return s;
    })();
    // 2026-11-28 老大定分工「智谱专供识图、loomy/kilo 聊天」后收窄：跨 provider 借来的
    // 识图档**不再粘住**。粘住等于该会话后续聊天也跑在智谱上，而智谱账户只有 2 路并发，
    // 群聊带一张图就会把整段聊天拖进 1305 限流（22:37 的原样复现）。
    // 2026-11-29 修正：粘的判据从「provider 字符串完全相等」改成「同一个上游模型的识图孪生」。
    // 现场：链档是 our-free-model/kilo-auto/free，识图入口回报的是 our-free-model-vision，
    // 旧判据认为「不同 provider」→ 不粘 → 下一轮文字轮切回普通 route，缓存整段作废（实测 12 万 token）。
    // 现在只放行「去掉 -vision 后缀后同一个 provider 且 model 相同」的孪生；跨 provider 借来的
    // （如智谱）仍不粘，符合上面那条分工。
    const stickyVisionSuffix = VISION_WRAPPER.suffix;
    const stickyVisionStem = (() => {
      const p = String(stickyVision?.provider || '');
      return stickyVisionSuffix && p.endsWith(stickyVisionSuffix) ? p.slice(0, -stickyVisionSuffix.length) : p;
    })();
    if (!needVision && stickyVision && picked && !picked.inherit
        && (String(stickyVision.provider) === String(picked.provider)
          || (stickyVisionStem === String(picked.provider) && String(stickyVision.model) === String(picked.model)))) {
      picked = { ...picked, provider: stickyVision.provider, model: stickyVision.model, effort: stickyVision.effort };
      logThrottled(`vision-sticky:${key}`, 10 * 60_000,
        `[vision] ${key} 本会话已停在识图入口 ${stickyVision.provider}/${stickyVision.model}，文字轮继续用它（不切回，省一次全量重算）`);
    }
    // 2026-11-29 二次代价优化：会话还很短时**提前**切到实测 ✅ 的识图入口。
    // 这样首次带图不用再换档（那时上下文已经十几万，一次全量重算约 12 万 token）；
    // 挪到会话头几轮切，同样一次 selectModel，几乎不烧钱。0 = 新会话/账本未热，按最便宜处理。
    let prewarmedVision = false;
    if (!needVision && !stickyVision && picked && !picked.inherit && !(key && manualPinOf(key))) {
      const preTwin = visionWrapperFor(picked);
      if (preTwin && VISION_PROVEN_TWINS.includes(`${preTwin}/${picked.model}`)) {
        let preCtx = 0;
        try { preCtx = currentContextTokens(key) || 0; } catch { preCtx = 0; }
        if (preCtx <= VISION_PREWARM_MAX_CTX) {
          picked = { ...picked, provider: preTwin };
          sessionStickyVision.set(sessionId, { key, provider: preTwin, model: picked.model, effort: picked.effort, at: Date.now() });
          prewarmedVision = true;
          log(`[vision] ${key} 会话还很短（约 ${preCtx} token）→ 预切到识图入口 ${preTwin}/${picked.model}，免得首次带图时废一次十几万 token 的缓存`);
        }
      }
    }
    // 动态目录 provider 的选档前对账（见 reconcileDynamicTier 头注释）。
    // 放在 sig 计算之前：换档了就该重选，不能让判重吃掉这次切换。
    if (!picked.inherit) {
      try { picked = await reconcileDynamicTier(picked, key); }
      catch (error) { logThrottled(`dyn-tier-err:${String(key).split(':')[0]}`, 10 * 60_000, `[modelChain] 动态目录对账失败（不影响本轮）：${error?.message ?? error}`); }
    }
    // sig 里掺一个 vision 标记：否则「上一轮为了看图借了别的档」会被判重当成已应用，
    // 下一轮纯文字就切不回来（反过来也一样）。粘住期间恒带 #v，模型不变就不重复 selectModel。
    const onVision = needVision || prewarmedVision || (!!stickyVision && !picked.inherit);
    const sig = (picked.inherit ? 'inherit' : `${picked.provider}/${picked.model}/${picked.effort ?? ''}`) + (onVision ? '#v' : '');
    const applied = modelAppliedSessions.get(sessionId);
    // 判重口径（2026-11-04 修）：按「实际模型签名」而不是「全局代号」。
    // 旧版任一 key 降级都会 getModelSelectionEpoch() += 1，于是**所有**会话（包括模型根本没变的）
    // 下一条消息都要重新 selectModel 一次：多打 API、还可能打断正在跑的回合。
    // 代号的唯一用途是「控制台热切换思考强度」，而强度本身已经在签名里，代号可以不参与判重。
    if (applied && applied.sig === sig) {
      applied.epoch = getModelSelectionEpoch();
      return 'applied';
    }
    // inherit：不强制覆盖模型，沿用 DSH 默认。仅记录已应用，避免重复日志。
    if (picked.inherit) {
      modelAppliedSessions.set(sessionId, { sig, epoch: getModelSelectionEpoch() });
      log(`会话 ${sessionId} 继承 DSH 默认模型（桥接不强制覆盖），key=${key || '(none)'}`);
      return 'applied';
    }
    const { provider, model } = picked;
    let effort = picked.effort;
    // 本轮档看不见图 → 把会话切到 `<provider>-vision` twin route，等价于在 DSH 桌面版
    // 把「✓ 识图」打开。失败（插件没装 / route 没注册 / 参数不兼容）就静默退回普通档，
    // 绝不让「勾不上按钮」把会话或整条模型链卡住。
    // 2026-11-20 群聊不勾：群聊图片已在上游被转述成文字（blindTextOnly），本轮没有 image part
    // 需要放行；zhipu 的 -vision 孪生实测看不见像素，切过去只多一次无意义的 selectModel。
    // 2026-11-29：群聊也勾识图。原来群聊不勾，是因为链上档的孪生（zhipu-vision/*）实测看不见像素；
    // 现在群聊链首 kilo 的孪生实测 ✅（probe-vision 答对颜色、且会调工具），勾上才能真看图。
    if ((await getApplyVisionWrapper()({ sessionId, picked, provider, model, effort, needVision, key, sig })) === 'applied') return 'applied';
    return getApplyModel()({ sessionId, provider, model, effort, key, sig, source: picked.source, onVision });
  }

  return ensureChatModel;
}
