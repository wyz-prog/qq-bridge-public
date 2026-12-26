// 整函数搬出：visionWrapperFor（15 行，原 src/bridge.js L5234~L5248）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createVisionWrapperFor(deps) {
  const modelSeesImages = deps.modelSeesImages;
  const VISION_WRAPPER = deps.VISION_WRAPPER;
  const VISION_BLIND_TIERS = deps.VISION_BLIND_TIERS;
  const VISION_TWIN_MISSING = deps.VISION_TWIN_MISSING;

  function visionWrapperFor(picked) {
    if (!VISION_WRAPPER.enabled || !picked || picked.inherit) return null;
    const provider = String(picked.provider || '');
    const model = String(picked.model || '');
    if (!provider || provider.endsWith(VISION_WRAPPER.suffix)) return null;
    if (modelSeesImages(provider, model)) return null; // 实测能直读图，别多此一举
    // 2026-12-03 B 修复：实测失明的档不给勾「✓ 识图」。
    // 现场 23:08：链头 router/loomy-glm 被勾成 router-vision/loomy-glm，但 11-20 probe
    // 已实测它「看不到这张图」。twin 只是把 inputModalities 改成 image + 透传字节，
    // 同一个看不见的上游照样看不见——白废一次 selectModel，还让看图轮粘在假识图档上，
    // 最终小吉只拿到像素网格 → 说「加密消息」。失明档到这里就挡掉，别再往 twin 送。
    if (VISION_BLIND_TIERS.has(`${provider}/${model}`)) return null;
    if (VISION_TWIN_MISSING.has(`${provider}/${model}`)) return null; // 已确认没有孪生，别再白试
    return provider + VISION_WRAPPER.suffix;
  }

  return visionWrapperFor;
}
