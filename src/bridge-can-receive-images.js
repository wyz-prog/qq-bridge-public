// 整函数搬出：canReceiveImages（35 行，原 src/bridge.js L6087~L6121）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCanReceiveImages(deps) {
  const modelSeesImages = deps.modelSeesImages;
  const catalogDeclaresImage = deps.catalogDeclaresImage;
  const visionWrapperFor = deps.visionWrapperFor;
  const VISION_WRAPPER = deps.VISION_WRAPPER;
  const VISION_PROVEN_TWINS = deps.VISION_PROVEN_TWINS;
  const VISION_BLIND_TIERS = deps.VISION_BLIND_TIERS;
  const VISION_TWIN_MISSING = deps.VISION_TWIN_MISSING;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;

  function canReceiveImages(target) {
    if (!target || !target.provider) return false;
    if (modelSeesImages(target.provider, target.model)) return true;
    // 2026-11-29：target 本身就是 `<provider>-vision` 孪生 route 时（会话已粘在识图入口上，
    // token 账本/缓存里记的就是这个 provider），必须按「能收原图」处理 —— 否则会把它误判成
    // 纯文本档，图片又被转述一遍（白烧 20~45 秒），甚至只发文字。
    if (String(target.provider).endsWith(VISION_WRAPPER.suffix)
        && VISION_PROVEN_TWINS.includes(`${target.provider}/${target.model}`)) return true;
    // 2026-11-17 补：**声明了孪生 ≠ 收得下原图**。
    // officeace / codearts 在 wrappedProviders 里，`<provider>-vision` 也能 selectModel 成功，
    // 但上游照样 `prompt: session/attachment-invalid: does not support image input` ——
    // 一给 image part 就是**整轮 prompt 失败**，用户那边连回复都收不到。
    // 旧判定漏了这份名单，于是这两个档被当成"收得下"，图照发、轮轮挂；
    // 现在它们一律走像素网格（文字），绝不塞原图。
    if (VISION_BLIND_TIERS.has(`${target.provider}/${target.model}`)) return false;
    // 2026-11-16 补：`visionWrapperFor` 只看「配置里声明了孪生」，但配置声明 ≠ DSH 真注册了。
    // 现场：wrappedProviders 里写了 router/loomy-glm，实际 router-vision 一直是
    //   `session/model-unavailable`（dsh-router-loomy 没提供 -vision 变体）。
    // 于是旧判定把 router 当「收得下原图」→ 描述与原图并存 → selectModel 失败退回普通 route
    // → 带着 image part 发出去被 DSH 以模态不符拒掉，整轮连文字都拿不到。
    // 否定缓存是「DSH 亲口说没有」的实证，优先于配置声明。
    if (VISION_TWIN_MISSING.has(`${target.provider}/${target.model}`)) return false;
    // 2026-12-05 trustCatalogImages（默认关，显式开才生效）：目录声明支持图片、
    // 且上面所有实测负面闸门（盲名单/twin-missing）都没拦的档，允许原图并存。
    // 放在盲名单与 twin-missing 之后 = 实测拒收档仍一票否决，开关只放宽「声明层」。
    // 这样 WB 上「声明即能力」的体验在桥接里有个受控版本，而不再一刀切塞像素网格。
    if (IMAGE_DESCRIBE.trustCatalogImages && catalogDeclaresImage(target.model)) return true;
    const twin = visionWrapperFor(target);
    if (!twin) return false;
    // 2026-11-29：只有**实测 ✅** 的孪生才允许「原图直给」。未验证孪生（如 zhipu-vision/*）
    // 声明了 image 但实际看不见像素，给它原图要么被上游拒掉整轮、要么它一本正经胡说；
    // 这类档一律退回文字转述。名单在 config.socialV2.media.imageDescribe.visionTwinsProven。
    if (!VISION_PROVEN_TWINS.includes(`${twin}/${target.model}`)) return false;
    return true;
  }

  return canReceiveImages;
}
