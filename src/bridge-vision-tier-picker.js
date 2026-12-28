// 整函数搬出：pickVisionTier（100 行，原 src/bridge.js L6956~L7055）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPickVisionTier(deps) {
  const resolveModelChain = deps.resolveModelChain;
  const isTierBlocked = deps.isTierBlocked;
  const recentBadCount = deps.recentBadCount;
  const tierProbe = deps.tierProbe;
  const visionProviderExcluded = deps.visionProviderExcluded;
  const visionTierPaidAllowed = deps.visionTierPaidAllowed;
  const modelSeesImages = deps.modelSeesImages;
  const visionTierFitsContext = deps.visionTierFitsContext;
  const visionWrapperFor = deps.visionWrapperFor;
  const catalogDeclaresImage = deps.catalogDeclaresImage;
  const currentContextTokens = deps.currentContextTokens;
  const modelWindowOf = deps.modelWindowOf;
  const cfg = deps.cfg;
  const VISION_BLIND_TIERS = deps.VISION_BLIND_TIERS;
  const VISION_PROVEN_TWINS = deps.VISION_PROVEN_TWINS;
  const IMAGE_DESCRIBE = deps.IMAGE_DESCRIBE;
  const tierHealth = deps.tierHealth;
  const logThrottled = deps.logThrottled;
  const kindOfKey = deps.kindOfKey;
  const REASONING_EFFORT_DEFAULT = deps.REASONING_EFFORT_DEFAULT;

  function pickVisionTier(key) {
    const effort = String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT);
    let chain = [];
    try { chain = resolveModelChain(key) || []; } catch { chain = []; }

    // 2026-11-29 老大定调「不能让他真看到图嘛」，本轮改成**原图直给**：
    // 聊天档自己的实测 ✅ 识图入口（<provider>-vision 孪生）能收原图 → 直接给，不转述；
    // 只有收不下的盲档（officeace/codearts/未验证孪生）才退回文字转述兜底。
    // 代价从「每张图双向换档废两次缓存 + 20~45 秒转述」降到「首次带图切一次识图入口，
    // 之后粘住不切回」。

    // 链上每一档 → 这一档「要看图」该怎么用。分 proved / 未验证 两摞。
    const proved = [];
    const unproven = [];
    for (const e of chain) {
      const provider = String(e?.provider || '');
      const model = String(e?.model || '');
      const tier = `${provider}/${model}`;
      if (!provider || !model) continue;
      if (VISION_BLIND_TIERS.has(tier)) continue;          // 实测喂图必挂，白给
      if (isTierBlocked(tier)) continue;                    // 冷却/隔离中的档不往里送
      // 2026-11-20：识图档也要看健康度。router/loomy-glm 上游瘫痪（dsh-router 503
      // "all models unavailable"）时，仅靠 60s 冷却会让它每分钟被重新选中：
      // 「要真看图」→ 选它 → 503 → 零发送 → 重投 → 又选它，19:00~19:07 实测空转 12 轮。
      // 30 分钟内真实失败 ≥2 次的档不再当识图首选；探针明说没额度/鉴权的同理。
      if (recentBadCount(tierHealth.get(tier)) >= 2) continue;
      const vtProbe = tierProbe(tier);
      if (vtProbe && (vtProbe.kind === 'quota' || vtProbe.kind === 'hard')) continue;
      if (visionProviderExcluded(provider, model, key)) continue;
      if (!visionTierPaidAllowed(provider, model, key)) continue;
      if (modelSeesImages(provider, model)) {
        if (visionTierFitsContext(provider, model, key)) proved.push({ provider, model, effort, via: 'direct' });
        continue;
      }
      const twin = visionWrapperFor({ provider, model });
      if (!twin) {
        // 2026-12-05 根治「色素块」：没有 -vision 孪生，但**目录声明支持图片**的档
        // （magpie models.json 里 modalities.input 含 image），不再一眼判死刑走网格。
        // 纳入 catalog 候选，交给上层按原图直给试一次；盲名单/排除/付费/健康/窗口闸门
        // 已在上面全部过完，能走到这里的是「厂家声明能、本机没实测过」的干净候选。
        // 注意：catalog 档**不冒充 proven**，排在实测档之后——实测档永远优先。
        if (catalogDeclaresImage(model) && visionTierFitsContext(provider, model, key)) {
          unproven.push({ provider, model, effort, via: 'catalog' });
        }
        continue;
      }
      if (!visionTierFitsContext(provider, model, key)) continue; // 孪生与本体同窗口
      const hit = { provider, model, effort, via: twin };
      if (VISION_PROVEN_TWINS.includes(`${twin}/${model}`)) proved.push(hit);
      else unproven.push(hit);
    }

    // ① 链里就有实测 prove 过的档（最好情况：同一个模型，只是打开「✓ 识图」）
    if (proved.length) return proved[0];

    // ② 白名单（visionCapable 本身 = "实测能直读图"的名单）——换模型但一定看得见
    const wlSkip = [];
    for (const tier of IMAGE_DESCRIBE.visionCapable) {
      const i = tier.indexOf('/');
      const provider = i > 0 ? tier.slice(0, i) : '';
      const model = i > 0 ? tier.slice(i + 1) : '';
      if (!provider || !model) { wlSkip.push(`${tier}:格式`); continue; }
      if (VISION_BLIND_TIERS.has(tier)) { wlSkip.push(`${tier}:盲名单`); continue; }
      if (isTierBlocked(tier)) { wlSkip.push(`${tier}:冷却/隔离`); continue; }
      // 与上面同口径：白名单档也要过健康度，否则瘫痪的 router 仍是「最后兜底」，照样空转。
      const wlBad = recentBadCount(tierHealth.get(tier));
      if (wlBad >= 2) { wlSkip.push(`${tier}:近期失败${wlBad}`); continue; }
      const wlProbe = tierProbe(tier);
      if (wlProbe && (wlProbe.kind === 'quota' || wlProbe.kind === 'hard')) { wlSkip.push(`${tier}:探针${wlProbe.kind}`); continue; }
      if (visionProviderExcluded(provider, model, key)) { wlSkip.push(`${tier}:排除名单`); continue; }
      if (!visionTierPaidAllowed(provider, model, key)) { wlSkip.push(`${tier}:禁付费`); continue; }
      let wlCtx = 0;
      try { wlCtx = currentContextTokens(key) || 0; } catch { wlCtx = 0; }
      if (!visionTierFitsContext(provider, model, key)) { wlSkip.push(`${tier}:窗口(ctx=${wlCtx},win=${modelWindowOf(provider, model)})`); continue; }
      return { provider, model, effort, via: 'direct' };
    }
    if (wlSkip.length) {
      logThrottled(`vision:wl-skip:${String(key).split(':')[0]}`, 10 * 60_000,
        `[vision] 白名单识图档全被跳过：${wlSkip.join(' | ')}`);
    }


    // ③ 都没了才硬着头皮用未验证的孪生（可能白给，也可能 400 把这一轮搞崩，故排最后）
    // 2026-11-20 群聊例外：群聊链里只有 zhipu 三档，未验证孪生就是 zhipu-vision/glm-4-flash-250414——
    // 实测它看不见像素，而且**不会调工具**（只回正文不发消息）。20:37~20:39 群聊连续三轮
    // 「有图 → 换到 250414 → 正文 7k/1.5k/2.2k 字、零工具 → 零发送 → 重投」就是这么来的。
    // 群聊宁可用会调工具的链档 + 图片转述（Agnes），也不为一张看不见的图把整轮换死。
    if (unproven.length && kindOfKey(key) !== 'group') {
      logThrottled('vision:unproven-twin', 10 * 60_000,
        `[vision] 没有实测 prove 过的识图档可用，只能试未验证的孪生 ${unproven[0].via}/${unproven[0].model}（可能看不见图或直接被上游拒）`);
      return unproven[0];
    }
    // 彻底没有：把「为什么没有」说清楚，别让下一轮排查又从零开始猜。
    // 2026-11-17 实测口径：zhipu-vision/glm-4-flash-250414 虽是 twin，但答非所问（看不见像素）；
    // router-vision/loomy-spark 根本没注册孪生（model-unavailable）；bailian 直读但属付费档，
    // 群聊禁付费把它挡掉了 —— 于是群聊目前**没有**任何能真读图的档。
    logThrottled(`vision:none:${String(key).split(':')[0]}`, 10 * 60_000,
      `[vision] ${String(key).split(':')[0]} 这一轮有图，但没有可用识图档（排除: 排除名单/禁付费/窗口/冷却/实测看不见）→ 只能靠内联原图直看 / qq_image_scan 色块兜底`);
    return null;
  }

  return pickVisionTier;
}
