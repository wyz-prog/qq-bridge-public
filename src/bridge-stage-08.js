import { SLANG_MAX_ENTRIES, SLANG_STATUS, VISION_DESCRIBE_PROMPT, VISION_ROLE_RESET, appendJsonLine, archiveDroppedSlangEntries, autoRememberImages, buildCatalogImageIndex, buildExtractionPrompt, canArchiveSession, ceilingWarn, createAutoRememberViewed, createAutoViewedDesc, createBeforePaidChain, createBuildPixelGridText, createBuildSlangMeaningMap, createCanArchiveSupersededPrivate, createCanReceiveImages, createCatalogTierCanSeeImages, createChainPolicy, createCollectStickerV2, createCurrentContextTokens, createDescribeAnimatedForModel, createDescribeImageViaAgnes, createDescribeImageViaWorker, createDescribeVideoViaAgnes, createEnsureChatModel, createEnsureSlangLearnerSession, createEnsureVisionWorkerSession, createFetchFaceMedia, createFindLegacySupersededSessions, createFindOrphanMachineSessions, createFindSupersededBridgeSessions, createImageText, createInvalidateSlangLearnerSession, createPickVisionTier, createRecentBadCount, createResolvePresetName, createRunSlangExtraction, createSessionRetentionCfg, createShouldDescribeImages, createSummarizeAndDeleteSlangSession, createSweepOrphanMachineSessions, createSweepStaleSlangCandidates, createSweepSupersededBridgeSessions, createVisionProviderExcluded, createVisionTierFitsContext, createVisionTierPaidAllowed, createVisionWrapperFor, createWaitLearnerTurn, defaultSlangArchiveFile, deleteSlangSessionFiles, fillSeedMeaning, findSticker, isTierCoolingDown, keyContextCache, kindOfKey, lastJsonLineMatches, listDshSessionDirs, loadAgnesAccounts, locateSlangSessionFile, log, logThrottled, looksLikeImageBuffer, mimeFromBuffer, mimeFromUrl, modelAppliedSessions, modelFailureCooldown, msClassifyFailure, msPickKeys, msReport, parseExtractionJson, readRegisteredSessionIds, resolveVisionChain, safeFetchBuffer, selectStaleSlangCandidates, sessionFileMtime, sessionStickyVision, summarizeSessionRecord, tierHealth, toModelVideo, unwrap, unzipFirstImageBuffer, upsertSlangEntry, visionRetryable, visionSleep, visionTierKey, warmModelScopeVisionImpl, workspaceRegisteredSessionIds } from './bridge-imports-08.js';
// 阶段函数：runStage08（原 D:/qq-bridge-split/src/bridge.js L5018~L5881，共 864 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage08(scope) {
async function getPixelGridMod() {
    if (!scope.pixelGridMod) scope.pixelGridMod = await import('../scripts/image-pixels.mjs');
    return scope.pixelGridMod;
  }

  /**
   * 把一张 message part 编码成像素网格文本。
   * @param {{data?: string, mediaType?: string, name?: string}} part 桥接手里的 image part（data 是 base64）
   * @returns {Promise<string|null>} 失败返回 null（调用方据此退回转述），绝不抛。
   */
  // 函数体已搬到 src/bridge-build-pixel-grid-text.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildPixelGridTextImpl = null;
  async function buildPixelGridText(...args) {
    if (!buildPixelGridTextImpl) buildPixelGridTextImpl = createBuildPixelGridText({ log: log, getPixelGridMod, PIXEL_GRID: scope.PIXEL_GRID });
    return buildPixelGridTextImpl(...args);
  }

  // ── 多模态目录能力索引（2026-12-05 根治「色素块」）─────────────────────────
  //
  // 病灶：判定「这档能不能看图」只认 config 里实测白名单 visionCapable（现 3 档），
  // 完全不读 magpie 模型目录。同一批模型在 WB 侧图片直接作为 image part 进模型、啥都能看，
  // 桥接这边却把私聊链 8 档里的 7 档判成「没有孪生 route，物理收不下原图」→ 全走像素网格。
  // 两套系统的能力判定不共享，就是「为啥 WB 啥都能看、小吉只看到色素块」的根因。
  //
  // 改造（受社区方案启发：llm-sv-tabs active probe / Reasonix 5 级证据 / dsh-vision-router
  // v2 capability routing）：补一个**声明层**能力源——从 magpie/models.json 建「目录里
  // modalities.input 含 image（或 attachment:true）的模型名」索引。声明 ≠ 实测，所以
  // 声明档只进「待背书」候选，绝不冒充 proven；实测拒收的档仍由 VISION_BLIND_TIERS 一票否决。
  //
  // 按**模型名**索引而非 provider/model：magpie 的 provider（aihubmix/requesty/kilo…）与
  // 桥接链 provider（wps-lingxi/officeace/raccoon…）不同名，但它们指向同一个上游模型；
  // 同一模型名在不同 provider 下声明可能不同（deepseek-v4.1-flash 在 aihubmix=IMAGE、
  // cloudcode=text），取「任一家声明支持」= 宽松候选，最终仍由实测/盲名单把关。
  const MAGPIE_MODELS_PATH = 'D:/agent-data/.dsh/our-free-model/magpie/cache/magpie/models.json';


  // 启动时建一次索引（读盘失败 = 空集，绝不拖垮桥接启动）。
  const CATALOG_IMAGE_MODELS = (() => {
    try {
      const idx = buildCatalogImageIndex(scope.readJsonSafe(MAGPIE_MODELS_PATH, null, true));
      log(`[vision] 目录能力索引就绪：${idx.size} 档声明可看图（${scope.path.basename(MAGPIE_MODELS_PATH)}，trustCatalogImages=${scope.IMAGE_DESCRIBE.trustCatalogImages ? 'on' : 'off'}）`);
      return idx;
    } catch (error) {
      log(`[vision] 目录能力索引读取失败（退回旧判定）：${error?.message ?? error}`);
      return new Set();
    }
  })();

  /** 目录里这个模型名有没有声明支持图片输入。 */
  function catalogDeclaresImage(model) {
    if (!model || !CATALOG_IMAGE_MODELS.size) return false;
    return CATALOG_IMAGE_MODELS.has(String(model));
  }

  /**
   * 2026-12-05 根治「加了一堆厂商还是只有 kilo」：目录声明 image 的链档，
   * 在本轮有图时能不能自己看图（而不是永远借 kilo 独苗 / 退化成像素网格）。
   *
   * 背景：pickVisionTier 把 catalog 档放在 unproven 第③步兜底，白名单 kilo 在
   * 第②步就先返回；且 ensureChatModel 的 vtProven 只认 via='direct'/proven twin，
   * via='catalog' 一律「不换档」。结果：目录索引建了 2729 档，线上切档时 catalog
   * 档一次都没真正上过位，25:14 日志仍是「wps-lingxi 吃不下图 → 改用 kilo」。
   *
   * 这里给出「链档本尊自己就能看图」的判据：开关开 + 目录声明 image + 所有实测
   * 负面闸门（盲名单/twin-missing/冷却/健康/探针/排除/付费/窗口）全过。满足时
   * ensureChatModel 不再换到 kilo，canReceiveImages 已放行原图 → 链档原图直给。
   * 不满足时行为完全不变（照旧借 kilo 或转述），所以默认关时零风险。
   */
  // 函数体已搬到 src/bridge-catalog-tier-can-see-images.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let catalogTierCanSeeImagesImpl = null;
  function catalogTierCanSeeImages(...args) {
    if (!catalogTierCanSeeImagesImpl) catalogTierCanSeeImagesImpl = createCatalogTierCanSeeImages({ tierHealth: tierHealth, isTierBlocked: scope.isTierBlocked, recentBadCount: scope.recentBadCount, tierProbe: scope.tierProbe, visionProviderExcluded, visionTierPaidAllowed, catalogDeclaresImage, visionTierFitsContext, IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE, VISION_BLIND_TIERS: scope.VISION_BLIND_TIERS, VISION_TWIN_MISSING: scope.VISION_TWIN_MISSING });
    return catalogTierCanSeeImagesImpl(...args);
  }
  scope.catalogTierCanSeeImages = catalogTierCanSeeImages;

  /**
   * 综合判定一档的图片能力来源（三层：实测白名单 > 盲名单 > 目录声明）。
   * @returns {{source: 'proven'|'blind'|'catalog'|'none', sees: boolean}}
   *   proven  = 实测白名单，能直读原图；
   *   blind   = 实测拒收/灾难档，一票否决（即便目录声明 image）；
   *   catalog = 目录声明可看图但未实测背书，只作待背书候选；
   *   none    = 无来源。
   */


  /** 这一档模型能不能**直接**读图（只看白名单，不看目录声明）。 */
  function modelSeesImages(provider, model) {    if (!model) return false;
    const list = scope.IMAGE_DESCRIBE.visionCapable;
    if (!list.length) return false;
    return list.includes(provider ? `${provider}/${model}` : '') || list.includes(String(model));
  }
  scope.modelSeesImages = modelSeesImages;

  /**
   * 这一轮要不要把图交给识图插件转文字。
   * @param {{provider?: string, model?: string}|null} target 本轮将要使用的模型。
   *   null / inherit（模型由 DSH 侧决定）一律按「看不见」处理——宁可多转述一次，
   *   也不让模型对着自己看不见的 image part 瞎猜。
   */
  // 函数体已搬到 src/bridge-should-describe-images.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let shouldDescribeImagesImpl = null;
  function shouldDescribeImages(...args) {
    if (!shouldDescribeImagesImpl) shouldDescribeImagesImpl = createShouldDescribeImages({ canReceiveImages, modelSeesImages: scope.modelSeesImages, IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE });
    return shouldDescribeImagesImpl(...args);
  }

  // ── 「✓ 识图」按钮联动（2026-11-05 晚 · 用户澄清后的正确落点）────────────
  // 老大说的「视觉插件」不是上面的 Agnes 转述，是 dsh-vision-router 在 DSH 桌面版
  // 输入框旁的「👁 识图 ✓」开关。插件 v3.1.1 会给每个 live provider 注册一个
  // `<provider>-vision` 孪生 route（autoWrapProviders 默认 true，模型列表镜像原档、
  // 只把 inputModalities 标成 ['text','image']）。把会话 selectModel 到这个 twin，
  // 就等于把按钮勾上；切回原 provider 就是关掉，脑子模型仍是同一档、没换模型。
  // 为什么落在桥接：桥接每次唤醒都 selectModel，是「模型调度的唯一主人」，人手动
  // 勾的识图会被下一次唤醒覆盖 —— 联动必须放在同一个收口点（ensureChatModel）。
  // 三道安全阀：① 配置缺字段/没开 → 完全不切，保持旧行为；② twin route 不存在时
  // selectModel 失败 → 自动退回原档（宁可不勾，不能让会话挂掉）；③ 实测能直读图的档
  // 不切 wrapper，原图直接进模型。
  scope.VISION_WRAPPER = (() => {
    const m = scope.cfg.socialV2?.media?.visionWrapper;
    const suffix = (typeof m?.routeSuffix === 'string' && m.routeSuffix.trim())
      ? m.routeSuffix.trim() : '-vision';
    return { enabled: m?.enabled === true, suffix };
  })();

  // 2026-11-29 二次代价优化：把「首次带图那一次换档」挪到上下文最便宜的时候。
  // 会话刚建/还很短时直接预切到实测 ✅ 的识图入口，之后带图零切换。
  // 为什么不能等带图时再切：那时上下文已经十几万 token，一次换档就是全量重算（实测 12 万）；
  // 而会话头几轮只有几千 token，同样切一次几乎不花钱。0 表示新会话/账本未热，也按最便宜算。
  scope.VISION_PREWARM_MAX_CTX = (() => {
    const n = Number(scope.cfg.socialV2?.media?.visionWrapper?.prewarmMaxContextTokens);
    return Number.isFinite(n) && n >= 0 ? n : 30000;
  })();

  // 用户 2026-11-05 明令「我不是要你换模型」：识图失败时不再把会话临时切到视觉模型。
  // 缺省 false（旧代码才会切），想恢复老兜底显式置 true。
  scope.VISION_MODEL_FALLBACK = scope.cfg.socialV2?.media?.visionModelFallback === true;

  // ── 专职看图链（2026-11-29，A+C 改造）────────────────────────────────
  // 老大的判断：聊天档兼职看图不可靠（kilo 免费档在 4 人图上只数出 3 人、小字 120s 超时）。
  // 所以把「看图」拆出来交给专门的视觉档：带图轮次先按这条链挑第一个健康档，
  // 挑不到才回落到老逻辑（链内 twin / 白名单）。
  // 链首 zhipu-vision/glm-4.7-flash 是实测过的：同一张 4 人图数对 4/4、47.7s；
  // 链尾 nemotron-3.5-super-vl 是 1M 窗口的免费视觉档，做兜底。
  // 代价：带图轮次会跨 provider 换一次模型（提示词缓存废一次），所以会话会粘在视觉档上
  // （见 sessionStickyVision），避免每张图都来回切。
  const VISION_CHAIN = resolveVisionChain(scope.cfg);

  // ── 魔搭视觉档冷启动预热（2026-11-29 22:54；实现外移到 src/vision/vision-warm.js）──────────
  scope.warmModelScopeVision = () => warmModelScopeVisionImpl({
    chain: VISION_CHAIN, pickKeys: msPickKeys, report: msReport, classify: msClassifyFailure, log: log
  });

  // 「这个 provider/模型压根没有 vision 孪生」的否定缓存（2026-11-15 加）。
  // 现场：私聊链换成 codearts 后，每轮唤醒都白试一次 codearts-vision ——
  //   00:55:37 [vision] 识图 route codearts-vision 不可用，已退回 codearts（识图不打开）：
  //     session.selectModel failed: session/model-unavailable: Select an available model…
  // 根因：dsh-vision-router 只给 cordis.patch.yml 里 `wrappedProviders` 列到的 provider 注册
  // `<provider>-vision` 孪生；codearts 不在名单里（见 cordis.patch.yml 第 471 行注释）。
  // 判据用「DSH 真实回报的 model-unavailable」，而不是在桥接里再抄一份 wrappedProviders ——
  // 抄一份就会漂移（插件名单改了桥接不知道），而 DSH 的报错本身就是权威答案。
  // 键用 provider/model：wrappedProviders 支持只包装某几个模型（如 router 只 loomy-glm），
  // 「router-vision 存在」并不代表 router 的每一档都有孪生。
  // 生命周期与 VISION_WRAPPER 一致（都只在启动时读一次 cfg），桥接重启即清空。
  scope.VISION_TWIN_MISSING = scope.APP_STATE.media.VISION_TWIN_MISSING;

  /** 返回本轮该切到的 twin route（= 打开「✓ 识图」）；不需要开就返回 null。 */
  // 函数体已搬到 src/bridge-vision-wrapper-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let visionWrapperForImpl = null;
  function visionWrapperFor(...args) {
    if (!visionWrapperForImpl) visionWrapperForImpl = createVisionWrapperFor({ modelSeesImages: scope.modelSeesImages, VISION_WRAPPER: scope.VISION_WRAPPER, VISION_BLIND_TIERS: scope.VISION_BLIND_TIERS, VISION_TWIN_MISSING: scope.VISION_TWIN_MISSING });
    return visionWrapperForImpl(...args);
  }
  scope.visionWrapperFor = visionWrapperFor;

  // ── 「这一轮真的要看到图」时该用哪一档（2026-11-17 根治）───────────────────
  //
  // 病灶（实测铁证，scripts/probe-vision.mjs 01:16 那一跑）：
  //   officeace/openpangu-2.1-pro → ❌ prompt: session/attachment-invalid
  //                                    Model "openpangu-2.1-pro" does not support image input.
  //   router/loomy-glm            → ❌ 答非所问（declared image, 实际看不见，纯猜）
  //   router-vision/loomy-glm     → ✅ 灰绿色（真读到像素）
  //   bailian/deepseek-v4.1-flash → ✅ 绿色
  //
  // 也就是说：**档本身吃不下的图，给它开「✓ 识图」也没用** —— twin route 只是把
  // inputModalities 声明成 ['text','image'] 再把字节透传给上游，上游照样
  // attachment-invalid。私聊链目前停在链第 2 档 officeace（链头 loomy-glm 常被 429
  // 顺延掉），于是**每一轮都物理上不可能看到图**，无论 policy / twin / localPath 怎么修。
  //
  // 所以「有图的那一轮」必须换成链里第一个真能读图的档：
  //   ① 白名单档（实测能直读图，原图直接进模型）
  //   ② 有 `<provider>-vision` 孪生的档（同模型 + 识图，等价于手动勾「✓ 识图」）
  // 链里一个都没有 → 退回白名单里的第一个可用档（visionCapable 本身就是"实测能读"的名单）。
  // 找不到就返回 null：保持原档，由上层按"这一轮看不见"处理，绝不硬塞 image part。
  //
  // 两条硬教训（都来自 probe-vision 实跑，别再犯）：
  //   ① **twin 注册成功 ≠ 能看见相位**。officeace-vision 能 selectModel 成功、不报错，
  //      上游照样 attachment-invalid；更阴的是「声明了 image、实际看不见、然后一本正经
  //      胡说」——router/loomy-glm 把纯绿 [0,200,90] 答成「红色」。这种错法比"看不见"
  //      更难发现，用户只会觉得小吉在胡说八道。
  //   ② 所以排序必须是「**实测 prove 过** > 白名单直读 > 没验证过的 twin > 放弃」，
  //      不能按链序见到 twin 就用。`probe-vision` 里 router-vision/loomy-glm 是 ✅ 的，
  //      codearts-vision/openpangu-2.0-pro 是**没验证过**的（doctor 里它已经跑了 47 步，
  //      㬔图照样看不见就是它的证词）。
  // 白名单/孪生名单都可被 config 覆盖，改配置即调序，不必改代码。
  scope.VISION_PROVEN_TWINS = (() => {
    const m = scope.cfg.socialV2?.media?.imageDescribe;
    const raw = Array.isArray(m?.visionTwinsProven) ? m.visionTwinsProven : null;
    if (raw) return raw.map((s) => String(s).trim()).filter(Boolean);
    // 默认值 = probe-vision.mjs 2026-11-17 01:16 那一跑里 ✅ 的孪生档
    return ['router-vision/loomy-glm'];
  })();

  // 「这台机器上实测**喂图必挂**的档」——连试都别试。
  // officeace 是硬铁证（prompt: session/attachment-invalid: Model "openpangu-2.1-pro"
  // does not support image input），给了 image part 的结果是**整轮 prompt 失败**，
  // 用户那边直接收不到回复 —— 比"看不见但还能说话"差得多。codearts 同厂同族，
  // 且 doctor 记录它在 codearts-vision 上跑了 47 步、图照样没看见，按同类处理。
  scope.VISION_BLIND_TIERS = (() => {
    const m = scope.cfg.socialV2?.media?.imageDescribe;
    const raw = Array.isArray(m?.visionBlind) ? m.visionBlind : null;
    if (raw) return new Set(raw.map((s) => String(s).trim()).filter(Boolean));
    return new Set(['officeace/openpangu-2.1-pro', 'codearts/openpangu-2.0-pro']);
  })();

  // 私聊/internal 的 provider 排除名单（dsh.privateExcludeProviders 等）。
  // 必须在这里也尊重一次：否则「为了看图」会把私聊悄悄送到被明令排除的 provider 上
  // （11-09 老大定的「私聊不走智谱只走 hf 和百炼」、以及后来把 hf/百炼 也划出去，
  //  都是为了钱包：识图借档不能变成绕过这条规则的后门）。
  // 函数体已搬到 src/bridge-vision-provider-excluded.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let visionProviderExcludedImpl = null;
  function visionProviderExcluded(...args) {
    if (!visionProviderExcludedImpl) visionProviderExcludedImpl = createVisionProviderExcluded({ cfg: scope.cfg });
    return visionProviderExcludedImpl(...args);
  }

  // 这一档窗口装不装得下当前会话上下文。装不下就别派过去 —— 换档结果撞 1261 上下文超限，
  // 比"看不见图"更糟（整轮失败 + 白烧一遍 prompt）。
  // 函数体已搬到 src/bridge-vision-tier-fits-context.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let visionTierFitsContextImpl = null;
  function visionTierFitsContext(...args) {
    if (!visionTierFitsContextImpl) visionTierFitsContextImpl = createVisionTierFitsContext({ currentContextTokens: scope.currentContextTokens, chainPolicy: scope.chainPolicy, modelWindowOf: scope.modelWindowOf });
    return visionTierFitsContextImpl(...args);
  }

  // 群聊禁付费（dsh.modelChainPolicy.kindCeiling.group = "before-paid"）在选识图档时同样有效。
  // 不敬这条就会出大事：白名单里唯一直读的档 bailian/deepseek-v4.1-flash 是**付费档**
  // （paidTiers 里点名的），privateExcludeProviders 只管私聊、管不到群聊 ——
  // 也就是「为了看图」会把群聊悄悄送上付费档，直接违反 11-11 定的「智普只能给群聊 / 群聊不花钱」。
  // 判据与 beforePaidChain 同一份名单，绝不另抄一套（抄了就会漂移）。
  // 函数体已搬到 src/bridge-vision-tier-paid-allowed.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let visionTierPaidAllowedImpl = null;
  function visionTierPaidAllowed(...args) {
    if (!visionTierPaidAllowedImpl) visionTierPaidAllowedImpl = createVisionTierPaidAllowed({ kindOfKey: kindOfKey, chainPolicy: scope.chainPolicy });
    return visionTierPaidAllowedImpl(...args);
  }

  // 函数体已搬到 src/bridge-vision-tier-picker.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pickVisionTierImpl = null;
  function pickVisionTier(...args) {
    if (!pickVisionTierImpl) pickVisionTierImpl = createPickVisionTier({ resolveModelChain: scope.resolveModelChain, isTierBlocked: scope.isTierBlocked, recentBadCount: scope.recentBadCount, tierProbe: scope.tierProbe, visionProviderExcluded, visionTierPaidAllowed, modelSeesImages: scope.modelSeesImages, visionTierFitsContext, visionWrapperFor: scope.visionWrapperFor, catalogDeclaresImage, currentContextTokens: scope.currentContextTokens, modelWindowOf: scope.modelWindowOf, cfg: scope.cfg, VISION_BLIND_TIERS: scope.VISION_BLIND_TIERS, VISION_PROVEN_TWINS: scope.VISION_PROVEN_TWINS, IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE, tierHealth: tierHealth, logThrottled: logThrottled, kindOfKey: kindOfKey, REASONING_EFFORT_DEFAULT: scope.REASONING_EFFORT_DEFAULT });
    return pickVisionTierImpl(...args);
  }
  scope.pickVisionTier = pickVisionTier;

  // 提示词按「群聊里有人发了张图、机器人得看懂」来写：分类 + 主体动作 + 环境 + 逐字转写文字 + 梗意。
  // 特别是**文字逐字转写**——截图/表情包里的字往往才是信息主体，漏了就等于没看懂。
  const DESCRIBE_PROMPT = [
    '你在帮一个群聊机器人「看」别人刚发的图片。请用中文写一段客观描述（200 字以内）：',
    '1) 先判断类型：照片 / 截图 / 表情包 / 插画 / 文档照；',
    '2) 主体与动作：谁、在做什么、几个人、什么动物或物体；',
    '3) 场景环境：地点、时间感、光线、整体色调；',
    '4) 图里所有可见文字**逐字转写**（截图里的聊天内容、按钮、标题、字幕尤其不能漏）；',
    '5) 若是表情包或梗图，说明它在表达什么情绪或梗。',
    '只描述看得见的东西，不要猜测图外信息，不要评价好不好看。'
  ].join('\n');

  // 函数体已搬到 src/bridge-describe-image-via-agnes.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let describeImageViaAgnesImpl = null;
  async function describeImageViaAgnes(...args) {
    if (!describeImageViaAgnesImpl) describeImageViaAgnesImpl = createDescribeImageViaAgnes({ loadAgnesAccounts: loadAgnesAccounts, log: log, IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE, DESCRIBE_PROMPT });
    return describeImageViaAgnesImpl(...args);
  }

  // ── 视觉转述工作会话（2026-11-29）────────────────────────────────────
  // 定位：**兜底**，不再是默认路径。2026-11-29 20:0x 老大定调「不能让他真看到图嘛」后，
  // 带图轮次优先把原图直给聊天档自己的实测 ✅ 识图入口（<provider>-vision 孪生），
  // 只有聊天档真收不下原图（officeace/codearts 这类盲档、或未验证孪生）时才走这里转述。
  // 为什么不切聊天会话的模型：prompt 缓存按「模型+端点」绑定，一换档整段上下文全价重算
  // （实测一次 12 万 token）。转述会话是独立后台会话，主会话模型始终不变。
  // 复用黑话学习会话那套「不映射 QQ、只收 turn」的事件泵，所以只加一个会话、不碰主泵。
  scope.visionWorkerSessionId = null;
  let visionWorkerQueue = Promise.resolve();  // 串行：一个工作会话同时只跑一张图
  const visionDescribeCache = scope.APP_STATE.media.visionDescribeCache;
  const VISION_DESCRIBE_TTL_MS = 6 * 3600_000;

  // 函数体已搬到 src/bridge-vision-worker.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let ensureVisionWorkerSessionImpl = null;
  async function ensureVisionWorkerSession(...args) {
    if (!ensureVisionWorkerSessionImpl) ensureVisionWorkerSessionImpl = createEnsureVisionWorkerSession({ log: log, path: scope.path, fs: scope.fs, unwrap: unwrap, visionTierKey: visionTierKey, VISION_ROLE_RESET: VISION_ROLE_RESET, resolvePresetName: scope.resolvePresetName, waitLearnerTurn: scope.waitLearnerTurn, cfg: scope.cfg, learnerSessions: scope.learnerSessions, api: scope.api, VISION_CHAIN, readJsonSafe: scope.readJsonSafe, VISION_SESSION_FILE: scope.VISION_SESSION_FILE, visionTierCooling: scope.visionTierCooling, STATE_DIR: scope.STATE_DIR, visionTierFail: scope.visionTierFail, atomicWriteJson: scope.atomicWriteJson, visionTierOk: scope.visionTierOk , getVisionWorkerSessionId: () => scope.visionWorkerSessionId, setVisionWorkerSessionId: (v) => { scope.visionWorkerSessionId = v; } });
    return ensureVisionWorkerSessionImpl(...args);
  }

  // ── 视觉档超时重试（2026-11-29 23:11）───────────────────────────────────
  // 社区口径（Cherry Studio / full jitter）：只有超时、429、5xx 这类「暂时性」失败才重试，
  // 400/401/额度耗尽这类永久失败直接放弃；最多 1 次，总预算封顶，别让冷启动拖死整轮。
  // 桥接看不到 DSH→ModelScope 的 HTTP 响应，可观测信号只有 turn 超时/空文本，
  // 所以重试粒度是「整次转述」（同一工作会话重发一次图+提示词），不是 HTTP 层重放。
  // 两次 prompt 内容相同：若首次回答其实晚到，会被新 waiter 消费，结果等价、不会串台。
  const VISION_RETRY_BASE_MS = 800;      // full jitter 上界：首次退避 0~800ms
  const VISION_RETRY_CAP_MS = 2000;      // 退避硬上限（留余量给以后多次重试）
  const VISION_TURN_TOTAL_MS = 210_000;  // 含重试的总预算：首次 120s + 退避 + 余量
  function visionRetryDelay() {
    return Math.floor(Math.random() * Math.min(VISION_RETRY_CAP_MS, VISION_RETRY_BASE_MS));
  }

  /**
   * 用专职视觉档把一张图转述成文字。失败抛错，调用方回落 Agnes。
   * @returns {Promise<string>}
   */
  // 函数体已搬到 src/bridge-vision-describe.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let describeImageViaWorkerImpl = null;
  async function describeImageViaWorker(...args) {
    if (!describeImageViaWorkerImpl) describeImageViaWorkerImpl = createDescribeImageViaWorker({ crypto: scope.crypto, log: log, VISION_DESCRIBE_PROMPT: VISION_DESCRIBE_PROMPT, visionSleep: visionSleep, fs: scope.fs, visionRetryable: visionRetryable, ensureVisionWorkerSession, visionRetryDelay, waitLearnerTurn: scope.waitLearnerTurn, visionDescribeCache, VISION_DESCRIBE_TTL_MS, VISION_TURN_TOTAL_MS, api: scope.api , setVisionWorkerSessionId: (v) => { scope.visionWorkerSessionId = v; }, getVisionWorkerQueue: () => visionWorkerQueue, setVisionWorkerQueue: (v) => { visionWorkerQueue = v; } , readJsonSafe: scope.readJsonSafe, VISION_SESSION_FILE: scope.VISION_SESSION_FILE, visionTierOk: scope.visionTierOk, visionTierFail: scope.visionTierFail});
    return describeImageViaWorkerImpl(...args);
  }

  // 2026-12-11 修正：收图自动识图落盘的 desc 注入——辅助模型（VISION_CHAIN）优先，Agnes 仅兜底。
  // 看图的主力一直是辅助模型链（VISION_CHAIN：Trae/Doubao-Seed、our-free-model/nemotron、魔搭 Intern-S2），
  // 由 describeImageViaWorker 的独立视觉会话逐档 selectModel 完成——这是长期验证过的路线，不能降级成兜底。
  // 注意别把主档内联看图的「gwchat-vision route 不可用」当成 worker 失败：那是主会话挂孪生档，与此独立会话无关。
  // Agnes 通道存在端点/模型名错配（agnes 端点 + DSH 视觉档模型名），只作最后兜底，两路都挂才按失败计数、不落盘。
  // 两路失败各打一行，便于下次真图 0 落盘时定位是哪一路挂的。
  // 函数体已搬到 src/bridge-auto-viewed-desc.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let autoViewedDescImpl = null;
  async function autoViewedDesc(...args) {
    if (!autoViewedDescImpl) autoViewedDescImpl = createAutoViewedDesc({ log: log, describeImageViaWorker, describeImageViaAgnes });
    return autoViewedDescImpl(...args);
  }
  // 后台自动识图：不 await、异常全吞。只处理别人发的图（isOwner 由调用处挡掉）。
  // 函数体已搬到 src/bridge-auto-remember-viewed.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let autoRememberViewedImpl = null;
  function autoRememberViewed(...args) {
    if (!autoRememberViewedImpl) autoRememberViewedImpl = createAutoRememberViewed({ autoRememberImages: autoRememberImages, log: log, autoViewedDesc, cfg: scope.cfg });
    return autoRememberViewedImpl(...args);
  }
  scope.autoRememberViewed = autoRememberViewed;

  // ── 动图：直接看视频，而不是看 N 张快照（2026-11-14） ────────────────────
  //
  // 背景：抽帧拼图（media-normalize.js 的 animate 分支）能给的是「N 个静止瞬间」，
  // 帧与帧之间发生了什么永远补不回来 —— 模型只能说「第 1 格手在下面、第 4 格手在上面」，
  // 却说不出「手是怎么抬起来的、抬了多久」。
  //
  // 实测结论（2026-11-14，本机直连 Agnes）：
  //   · `agnes-2.5-flash` 的 /chat/completions 接受 `type:'video_url'`，
  //     `data:video/gif;base64,…` 与 `data:video/mp4;base64,…` 均 HTTP 200；
  //   · 5 秒 / 720p 的 MP4 回包只要 ~2.1s，usage 里带 `video_tokens: 90`；
  //   · 回答天然按时间轴组织（「一开始…过程中…最终…」），不是逐帧罗列。
  // 所以动图优先走这条路；任何一步失败都回落拼图，行为不退化。
  scope.VIDEO_DESCRIBE = (() => {
    const m = scope.cfg.socialV2?.media?.videoDescribe;
    if (!m || typeof m !== 'object') return { enabled: true, model: '' };
    // model 留空 = 跟着识图模型走。但**允许单独指定**：识图模型一旦被换成不支持
    // video_url 的档，视频通道会静默 400，回落拼图后表现就是「动图又退化了」，
    // 排查要花很久。给一个独立开关，换识图模型时不会连坐。
    return {
      enabled: m.enabled !== false,
      model: (typeof m.model === 'string' && m.model.trim()) ? m.model.trim() : ''
    };
  })();

  // 动图的提示词不能照抄图片那五条：图片要「类型/主体/场景/文字/梗」，
  // 动图真正值钱的是**过程与时序**——谁先动、动了多久、怎么收尾、有没有循环。
  const DESCRIBE_VIDEO_PROMPT = [
    '你在帮一个群聊机器人「看」别人发来的一段动图（GIF 或短视频）。请用中文写一段客观描述（250 字以内）：',
    '1) 画面里有什么：主体（人或动物或物体）与场景，一句话带过；',
    '2) **随时间怎么变**（这是重点）：按先后顺序说清动作过程——一开始是什么样，中间做了什么，最后停在什么状态；',
    '3) 具体是哪个部位在动、幅度多大、快还是慢、有没有循环回开头；',
    '4) 有没有画面切换、镜头移动，或者突然出现/消失的东西；',
    '5) 画面里所有可见文字**逐字转写**；若是表情包，说明它在表达什么情绪或梗。',
    '只描述你实际看到的变化；没看清就说不确定，绝不按「静止画面的常识」补剧情。'
  ].join('\n');

  /**
   * 把一段动图（GIF/MP4 字节）交给 Agnes 按时间轴描述。
   * 失败就抛错，由调用方回落抽帧拼图。
   */
  // 函数体已搬到 src/bridge-describe-video-via-agnes.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let describeVideoViaAgnesImpl = null;
  async function describeVideoViaAgnes(...args) {
    if (!describeVideoViaAgnesImpl) describeVideoViaAgnesImpl = createDescribeVideoViaAgnes({ loadAgnesAccounts: loadAgnesAccounts, log: log, VIDEO_DESCRIBE: scope.VIDEO_DESCRIBE, IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE, DESCRIBE_VIDEO_PROMPT });
    return describeVideoViaAgnesImpl(...args);
  }

  /**
   * 动图 → 模型能真正看懂运动的那一份。
   * @returns {Promise<{text:string, note:string}|null>} null = 走不通，调用方回落拼图。
   */
  // 函数体已搬到 src/bridge-describe-animated-for-model.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let describeAnimatedForModelImpl = null;
  async function describeAnimatedForModel(...args) {
    if (!describeAnimatedForModelImpl) describeAnimatedForModelImpl = createDescribeAnimatedForModel({ toModelVideo: toModelVideo, log: log, describeVideoViaAgnes, VIDEO_DESCRIBE: scope.VIDEO_DESCRIBE, modelMediaLimits: scope.modelMediaLimits });
    return describeAnimatedForModelImpl(...args);
  }
  scope.describeAnimatedForModel = describeAnimatedForModel;

  /**
   * 本轮这档能不能真的收到 image part。
   * 决定「Agnes 转述」是**替换**原图还是**与原图并存**：
   *   · 白名单内（实测能直读图）→ 能；
   *   · 有 `<provider>-vision` 孪生的档 → 能（ensureChatModel 会把会话 selectModel 到
   *     孪生 route，那条 route 声明了 inputModalities ['text','image']，DSH 才放行 image part）；
   *   · 其余（如 codearts，vision-router 没给它注册孪生）→ **不能**，只能发文字。
   */
  // 函数体已搬到 src/bridge-can-receive-images.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let canReceiveImagesImpl = null;
  function canReceiveImages(...args) {
    if (!canReceiveImagesImpl) canReceiveImagesImpl = createCanReceiveImages({ modelSeesImages: scope.modelSeesImages, catalogDeclaresImage, visionWrapperFor: scope.visionWrapperFor, VISION_WRAPPER: scope.VISION_WRAPPER, VISION_PROVEN_TWINS: scope.VISION_PROVEN_TWINS, VISION_BLIND_TIERS: scope.VISION_BLIND_TIERS, VISION_TWIN_MISSING: scope.VISION_TWIN_MISSING, IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE });
    return canReceiveImagesImpl(...args);
  }


  /**
   * 把 parts 里的 image 交给 Agnes 转述。
   * QQ 表情（name 以 face- 开头）跳过：它本来就有 qface 文字标签，图小语义弱，
   * 不值得为它多打一次 API。
   *
   * 2026-11-15 改：转述不再「替换」原图而是「并存」——只要这一档真的收得下 image part。
   * 现场（老大反复问「怎么还会看不了图」）：旧版转述成功后 image part 被整段替换成文字，
   * 而 vision-router 的「✓ 识图」开关只是把会话切到 `<provider>-vision` 孪生 route，
   * 让 DSH 允许 image part 通过 —— 图早没了，勾了开关也没东西可看。
   * 两条通路本来是互斥的，模型手里永远只有一段二手描述。
   * 现在：能收图的档 → 描述 + 原图一起给（模型既知道梗，也能自己看细节）；
   *       收不了的档 → 只发描述（发原图会被 DSH 以模态不符拒掉，反而连文字都没了）。
   * @param {{provider?: string, model?: string}|null} target 本轮模型；
   *   给了就按「这档看不看得见图」决定转不转述（见 shouldDescribeImages）。
   * @param {{blindTextOnly?: boolean}} [opts] blindTextOnly：目标档不是实测直读档时
   *   **只给文字、不塞原图**（群聊专用）。群聊链只有 zhipu，-vision 孪生实测看不见像素，
   *   塞原图要么被上游拒掉整轮、要么模型对着看不见的图瞎猜；转述是唯一稳的通路。
   */
  ({ convertImagesToText: scope.convertImagesToText } = createImageText({
    modelSeesImages: scope.modelSeesImages,
    shouldDescribeImages,
    canReceiveImages,
    describeImageViaWorker,
    describeImageViaAgnes,
    buildPixelGridText,
    cfg: scope.cfg,
    PIXEL_GRID: scope.PIXEL_GRID,
    IMAGE_DESCRIBE: scope.IMAGE_DESCRIBE,
  }));

  // 从二代会话的 recentMessages 里按 messageId/seq 找一条含图片的消息，经
  // fetchOneBotImage 安全取字节（与 collectStickerV2 同源逻辑，严禁把原始 URL 交给外部下载）。
  // 函数体已搬到 src/bridge-resolve-ref-image-from-message.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveRefImageFromMessageImpl = null;
  // resolveRefImageFromMessage 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 发送一张「本会话刚生成」的图（image segment 走 OneBot，与表情发送共用 sendChain 保证顺序）。
  // 函数体已搬到 src/bridge-send-generated-image-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.sendGeneratedImageV2Impl = null;
  // sendGeneratedImageV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 收藏聊天里的一张表情（add_custom_face），并按 AI 看到的含义写简短备注（modify_custom_face）。
  // 函数体已搬到 src/bridge-collect-sticker-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let collectStickerV2Impl = null;
  async function collectStickerV2(...args) {
    if (!collectStickerV2Impl) collectStickerV2Impl = createCollectStickerV2({ log: log, findSticker: findSticker, captureSendGuard: scope.captureSendGuard, getSocialV2State: scope.getSocialV2State, fetchOneBotImage: scope.fetchOneBotImage, fetchFaceMedia: scope.fetchFaceMedia, syncStickerLibrary: scope.syncStickerLibrary, bot: scope.bot, cfg: scope.cfg, stickerEntries: scope.stickerEntries , getStickerEntries: () => scope.stickerEntries });
    return collectStickerV2Impl(...args);
  }
  scope.collectStickerV2 = collectStickerV2;

  // 函数体已搬到 src/bridge-save-slang-store.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.saveSlangStoreImpl = null;
  // saveSlangStore 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 僵尸候选清扫（2026-11-20）。
   *
   * 现象：库卡在 2000 条上限、1700+ 条候选没有释义，面板一片「待研究」。
   * 根因不是研究失败，而是「提取不设准入 + 候选只进不出」——噪声词占着容量，
   * 真正反复出现的词反而被挤出主库。治法：候选 + 无释义 + 出现 ≤1 次 +
   * 超过 staleCandidateDays 没动过 → 先落归档文件再移出主库（不是删除，冷档可查）。
   * staleCandidateDays ≤ 0 视为关闭；写入暂停（slangStoreWritable=false）时不扫，
   * 免得把扫描结果写回覆盖磁盘上的正常数据。
   */
  let slangStaleSweptAt = 0;
  // 函数体已搬到 src/bridge-sweep-stale-slang-candidates.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sweepStaleSlangCandidatesImpl = null;
  function sweepStaleSlangCandidates(...args) {
    if (!sweepStaleSlangCandidatesImpl) sweepStaleSlangCandidatesImpl = createSweepStaleSlangCandidates({ selectStaleSlangCandidates: selectStaleSlangCandidates, archiveDroppedSlangEntries: archiveDroppedSlangEntries, defaultSlangArchiveFile: defaultSlangArchiveFile, log: log, saveSlangStore: scope.saveSlangStore, slangStoreWritable: scope.slangStoreWritable, cfg: scope.cfg, SLANG_FILE: scope.SLANG_FILE, getSlangStaleSweptAt: () => slangStaleSweptAt, setSlangStaleSweptAt: (v) => { slangStaleSweptAt = v; }, getSlangEntries: () => scope.slangEntries, setSlangEntries: (v) => { scope.slangEntries = v; } });
    return sweepStaleSlangCandidatesImpl(...args);
  }
  scope.sweepStaleSlangCandidates = sweepStaleSlangCandidates;
  // 启动即清一次；之后提取轮每小时最多顺带一次（见 runSlangExtraction）。
  try { scope.sweepStaleSlangCandidates({ force: true }); } catch (error) { log('僵尸候选清扫失败（不影响启动）:', error?.message ?? error); }
  // 启动时就把超额的库裁到配置上限：否则要等下一次提取（最多 5 分钟）才缩，
  // 用户一打开控制台看到的还是 2000 条爆满。裁剪本身走 saveSlangStore 的归档路径，不丢词。
  try {
    const maxEntries = Math.max(1, Number(scope.cfg.slang?.maxEntries) || SLANG_MAX_ENTRIES);
    if (scope.slangStoreWritable && scope.slangEntries.length > maxEntries) scope.saveSlangStore();
  } catch (error) { log('黑话库启动裁剪失败（不影响启动）:', error?.message ?? error); }


  /**
   * 本地种子释义：只给「没有释义」的词条补，返回是否补上。
   * 调用点：黑话提取的新候选、AI 提交的候选。启动时的整库回填走 slang-seed 的批量版。
   */


  function queueSlangTask(fn) {
    scope.slangTaskChain = scope.slangTaskChain.then(fn).catch((error) => log('黑话学习任务异常:', error?.message ?? error));
    return scope.slangTaskChain;
  }
  scope.queueSlangTask = queueSlangTask;

  // 函数体已搬到 src/bridge-ensure-slang-learner-session.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let ensureSlangLearnerSessionImpl = null;
  async function ensureSlangLearnerSession(...args) {
    if (!ensureSlangLearnerSessionImpl) ensureSlangLearnerSessionImpl = createEnsureSlangLearnerSession({ path: scope.path, fs: scope.fs, unwrap: unwrap, log: log, resolvePresetName: scope.resolvePresetName, invalidateSlangLearnerSession: scope.invalidateSlangLearnerSession, ensureChatModel: scope.ensureChatModel, cfg: scope.cfg, slangLearnerSessionId: scope.slangLearnerSessionId, learnerSessions: scope.learnerSessions, api: scope.api , readJsonSafe: scope.readJsonSafe, SLANG_SESSION_FILE: scope.SLANG_SESSION_FILE, STATE_DIR: scope.STATE_DIR, atomicWriteJson: scope.atomicWriteJson, getSlangLearnerSessionId: () => scope.slangLearnerSessionId, setSlangLearnerSessionId: (v) => { scope.slangLearnerSessionId = v; } });
    return ensureSlangLearnerSessionImpl(...args);
  }
  scope.ensureSlangLearnerSession = ensureSlangLearnerSession;

  /**
   * 归档桥接自己派生的「机器会话」（黑话学习器等）。
   *
   * 2026-10-30：这些会话作废后如果不归档，会像一次性餐具一样堆在 DSH 聊天区。
   * 实测 ~/.dsh/storages/session_projcache 下 253 个会话只归档了 19 个，其中
   * slang-agent 工作区独占 92 个孤儿 —— 全部来自
   * 「提取/研究报错 → invalidateSlangLearnerSession → 下次 ensure 时新建」，
   * 而旧会话从这条路径走时永远没人收。
   *
   * 只归档、**绝不删除**：DSH 的归档会话在聊天列表里仍可捞回，风险可控。
   * 失败只记日志：归档是收尾动作，不该反过来卡住正在跑的黑话学习任务。
   */
  function archiveMachineSession(sessionId, tag) {
    if (!sessionId || !scope.dshReady) return;
    scope.api.events.forget?.(sessionId);
    void scope.withTimeout(scope.api.workspace.archiveSession({ sessionId }), scope.DSH_CONTROL_TIMEOUT_MS, 'archiveSession')
      .then(() => log(`已归档机器会话 ${tag} -> ${sessionId}`))
      .catch((e) => log(`归档机器会话失败 ${tag} -> ${sessionId}: ${e?.message ?? e}`));
  }
  scope.archiveMachineSession = archiveMachineSession;

  /**
   * 会把 CWD 落在这些目录下的会话判为「机器派生」。
   *
   * 这些地方是桥接自己铺出来跑临时任务的工作区，从来不是人站在 GUI 里手开的：
   *   slang-agent   黑话学习器（实测 92 个孤儿，最大户）
   *   agents        reserved2 聊天会话的工作目录
   *   verify-*      一次性验证任务
   * 外加 mnemon 自动派生的 delegated review/write 会话（按标题前缀识别，
   * 它的 cwd 会在 rooms / default-workspace 之间漂移，只能按标题判）。
   *
   * ⚠️ 反向约定同样重要：**不在**这份清单里的一律不动。用户在 GUI 里手工开的会话
   * （Documents\deepseek-harness\...、/srv/… 等）再旧也不碰 ——
   * 宁可漏扫，不可误归档别人的东西。
   */
  const MACHINE_SESSION_CWD_MARKERS = [
    scope.path.join(scope.STATE_DIR, 'slang-agent'),
    scope.path.join(scope.STATE_DIR, 'agents'),
    scope.path.join(scope.STATE_DIR, 'verify-humanform'),
    scope.path.join(scope.STATE_DIR, 'verify2'),
  ];
  const MACHINE_SESSION_TITLE_RE = /^\[dsh-mnemon:delegated (review|write)\]/i;


  /**
   * 读出「登记在 workspace 里」的会话 id。
   *
   * 2026-10-30 教训（重要，别再踩）：磁盘 `session_projcache/sessions/` 下有 253 个会话文件，
   * 但 DSH 聊天列表只显示 `tables.workspaces[*].sessionIds` 去重后**减去** `archivedSessionIds`
   * 的那部分（实测 117 - 86 = 31 个）。**没有登记的会话根本不在列表里**，
   * 对它们调 `archiveSession` 会返回成功但**什么也不做**（no-op）——
   * 于是清扫日志打出「已归档 40 个」而台账里一个都没多，属于**假成功**，
   * 比失败更危险（让人以为已经清干净了，回头再清一遍还是这个数）。
   *
   * 所以候选集合必须从**登记表**取，而不是从磁盘目录取。
   */


  /**
   * 找出「机器派生、已经没事干、但还挂在聊天列表里」的孤儿会话。
   * 只读，不产生任何副作用 —— 真正归档要由 sweepOrphanMachineSessions({ apply:true }) 触发。
   *
   * 2026-10-30 修订：候选必须**同时**满足「登记在 workspace 里」。
   * 只从磁盘取会把 68 个 DSH 根本不显示的残骸当成待归档对象，逐条调 API 全部空转。
   */
  // 函数体已搬到 src/bridge-find-orphan-machine-sessions.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let findOrphanMachineSessionsImpl = null;
  function findOrphanMachineSessions(...args) {
    if (!findOrphanMachineSessionsImpl) findOrphanMachineSessionsImpl = createFindOrphanMachineSessions({ readRegisteredSessionIds: readRegisteredSessionIds, listDshSessionDirs: listDshSessionDirs, fs: scope.fs, path: scope.path, MACHINE_SESSION_CWD_MARKERS, MACHINE_SESSION_TITLE_RE , readArchivedSessionIds: scope.readArchivedSessionIds, state: scope.state});
    return findOrphanMachineSessionsImpl(...args);
  }

  /**
   * 清理机器会话孤儿。
   *
   * 2026-10-30：实测 ~/.dsh 下 253 个会话只归档了 19 个，聊天列表被机器一次性会话
   * 淹没（slang-agent 独占 92 个）。invalidateSlangLearnerSession 那侧已经改成
   * 「作废即归档」，但**存量**没人收拾 —— 这个函数就是干这个的。
   *
   * 安全边界（按这条链路上一贯的口径：宁可漏扫，不可误归档）：
   *   - 默认 dryRun，必须显式 apply:true 才会真的调用 DSH；
   *   - 只碰机器工作区/mnemon 派生会话，GUI 手开的会话一律排除；
   *   - 排除当前活跃映射、排除已归档、排除过新的会话；
   *   - 限量（默认 200）+ 逐条记日志，出问题能精确定位到某一条。
   */
  // 函数体已搬到 src/bridge-sweep-orphan-machine-sessions.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sweepOrphanMachineSessionsImpl = null;
  async function sweepOrphanMachineSessions(...args) {
    if (!sweepOrphanMachineSessionsImpl) sweepOrphanMachineSessionsImpl = createSweepOrphanMachineSessions({ log: log, path: scope.path, findOrphanMachineSessions, api: scope.api , withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, readArchivedSessionIds: scope.readArchivedSessionIds});
    return sweepOrphanMachineSessionsImpl(...args);
  }
  scope.sweepOrphanMachineSessions = sweepOrphanMachineSessions;


  /**
   * @param workspaceIds 可选：workspace.json 里在册的会话 id 集合（读不到传 null = 不做这层过滤）。
   *   放在参数里而不是函数内直读，是为了回归脚本能注入固定集合，不去读真实运行态。
   */
  // 函数体已搬到 src/bridge-find-superseded-bridge-sessions.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let findSupersededBridgeSessionsImpl = null;
  function findSupersededBridgeSessions(...args) {
    if (!findSupersededBridgeSessionsImpl) findSupersededBridgeSessionsImpl = createFindSupersededBridgeSessions({ sessionFileMtime: sessionFileMtime, canArchiveSession: canArchiveSession, sessionRetentionCfg: scope.sessionRetentionCfg, canArchiveSupersededPrivate: scope.canArchiveSupersededPrivate , state: scope.state, readArchivedSessionIds: scope.readArchivedSessionIds});
    return findSupersededBridgeSessionsImpl(...args);
  }

  /**
   * 「登记册之前就留下的」遗留会话（2026-11-05 补）。
   *
   * 为什么还需要这一支：登记册 state.bridgeSessions 是 2026-11-05 才加的，**之前**
   * 被换掉的会话一个都没登记；而且登记册有 400 条上限，老的会被裁掉。只按登记册扫，
   * 结果就是老大看到的「一个群四个人，工作区 115 个会话、同一个人名出现好几次」。
   *
   * 判据改成「位置 + 状态」，不再依赖登记：
   *   ① 会话属于**桥接专用工作区**（path === cfg.sessionCwd，默认 /srv/qq-bridge\state\agents），
   *      这个目录下不存在人手开的闲聊会话；
   *   ② 现在没有任何 key 映射到它；
   *   ③ 不在已归档清单里；
   *   ④ 会话文件安静 ≥ quietMs（默认 10 分钟），正在跑的一律不碰。
   * 归档只是「从列表挪进归档区」，DSH 里可以取消归档，不是删除。
   */
  // 函数体已搬到 src/bridge-find-legacy-superseded-sessions.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let findLegacySupersededSessionsImpl = null;
  function findLegacySupersededSessions(...args) {
    if (!findLegacySupersededSessionsImpl) findLegacySupersededSessionsImpl = createFindLegacySupersededSessions({ path: scope.path, os: scope.os, fs: scope.fs, sessionFileMtime: sessionFileMtime, sessionRetentionCfg: scope.sessionRetentionCfg, cfg: scope.cfg , state: scope.state, readArchivedSessionIds: scope.readArchivedSessionIds, STATE_DIR: scope.STATE_DIR});
    return findLegacySupersededSessionsImpl(...args);
  }

  // 函数体已搬到 src/bridge-sweep-superseded-bridge-sessions.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let sweepSupersededBridgeSessionsImpl = null;
  async function sweepSupersededBridgeSessions(...args) {
    if (!sweepSupersededBridgeSessionsImpl) sweepSupersededBridgeSessionsImpl = createSweepSupersededBridgeSessions({ workspaceRegisteredSessionIds: workspaceRegisteredSessionIds, canArchiveSession: canArchiveSession, log: log, findSupersededBridgeSessions, findLegacySupersededSessions, canArchiveSupersededPrivate: scope.canArchiveSupersededPrivate, api: scope.api , withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS, readArchivedSessionIds: scope.readArchivedSessionIds});
    return sweepSupersededBridgeSessionsImpl(...args);
  }
  scope.sweepSupersededBridgeSessions = sweepSupersededBridgeSessions;

  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
function invalidateSlangLearnerSession(...args) {
    if (!scope.invalidateSlangLearnerSessionImpl) scope.invalidateSlangLearnerSessionImpl = createInvalidateSlangLearnerSession({ fs: scope.fs, summarizeAndDeleteSlangSession: scope.summarizeAndDeleteSlangSession, archiveMachineSession: scope.archiveMachineSession, learnerWaiters: scope.learnerWaiters, learnerCollectors: scope.learnerCollectors, learnerSessions: scope.learnerSessions , SLANG_SESSION_FILE: scope.SLANG_SESSION_FILE, getSlangLearnerSessionId: () => scope.slangLearnerSessionId, setSlangLearnerSessionId: (v) => { scope.slangLearnerSessionId = v; }});
    return scope.invalidateSlangLearnerSessionImpl(...args);
  }
  scope.invalidateSlangLearnerSession = invalidateSlangLearnerSession;
function waitLearnerTurn(...args) {
    if (!scope.waitLearnerTurnImpl) scope.waitLearnerTurnImpl = createWaitLearnerTurn({ learnerWaiters: scope.learnerWaiters });
    return scope.waitLearnerTurnImpl(...args);
  }
  scope.waitLearnerTurn = waitLearnerTurn;
async function runSlangExtraction(...args) {
    if (!scope.runSlangExtractionImpl) scope.runSlangExtractionImpl = createRunSlangExtraction({ modelFailureCooldown: modelFailureCooldown, logThrottled: logThrottled, log: log, buildExtractionPrompt: buildExtractionPrompt, parseExtractionJson: parseExtractionJson, upsertSlangEntry: upsertSlangEntry, fillSeedMeaning: fillSeedMeaning, SLANG_STATUS: SLANG_STATUS, ensureSlangLearnerSession: scope.ensureSlangLearnerSession, invalidateSlangLearnerSession: scope.invalidateSlangLearnerSession, waitLearnerTurn: scope.waitLearnerTurn, saveSlangStore: scope.saveSlangStore, sweepStaleSlangCandidates: scope.sweepStaleSlangCandidates, queueSlangTask: scope.queueSlangTask, runSlangResearch: scope.runSlangResearch, isTierQuotaExhausted: scope.isTierQuotaExhausted, isTierThrottled: scope.isTierThrottled, isTierHardFail: scope.isTierHardFail, isCapacityErrorMsg: scope.isCapacityErrorMsg, isAccountGatedTier: scope.isAccountGatedTier, handleModelFailure: scope.handleModelFailure, slangWindows: scope.slangWindows, slangPendingSeen: scope.slangPendingSeen , getCfg: () => scope.cfg, getDshReady: () => scope.dshReady, getModelPausedUntil: () => scope.modelPausedUntil, getModelPauseReason: () => scope.modelPauseReason, getApi: () => scope.api, getSlangEntries: () => scope.slangEntries, getSlangLearnerSessionId: () => scope.slangLearnerSessionId });
    return scope.runSlangExtractionImpl(...args);
  }
  scope.runSlangExtraction = runSlangExtraction;
function resolvePresetName(...args) {
    if (!scope.resolvePresetNameImpl) scope.resolvePresetNameImpl = createResolvePresetName({ logThrottled: logThrottled, log: log, dshDefaultPreset: scope.dshDefaultPreset, dshPresetIds: () => scope.dshPresetIds });
    return scope.resolvePresetNameImpl(...args);
  }
  scope.resolvePresetName = resolvePresetName;
function sessionRetentionCfg(...args) {
    if (!scope.sessionRetentionCfgImpl) scope.sessionRetentionCfgImpl = createSessionRetentionCfg({ cfg: scope.cfg, SESSION_RETENTION_DEFAULTS: scope.SESSION_RETENTION_DEFAULTS });
    return scope.sessionRetentionCfgImpl(...args);
  }
  scope.sessionRetentionCfg = sessionRetentionCfg;
function canArchiveSupersededPrivate(...args) {
    if (!scope.canArchiveSupersededPrivateImpl) scope.canArchiveSupersededPrivateImpl = createCanArchiveSupersededPrivate({ sessionFileMtime: sessionFileMtime, sessionRetentionCfg: scope.sessionRetentionCfg , state: scope.state});
    return scope.canArchiveSupersededPrivateImpl(...args);
  }
  scope.canArchiveSupersededPrivate = canArchiveSupersededPrivate;
async function fetchFaceMedia(...args) {
    if (!scope.fetchFaceMediaImpl) scope.fetchFaceMediaImpl = createFetchFaceMedia({ safeFetchBuffer: safeFetchBuffer, mimeFromUrl: mimeFromUrl, looksLikeImageBuffer: looksLikeImageBuffer, unzipFirstImageBuffer: unzipFirstImageBuffer, mimeFromBuffer: mimeFromBuffer, log: log, acceptImageBuffer: scope.acceptImageBuffer, MAX_MEDIA_BYTES: scope.MAX_MEDIA_BYTES, bot: scope.bot });
    return scope.fetchFaceMediaImpl(...args);
  }
  scope.fetchFaceMedia = fetchFaceMedia;
function chainPolicy(...args) {
    if (!scope.chainPolicyImpl) scope.chainPolicyImpl = createChainPolicy({ logThrottled: logThrottled, MODEL_CHAIN_CAP_FALLBACK_N: scope.MODEL_CHAIN_CAP_FALLBACK_N, MODEL_ALL_FAIL_COOLDOWN_MS: scope.MODEL_ALL_FAIL_COOLDOWN_MS , getCfg: () => scope.cfg, getChainPolicyCache: () => scope.chainPolicyCache, setChainPolicyCache: (v) => { scope.chainPolicyCache = v; } });
    return scope.chainPolicyImpl(...args);
  }
  scope.chainPolicy = chainPolicy;
function beforePaidChain(...args) {
    if (!scope.beforePaidChainImpl) scope.beforePaidChainImpl = createBeforePaidChain({ kindOfKey: kindOfKey, ceilingWarn: ceilingWarn, chainPolicy: scope.chainPolicy, rawChain: scope.rawChain, withPromotion: scope.withPromotion });
    return scope.beforePaidChainImpl(...args);
  }
  scope.beforePaidChain = beforePaidChain;
function isTierBlocked(tier) {
    return scope.isTierQuarantined(tier) || isTierCoolingDown(tier);
  }
  scope.isTierBlocked = isTierBlocked;
function tierProbe(tier) {
    const r = scope.quotaMonitorState.tiers?.[tier];
    if (!r) return null;
    if (Date.now() - Number(r.at || 0) > scope.chainPolicy().probeIntervalMs * 3) return null;
    return r;
  }
  scope.tierProbe = tierProbe;
function recentBadCount(...args) {
    if (!scope.recentBadCountImpl) scope.recentBadCountImpl = createRecentBadCount({ HEALTH_UPGRADE_BLOCK_MS: scope.HEALTH_UPGRADE_BLOCK_MS });
    return scope.recentBadCountImpl(...args);
  }
  scope.recentBadCount = recentBadCount;
function modelWindowOf(provider, model) {
    const tbl = scope.cfg.dsh?.modelWindows;
    if (!tbl || typeof tbl !== 'object') return 0;
    return Number(tbl[`${provider}/${model}`] ?? tbl[model] ?? 0) || 0;
  }
  scope.modelWindowOf = modelWindowOf;
function currentContextTokens(...args) {
    if (!scope.currentContextTokensImpl) scope.currentContextTokensImpl = createCurrentContextTokens({ keyContextCache: keyContextCache, tokenLedger: scope.tokenLedger, KEY_CONTEXT_CACHE_TTL_MS: scope.KEY_CONTEXT_CACHE_TTL_MS , state: scope.state, getState: () => scope.state });
    return scope.currentContextTokensImpl(...args);
  }
  scope.currentContextTokens = currentContextTokens;
async function ensureChatModel(...args) {
    if (!scope.ensureChatModelImpl) scope.ensureChatModelImpl = createEnsureChatModel({ logThrottled: logThrottled, sessionStickyVision: sessionStickyVision, tierHealth: tierHealth, log: log, modelAppliedSessions: modelAppliedSessions, STICKY_VISION_MAX_MS: scope.STICKY_VISION_MAX_MS, VISION_WRAPPER: scope.VISION_WRAPPER, VISION_PROVEN_TWINS: scope.VISION_PROVEN_TWINS, VISION_PREWARM_MAX_CTX: scope.VISION_PREWARM_MAX_CTX, detectManualModelChange: scope.detectManualModelChange, resolveSessionModel: scope.resolveSessionModel, manualPinOf: scope.manualPinOf, recentBadCount: scope.recentBadCount, visionWrapperFor: scope.visionWrapperFor, currentContextTokens: scope.currentContextTokens, reconcileDynamicTier: scope.reconcileDynamicTier, smartRegulate: scope.smartRegulate , getCfg: () => scope.cfg, getPickVisionForTurn: () => scope.pickVisionForTurn, getApplyVisionWrapper: () => scope.applyVisionWrapper, getApplyModel: () => scope.applyModel, getModelSelectionEpoch: () => scope.modelSelectionEpoch });
    return scope.ensureChatModelImpl(...args);
  }
  scope.ensureChatModel = ensureChatModel;
async function summarizeAndDeleteSlangSession(...args) {
    if (!scope.summarizeAndDeleteSlangSessionImpl) scope.summarizeAndDeleteSlangSessionImpl = createSummarizeAndDeleteSlangSession({ locateSlangSessionFile: locateSlangSessionFile, fs: scope.fs, summarizeSessionRecord: summarizeSessionRecord, appendJsonLine: appendJsonLine, lastJsonLineMatches: lastJsonLineMatches, log: log, deleteSlangSessionFiles: deleteSlangSessionFiles, archiveMachineSession: scope.archiveMachineSession, buildSlangMeaningMap: scope.buildSlangMeaningMap, SLANG_SUMMARY_FILE: scope.SLANG_SUMMARY_FILE, SLANG_PURGE_MANIFEST: scope.SLANG_PURGE_MANIFEST, api: scope.api , withTimeout: scope.withTimeout, DSH_CONTROL_TIMEOUT_MS: scope.DSH_CONTROL_TIMEOUT_MS});
    return scope.summarizeAndDeleteSlangSessionImpl(...args);
  }
  scope.summarizeAndDeleteSlangSession = summarizeAndDeleteSlangSession;
function buildSlangMeaningMap(...args) {
    if (!scope.buildSlangMeaningMapImpl) scope.buildSlangMeaningMapImpl = createBuildSlangMeaningMap({ slangEntries: scope.slangEntries });
    return scope.buildSlangMeaningMapImpl(...args);
  }
  scope.buildSlangMeaningMap = buildSlangMeaningMap;

  return false;
}
