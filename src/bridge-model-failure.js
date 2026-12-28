// 整函数搬出：handleModelFailure（337 行，原 src/bridge.js L16262~L16598）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHandleModelFailure(deps) {
  const isDailyQuotaError = deps.isDailyQuotaError;
  const sessionModelCache = deps.sessionModelCache;
  const logThrottled = deps.logThrottled;
  const noteTierFailure = deps.noteTierFailure;
  const modelChainCapFails = deps.modelChainCapFails;
  const modelChainCursor = deps.modelChainCursor;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const codeartsConcurrencyWaits = deps.codeartsConcurrencyWaits;
  const familyOfProvider = deps.familyOfProvider;
  const isUpstreamRateLimit = deps.isUpstreamRateLimit;
  const cooldownFamilyTargets = deps.cooldownFamilyTargets;
  const nextTierOutsideFamily = deps.nextTierOutsideFamily;
  const log = deps.log;
  const modelTierQuarantine = deps.modelTierQuarantine;
  const nextMidnightTs = deps.nextMidnightTs;
  const quarantineProvider = deps.quarantineProvider;
  const tierHealth = deps.tierHealth;
  const shouldReactToTierFailure = deps.shouldReactToTierFailure;
  const pauseModelUntilTomorrow = deps.pauseModelUntilTomorrow;
  const resolveModelChain = deps.resolveModelChain;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const attributeFailureTier = deps.attributeFailureTier;
  const isTierQuotaExhausted = deps.isTierQuotaExhausted;
  const isContentRefusal = deps.isContentRefusal;
  const isImageModalityReject = deps.isImageModalityReject;
  const isTransportFailure = deps.isTransportFailure;
  const isAccountGatedTier = deps.isAccountGatedTier;
  const isUpstreamConnFailure = deps.isUpstreamConnFailure;
  const recordTierOutcome = deps.recordTierOutcome;
  const isTierThrottled = deps.isTierThrottled;
  const isTierHardFail = deps.isTierHardFail;
  const isModelRouteErrorMsg = deps.isModelRouteErrorMsg;
  const parkOnAllFailed = deps.parkOnAllFailed;
  const ensureChatModel = deps.ensureChatModel;
  const coolDownTier = deps.coolDownTier;
  const isCapacityErrorMsg = deps.isCapacityErrorMsg;
  const isCodeArtsConcurrency = deps.isCodeArtsConcurrency;
  const isUpstreamSoftFailMsg = deps.isUpstreamSoftFailMsg;
  const modelSeesImages = deps.modelSeesImages;
  const resolveQuarantineScope = deps.resolveQuarantineScope;
  const chainPolicy = deps.chainPolicy;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;
  const recentBadCount = deps.recentBadCount;
  const noteReactiveFailure = deps.noteReactiveFailure;
  const otherFailureKeysOf = deps.otherFailureKeysOf;
  const resolveSessionModel = deps.resolveSessionModel;
  const SESSION_MODEL_CACHE_TTL_MS = deps.SESSION_MODEL_CACHE_TTL_MS;
  const handleQuotaExhausted = deps.handleQuotaExhausted;
  const softFailStreak = deps.softFailStreak;
  const VISION_BLIND_TIERS = deps.VISION_BLIND_TIERS;
  const advanceModelChain = deps.advanceModelChain;
  const saveModelChainState = deps.saveModelChainState;
  const quarantineTier = deps.quarantineTier;
  const smartRegulate = deps.smartRegulate;
  const noteRaccoonRisk = deps.noteRaccoonRisk;

  function handleModelFailure(key, msg, sessionId = null) {
    // 日配额耗尽：换哪一档都是同一个账号池，直接熔断到次日零点，别在链上空转（2026-11-02）。
    if (isDailyQuotaError(msg)) {
      pauseModelUntilTomorrow(String(msg || '').slice(0, 120));
      return { switched: null, reason: '日配额耗尽' };
    }
    const chainAtFail = resolveModelChain(key);
    const cursorTier = chainAtFail[modelChainIndexOf(key)];
    // 失败归因（2026-11-04 修正）：必须用「会话实际生效的模型」，不能用心跳光标。
    // 光标在失败这一瞬间已经指向下一档了，拿它当失败档会把无辜的下一档也判成额度耗尽，
    // 一次故障就能把整条链上好几个好 provider 全部隔离一整天（实测 00:08 就这么干的）。
    // 2026-11-04 二次修正：还必须是「新鲜的 + 仍在链上的」。
    // 会话上次应用模型的记录可能已经隔了几十分钟，那时用的档早被换掉了；
    // 链被改过之后，旧档甚至不在链上，拿它归因会去隔离一个已经不存在的档。
    const knownRaw = sessionId ? sessionModelCache.get(sessionId) : null;
    const knownFresh = knownRaw && Date.now() - Number(knownRaw.at || 0) < SESSION_MODEL_CACHE_TTL_MS;
    const knownOnChain = knownFresh && chainAtFail.some((e) => e.provider === knownRaw.provider && e.model === knownRaw.model);
    const known = knownOnChain ? knownRaw : null;
    const failedTier = known ? { provider: known.provider, model: known.model } : cursorTier;
    const failedName = failedTier ? `${failedTier.provider}/${failedTier.model}` : '';
    // 2026-11-07：再校一次归因 —— 错误码自带厂商标签时以标签为准。
    // 会话缓存里的「当前模型」可能比真实出错的那一轮滞后一步，把智谱的 1302
    // 记到 modelscope 头上，就会冷却一份还有额度的免费档（实测 01:18:03）。
    // penaltyName 才是「该罚的那一档」；为空表示「认得出厂商但链上没有它 → 谁都不罚」。
    const attr = failedName
      ? attributeFailureTier({ msg, candidateTier: failedName, chain: chainAtFail })
      : { tier: failedName, corrected: false, provider: '' };
    // ── COMPACTION_ATTR_FIX（2026-11-10 23:45）────────────────────────────────────────
    // DSH 在切模型之前会先用摘要模型压一次上下文，失败时报的是
    //   Cannot switch to X: context compaction failed: 401: api key ... is disabled
    // 句中 X 是**目标档**，401 却来自**摘要模型**（当时摘要还挂在 hfapi 上，hf 停站）。
    // 旧路径按硬故障处理：先按文本里的厂商标签纠偏，再 quarantineProvider(penaltyTier.provider)
    // ——实测把 zhipu 整家关了一天（它其实好好的），本会话跟着连降两档。
    // 摘要用的是 cordis.patch.yml 的 summarizationProvider/Model，与链上选档无因果，
    // 所以压缩失败一律不记罚：不 noteTierFailure、不入 tierHealth、不隔离任何档。
    const compactionFailed = /context\s+compaction\s+failed|上下文压缩失败/i.test(String(msg ?? ''));
    // 2026-12-28 #208：内部会话链（黑话学习者等）撞上 raccoon 整号风控码时，同步回喂
    // risk-guard 的独立整号冷却(restrictedUntil)+慢启动(slowUntil)。此前回喂只挂在插件会话/
    // 直连两路，内部链失败后另一路请求前 check 看不到这次封禁，仍会选中 raccoon 再撞一次。
    // accountKey 缺省由 guard 自己解析当前号；正则过滤在 guard NoteFailure 内部兜底。
    // 压缩失败摘要档问题不记罚，与上面既有豁免语义对齐。
    if (!compactionFailed && attr.provider === 'raccoon' && typeof noteRaccoonRisk === 'function') {
      try { noteRaccoonRisk(msg); }
      catch (e) { logThrottled(`raccoon-risk-note:${key}`, 5 * 60_000, `[modelChain] 回喂 raccoon risk-guard 失败（不影响主链）：${String(e?.message ?? e).slice(0, 80)}`); }
    }
    if (compactionFailed) {
      logThrottled(`compact-fail:${key}`, 5 * 60_000,
        `[modelChain] 上下文压缩失败——摘要模型侧问题，与链上会话档无关${isTierQuotaExhausted(msg) ? '；但内层是额度耗尽，摘要档要隔离' : '，本次不隔离任何档'}（${String(msg ?? '').slice(0, 140)}）`);
    }
    // 2026-11-20 修正（群聊连续「本轮运行失败」根修）：
    // 压缩失败绝大多数是摘要侧问题，不罚会话档——这条没错。但**额度类**例外：
    // 内层错误是 "qoder upstream quota-exhausted"，说明摘要档自己当天额度打满；
    // attr.tier 已按错误文本里的厂商标签纠偏到真正回错误的那一档。
    // 旧版一律不罚 → 真凶 qoder 永远不进隔离 → 每分钟重试、每试必败（18:09~18:16 连撞 8 次）。
    // 注意：只罚「摘要档」，会话档照旧不动（下面额度分支里单独处理，不 demote）。
    const compactionQuota = compactionFailed && isTierQuotaExhausted(msg);
    const penaltyName = compactionFailed && !compactionQuota ? '' : String(attr.tier || '');
    // 内容拒答：真正的失败档要在场（用于本回合降档 + 日志点名），但**不许罚它**。
    // 见 TIER_CONTENT_REFUSAL_RE 处注释（2026-11-15 01:13 华为云 403 拒答把 codearts 封了一天）。
    const contentRefused = !compactionFailed && isContentRefusal(msg);
    // 模态拒收：这一档物理上不收图片（见 IMAGE_MODALITY_RE 处注释）。
    // 与内容拒答同性质 —— 「不是这一档坏了」，所以必须一起豁免打点，
    // 否则一张图就能把健康分打下来、触发实时调控把好档换掉。
    const modalityRefused = !compactionFailed && !contentRefused && isImageModalityReject(msg);
    // 通道类失败：本机依赖（Loomy 客户端登录态）没就位。这一档本身没坏。
    const transportFailed = !compactionFailed && isTransportFailure(msg);
    // 账号未开通（EAC 类模型要 GitHub 授权）：只罚这一档，不连坐 provider（见 TIER_ACCOUNT_GATE_RE）。
    const accountGated = !compactionFailed && isAccountGatedTier(msg);
    // 上游连通性失败（2026-11-22）：网关/连接层连不上，不是本端网络抖动、也不是额度或限流。
    // 典型：`502: {"message":"无法连接 WPS 灵犀：fetch failed","type":"upstream_error"}`。
    // 与「网络抖动」必须分开：抖动原地重试有意义，网关不通只能换上游。
    // 与 transportFailed 也不合并：那条讲的是「本机客户端登录态没就位」，处置完全不同。
    const upstreamConnFailed = !compactionFailed && isUpstreamConnFailure(msg);

    const penaltyTier = penaltyName
      ? { provider: penaltyName.split('/')[0], model: penaltyName.slice(penaltyName.indexOf('/') + 1) }
      : null;
    if (attr.corrected && penaltyName !== failedName) {
      logThrottled(`attr:${key}`, 10 * 60_000,
        `[modelChain] 失败归因纠偏：候选 ${failedName || '(未知)'} → 实罚 ${penaltyName || '(链上无此厂商，本次不罚任何档)'}（${String(msg ?? '').slice(0, 60)}）`);
    }
    // 唯二失败打点：之后所有「这档最近挂过 / 挂过几次」的判断都读这里。
    // 内容拒答不入账：它不是这一档坏了，记进去会让健康分掉下来、触发实时调控换档，
    // 等于用「某个提问被拒」惩罚一个完好的 provider（01:13 那次就是这么连锁的）。
    // 模态拒收同理：它只是不收图，纯文本好好的，记进去等于「发了一张图就降它一档」。
    if (penaltyName && !contentRefused && !modalityRefused && !transportFailed) noteTierFailure(penaltyName);
    // 实时健康层：同一次失败按已判定的类别立刻入账（不额外发探针、不占额度）。
    if (penaltyName && !contentRefused && !modalityRefused && !transportFailed) recordTierOutcome(penaltyName,
      isTierQuotaExhausted(msg) ? 'quota'
        : isTierThrottled(msg) ? 'throttle'
          : (isTierHardFail(msg) || isModelRouteErrorMsg(msg)) ? 'hard' : 'other');
    const switchAway = (why, opts = {}) => {
      modelChainCapFails.delete(key);
      // 归因档和光标不一致时，先把光标对齐到「真正失败的那一档」再前进。
      // 否则会连跳两档：实测 4.7 撞 1305 时，光标已经停在 4.5 上，
      // 一 advance 就直接跳到 bailian，白白把同厂的 4.5 备胎跳过去。
      // skipAlign：整族限流已把光标预置到族外档前一格，不能再对齐回失败档
      // （否则 advance 又跳回同上游马甲，白跳一家）。
      if (!opts.skipAlign && known?.provider && known?.model) {
        const idx = chainAtFail.findIndex((e) => e.provider === failedTier.provider && e.model === failedTier.model);
        if (idx >= 0 && Number(modelChainCursor.get(key) ?? 0) !== idx) modelChainCursor.set(key, idx);
      }
      const switched = advanceModelChain(key, why);
      if (!switched) parkOnAllFailed(key);
      // 关键补丁：立刻把会话模型切到新档。只 +1 epoch 要等下一次唤醒才生效，
      // 而 DSH 会在同一个 turn 上继续重试——那几秒正好就是「库库报错」的来源。
      if (sessionId) {
        modelAppliedSessions.delete(sessionId);
        void ensureChatModel(sessionId, key).catch(() => {});
      }
      return { switched, reason: why };
    };

    // ⓪ 通道未就绪（本机客户端类，2026-11-15）：
    //    见 TIER_TRANSPORT_RE 处注释。这一档没坏、额度也没少，断的是「本机依赖」。
    //    处置：短冷却 60s 起退避（和限流同一量级），立刻换档，**绝不连坐 provider**。
    //    必须排在 ① 额度之前：客户端没登录时上游话术常常写成「余额/额度不足」，
    //    晚一步判就又是一天隔离，而这一档明明还有积分。
    if (transportFailed) {
      if (penaltyName) coolDownTier(penaltyName, msg);
      logThrottled(`transport:${key}`, 2 * 60_000,
        `[modelChain] ${penaltyName || failedName || '当前档'} 通道未就绪（本机客户端/登录态）→ 短冷却换档，不隔离、不连坐（${String(msg ?? '').slice(0, 110)}）`);
      return switchAway('通道未就绪');
    }

    // ① 账号级额度耗尽（LongCat 402 Usage limit reached / 智谱 1113 / 余额不足）：
    //    隔离整个 provider 到次日，立刻换档。这类错误今天再怎么试都不会好。
    if (isTierQuotaExhausted(msg)) {
      return handleQuotaExhausted({ penaltyName, penaltyTier, failedTier, compactionFailed, key, msg, switchAway });
    }

    // ①.5 压缩失败 + 摘要档**不可用**（503 / 容量类）：摘要器就是会话当前档时，
    //     原地重试等于拿同一面墙撞自己（11-20 19:39 私聊实测：router/loomy-glm
    //     报 combo all models unavailable，压缩每轮必败、同模型重投）。
    //     不等 capN 次，直接短冷却 + 换档，让下一次压缩换一个活着的摘要器。
    if (compactionFailed && isCapacityErrorMsg(msg)) {
      if (penaltyName) coolDownTier(penaltyName, msg);
      logThrottled(`compact-cap:${key}`, 60_000,
        `[modelChain] ${key} 压缩摘要档 ${penaltyName || failedName || '(未知)'} 不可用（${String(msg ?? '').slice(0, 90)}）→ 短冷却并换档，不原地撞`);
      return switchAway('压缩摘要档不可用');
    }

    // ①.5 码道并发会话槽占满（TM.00001041，2026-11-15）：
    //      不是额度、也不是限流——账号只开 3 个并发会话，停止生成也不减免，约 60 秒自己释放。
    //      所以第一次「不罚档、不换档」，让调用方等够 65 秒重试同一档（waitMs 会传给
    //      scheduleCapacityRetry 抬高退避下限）；同一个 key 5 分钟内已经等过一次仍撞墙，
    //      说明桌面端/其它会话正在长期占用，才按限流处理：短冷却 + 换档，别让整条链原地耗着。
    if (isCodeArtsConcurrency(msg)) {
      const lastWait = Number(codeartsConcurrencyWaits.get(key) || 0);
      if (Date.now() - lastWait > 5 * 60_000) {
        codeartsConcurrencyWaits.set(key, Date.now());
        logThrottled(`ca-slot:${key}`, 30_000,
          `[modelChain] ${penaltyName || failedName || '码道档'} 并发会话槽占满（TM.00001041）→ 不换档，65s 后重试同一档`);
        return { switched: null, reason: '并发槽位占满', waitMs: 65_000 };
      }
      codeartsConcurrencyWaits.delete(key);
      if (penaltyName) coolDownTier(penaltyName, msg);
      return switchAway('并发槽位占满（连续两次）');
    }

    // ②' 上游软失败（2026-12-14 社区口径）：灵犀回 200 但正文空、只带「AI服务异常」。
    // 旧版当网络层失败同档重试，实测一晚连撞 3 次、每次白等 15s；改成第 1 次 3s 快确认、第 2 次冷却换档。
    if (isUpstreamSoftFailMsg(msg)) {
      const prev = softFailStreak.get(key);
      const fresh = !prev || Date.now() - Number(prev.at || 0) > 3 * 60_000;
      const n = fresh ? 1 : Number(prev.n || 0) + 1;
      softFailStreak.set(key, { n, at: Date.now() });
      if (n < 2) {
        logThrottled(`soft-fail-once:${key}`, 60_000,
          `[modelChain] ${key} 上游软失败（${String(msg ?? '').slice(0, 60)}）→ 第 1 次同档快重试 3s 确认，不再等 15s`);
        return { switched: null, reason: '上游软失败（第 1 次，同档快确认）', waitMs: 3000 };
      }
      softFailStreak.delete(key);
      if (penaltyName) coolDownTier(penaltyName, msg);
      logThrottled(`soft-fail-sw:${key}`, 60_000,
        `[modelChain] ${key} 上游软失败连续 ${n} 次（${String(msg ?? '').slice(0, 60)}）→ 冷却该档并换档，不在坏档上反复撞`);
      return switchAway('上游软失败（连续两次）');
    }

    // ② 限流/过载（智谱 1305 访问量过大 / hfapi 8 次每分钟 / 502-504）：
    //    旧版这里会掉进 else 分支被静默丢弃（既不重试也不降级），表现为「卡死不动」。
    //    现在给这一档短冷却（指数退避，封顶 10 分钟）并立刻换档——免费档的并发限制
    //    是硬的，原地等只是把同样的 429 再撞一遍。
    if (isTierThrottled(msg)) {
      if (penaltyName) coolDownTier(penaltyName, msg);
      // ── 上游 family 限流（2026-12-05）────────────────────────────────────
      // 搭子网关 user_rate_limit_exceeded 是**账号级**：officeace / wps-lingxi /
      // dumate 三个马甲共享同一份额度，逐个试只是把光标推到链尾（12-05 现场：
      // 三次 429 后 modelscope/router 这些不同上游的档反而永远轮不到）。
      // 处置：整族一起冷却，光标预置到族外档前一格，switchAway 不再对齐回失败档。
      const fam = familyOfProvider(failedTier?.provider);
      if (fam && isUpstreamRateLimit(msg)) {
        const targets = cooldownFamilyTargets(chainAtFail, fam);
        for (const t of targets) coolDownTier(t, msg);
        const next = nextTierOutsideFamily(chainAtFail, Number(modelChainCursor.get(key) ?? 0), fam);
        if (next > 0) modelChainCursor.set(key, next - 1);
        logThrottled(`family-throttle:${key}`, 5 * 60_000,
          `[modelChain] ${key} ${fam} 上游账号级限流 → 整族 ${targets.length} 档一起冷却，直接跳族外 ${next >= 0 ? (chainAtFail[next]?.provider || '?') : '无'}`);
        return switchAway('限流（整族跳过）', { skipAlign: true });
      }
      return switchAway('限流');
    }

    // ③' 内容拒答（上游审核拒绝，典型是 403 + 拒答文案）：
    //     这一档没坏、额度也没耗尽，只是这一条提问被它拒了。重试同一档不会变好，
    //     换一档大概率能答 —— 所以本回合降档，但不隔离、不冷却、不记健康分。
    //     必须排在 ③ 硬故障之前，且 isTierHardFail 也已对它返回 false（双保险：
    //     别处单独调用硬故障判据时也不会把这家封掉）。
    if (contentRefused) {
      logThrottled(`refusal:${key}`, 2 * 60_000,
        `[modelChain] ${penaltyName || failedName || '当前档'} 拒答（上游内容审核，非故障）→ 本回合降档，不隔离不冷却（${String(msg ?? '').slice(0, 90)}）`);
      return switchAway('内容拒答');
    }

    // ③'' 模态拒收（这一档物理上不收图片，2026-11-17）：
    //     必须排在 ③ 硬故障**之前** —— 否则 `does not support image input` 同时命中
    //     MODEL_ROUTE_ERROR_RE，会走 quarantineTier 把这一档封到次日零点。
    //     现场后果比「看不见图」重得多：链上但凡声明了孪生的档（zhipu 三档 /
    //     officeace / codearts），发一张图就被逐个打死一天，之后整条链空转 parkOnAllFailed。
    //     处置三件事：
    //       ① 把这一档记进 VISION_BLIND_TIERS（运行时实证 + 落盘），
    //          下一轮它遇图就走像素网格 —— 这就是老大要的「看不到就想办法真看到」；
    //       ② 不隔离、不冷却、不记健康分（它只是不收图，文字场景完全健康）；
    //       ③ 本回合沿链换一档继续，换到真能看图的档就有机会真看到。
    //     白名单档（modelSeesImages=true）不写盲名单：它实测能读图，这次失败另有原因，
    //     记进去会把它永久降级成网格，那才是真的把它看瞎了。
    if (modalityRefused) {
      const target = penaltyName || failedName || '';
      const [mp, ...mr] = target.split('/');
      const mm = mr.join('/');
      if (mp && mm && !modelSeesImages(mp, mm) && !VISION_BLIND_TIERS.has(target)) {
        VISION_BLIND_TIERS.add(target);
        try { saveModelChainState(); } catch { /* 落盘失败不影响运行 */ }
        log(`[vision] ${target} 实测不收图片（${String(msg ?? '').slice(0, 80)}）→ 记入喂图必挂名单，之后遇图改走像素网格`);
      }
      logThrottled(`modality:${key}`, 2 * 60_000,
        `[modelChain] ${target || '当前档'} 模态拒收（不收图，非故障）→ 本回合换档，不隔离不冷却；该档此后遇图走像素网格`);
      // 换档由 switchAway 负责（链上无备胎时它会 park，那是它的既有语义，不改）。
      // 这里只把「换不了档」如实报成 reason，让调用方那行日志说人话，
      // 而不是显示成「已换 xxx」其实什么都没换。
      const res = switchAway('模态拒收');
      return res.switched ? res : { switched: null, reason: '模态拒收（链上无备胎，改走文字）' };
    }

    // ②'' 账号未开通（2026-11-20）：这一档要求 GitHub 授权（EAC 模型），没开就是没有。
    //      重试无意义，但只隔离该档 6 小时（同 provider 其它模型未必需要授权），立刻换档。
    if (accountGated) {
      if (penaltyName) {
        const until = Date.now() + 6 * 3600_000;
        modelTierQuarantine.set(penaltyName, Math.max(Number(modelTierQuarantine.get(penaltyName) || 0), until));
        try { saveModelChainState(); } catch { /* 落盘失败不影响换档 */ }
      }
      logThrottled(`acct-gate:${key}`, 10 * 60_000,
        `[modelChain] ${penaltyName || failedName || '当前档'} 未开通（需 GitHub 授权，EAC 模型）→ 隔离该档 6 小时并换档，不连坐 provider`);
      return switchAway('账号未开通');
    }

    // ③ 硬故障：键失效 / 模型下线，重试一百次也不会好。
    //    鉴权类（401/403）隔离整个 provider（同 key 全废）；模型下线只隔离该档。
    if (isTierHardFail(msg) || isModelRouteErrorMsg(msg)) {
      if (penaltyName && penaltyTier) {
        const until = nextMidnightTs();
        if (/invalid.?api.?key|incorrect api key|unauthorized|authentication|\b401\b|\b403\b/i.test(String(msg ?? ''))) {
          // PROBE_GATE（2026-11-11）：受保护 provider（hfapi）**绝不写 provider 级隔离**。
          // 11-05 硬约束：hf 侧永不隔离，只给「短冷却 + 探针恢复即放行」。
          // 旧版这里哪怕在保护名单里也给 30 分钟「整体隔离」，实测 11-10 23:39:58
          // 把 hfapi 整家关到 00:09:58 → 群聊免费段瞬间只剩智谱两档（还撞 1305）
          // → 被逼到链尾 modelscope（额度耗尽）连撞 429，正是「群聊一直运行失败」的起点。
          // 现在完全跳过，交给下面的 quarantineTier（它开头就对保护名单只冷却不隔离）。
          // 2026-12-01：连坐与否交给统一策略表（保护名单 / model / hybrid / account 各自声明），
          // 不在这里再拼一份条件——11-30 魔塔误封就是三处条件漂移的结果。
          if (resolveQuarantineScope(penaltyName, msg).promote) {
            quarantineProvider(penaltyTier.provider, until, msg);
          }
        }
        // 档位隔离统一走 quarantineTier：它会照顾「受保护 provider 只冷却不隔离」这条规则。
        // 旧版这里直接 modelTierQuarantine.set(...)，等于把 hfapi 也按天封了。
        if (Number(modelTierQuarantine.get(penaltyName) || 0) <= Date.now()) {
          quarantineTier(penaltyName, msg);
        }
      }
      return switchAway('模型不可用');
    }

    // ③.5 上游连通性失败（2026-11-22，老大报「灵犀经常报错，智能跳档要减少模型报错」）：
    //     现场：502: {"message":"无法连接 WPS 灵犀：fetch failed","type":"upstream_error"}，
    //     DSH 桌面「已重试模型请求 (5/5)」仍全是同一档，这一轮直接失败。
    //     根因：这类错误命中 NETWORK_ERROR_RE（里面有 \b502\b 和 fetch failed），被判成
    //     「纯网络抖动、换档也白搭」，于是走 ④ 原地重试 15s→30s→60s、capN 次才换档；
    //     可「这个网关连不上」和「我家网抖了一下」是两件事 —— 前者换个上游立刻就好。
    //     社区口径一致（LLM fallback 生产实践）：无熔断时每个请求都要先付一次超时代价；
    //     已知失败的端点应当 skip 而不是 retry。故这里把「能归因到具体档的上游连通性失败」
    //     从 ④ 的原地重试里摘出来：短冷却该档 + 立刻换档，只保留一次退避给下一档。
    //     仍然不进 ④ 的计数重试，是因为 502 往往带 15~60s 的固定超时，重试 3 次等于白烧
    //     一两分钟真实回合，而链上有健康档可用。
    if (upstreamConnFailed && penaltyName && !compactionFailed && !contentRefused && !modalityRefused) {
      coolDownTier(penaltyName, msg);
      logThrottled(`upstream-conn:${key}`, 60_000,
        `[modelChain] ${penaltyName} 上游不可用（网关/连接层，或组合内已无健康供应商）→ 短冷却该档并立刻换档，不在同一档原地重试（${String(msg ?? '').slice(0, 100)}）`);
      return switchAway('上游连通失败');
    }

    // ④ 其余（连接中断、超时、未知 503 capacity_full）：按容量类计数，达阈值才降级，
    //    避免一次网络抖动就把链推到付费档。
    //    2026-11-08 补「失败即时复评」：capN=3 的前提是「只有这一次是意外」。
    //    若同一档 5 分钟内已被别的会话撞过（tierHealth 是全局事件账本），或本会话
    //    连续失败且该档已有失败记录，说明是这一档在坏 —— 再忍两次只是白烧真实回合
    //    + 15/30/60s 退避。这时候当场评估智能调控，能换就换，不能换立刻降级。
    const fails = (modelChainCapFails.get(key) || 0) + 1;
    modelChainCapFails.set(key, fails);
    const reason = '容量不足';
    const capN = chainPolicy().capFallbackN;
    const ad = adaptiveRegulateCfg();
    const badRecent = penaltyName
      ? recentBadCount(tierHealth.get(penaltyName), Date.now(), ad.badWindowMs)
      : 0;
    if (penaltyName) noteReactiveFailure(penaltyName, key);
    const otherKeys = penaltyName ? otherFailureKeysOf(penaltyName, key) : 0;
    const react = shouldReactToTierFailure({
      enabled: ad.enabled, badRecent, ownFails: fails, otherKeys,
      badThreshold: ad.badThreshold, ownFailThreshold: ad.ownFailThreshold, capN,
    });
    if (react.react) {
      const moved = smartRegulate(key, { reactive: true });
      if (moved) {
        // smartRegulate 只改光标 + epoch；这里补「立刻把当前会话切到新档」，
        // 与 switchAway 的补丁同口径 —— 否则这轮仍会在旧档上把 503 再撞一遍。
        if (sessionId) {
          modelAppliedSessions.delete(sessionId);
          void ensureChatModel(sessionId, key).catch(() => {});
        }
        const parts = String(moved.tier || '').split('/');
        const switched = { provider: parts[0] || '', model: parts.slice(1).join('/') };
        log(`[adaptive] ${key} 失败即时复评：${penaltyName || '未知档'} → ${moved.tier}（${react.why}；${moved.reason}）`);
        return { switched, reason: '即时复评换档' };
      }
      // 链上没有更健康的档可去：别再数够 3 次了，直接走原有的降级/回绕路径。
      return switchAway(`${reason}（${react.why}）`);
    }
    if (fails >= react.effectiveCapN) {
      return switchAway(reason);
    }
    const cur = resolveSessionModel(key);
    logThrottled(`cap:${key}`, 30_000, `[modelChain] ${key} ${reason}（第 ${fails} 次），仍在 ${cur.provider}/${cur.model} 退避重试（未降级）`);
    return { switched: null, reason };
  }

  return handleModelFailure;
}
