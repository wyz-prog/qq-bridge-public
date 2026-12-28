// 整函数搬出：runSlangExtraction（121 行，原 src/bridge.js L7593~L7713）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRunSlangExtraction(deps) {
  const modelFailureCooldown = deps.modelFailureCooldown;
  const logThrottled = deps.logThrottled;
  const log = deps.log;
  const buildExtractionPrompt = deps.buildExtractionPrompt;
  const parseExtractionJson = deps.parseExtractionJson;
  const upsertSlangEntry = deps.upsertSlangEntry;
  const fillSeedMeaning = deps.fillSeedMeaning;
  const SLANG_STATUS = deps.SLANG_STATUS;
  const ensureSlangLearnerSession = deps.ensureSlangLearnerSession;
  const invalidateSlangLearnerSession = deps.invalidateSlangLearnerSession;
  const waitLearnerTurn = deps.waitLearnerTurn;
  const saveSlangStore = deps.saveSlangStore;
  const sweepStaleSlangCandidates = deps.sweepStaleSlangCandidates;
  const queueSlangTask = deps.queueSlangTask;
  const runSlangResearch = deps.runSlangResearch;
  const isTierQuotaExhausted = deps.isTierQuotaExhausted;
  const isTierThrottled = deps.isTierThrottled;
  const isTierHardFail = deps.isTierHardFail;
  const isCapacityErrorMsg = deps.isCapacityErrorMsg;
  const isAccountGatedTier = deps.isAccountGatedTier;
  const handleModelFailure = deps.handleModelFailure;
  const slangWindows = deps.slangWindows;
  const slangPendingSeen = deps.slangPendingSeen;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getCfg = deps.getCfg;
  const getDshReady = deps.getDshReady;
  const getModelPausedUntil = deps.getModelPausedUntil;
  const getModelPauseReason = deps.getModelPauseReason;
  const getApi = deps.getApi;
  const getSlangEntries = deps.getSlangEntries;
  const getSlangLearnerSessionId = deps.getSlangLearnerSessionId;

  async function runSlangExtraction(key) {
    if (getCfg().slang?.enabled === false) return;
    if (!getDshReady()) return;
    // 2026-11-04：后台定时任务必须和前台共用同一套熔断/冷却闸门。
    // 旧版这里完全绕过：全链坏死时它照样每 5 分钟撞一次链头模型，
    // 实测一个 LongCat 402 就刷出 39 条「黑话提取失败」，是「一直报错」的主力来源。
    if (Number(getModelPausedUntil()) > Date.now() || Number(modelFailureCooldown.get(key) || 0) > Date.now()) {
      logThrottled(`slang-hold:${key}`, 10 * 60_000, `黑话提取跳过 (${key})：模型侧正在熔断/冷却（${getModelPauseReason() || '全链失败'}）`);
      return;
    }
    const messages = slangWindows.get(key) ?? [];
    const min = Math.max(1, Number(getCfg().slang?.extractMinMessages ?? 10));
    if (messages.length < min) return;

    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession();
    } catch (error) {
      log(`黑话学习会话创建失败 (${key}):`, error?.message ?? error);
      return;
    }

    const promptText = buildExtractionPrompt(messages);
    try {
      const accepted = await getApi().sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      if (!accepted.result.ok) {
        const rejErr = accepted.result.error || {};
        const rejCode = String(rejErr.code || rejErr.message || 0);
        // 2026-11-29 根修：被拒分支以前只打一行日志就 return，不失效会话。会话在 DSH 侧消失后，
        // 这里每 5 分钟拿同一个死 sessionId 撞一次（实测空转五天、171 条 session/not-found、
        // slang.json 期间零新增）。会话类错误必须和 catch 分支一样走失效，下一轮才会重建。
        if (/session/i.test(rejCode) || /会话|not found|404/i.test(rejCode)) {
          log('黑话学习会话已失效（' + rejCode + '），下一轮重建：…' + String(sessionId).slice(-8));
          invalidateSlangLearnerSession();
          return;
        }
        log('黑话提取被拒 (' + key + '): ' + rejCode + ' ' + String(rejErr.message || null));
        return;
      }
      const output = await waitLearnerTurn(sessionId);
      const items = parseExtractionJson(output);
      if (!items.length) {
        log(`黑话提取：${key} 未发现候选`);
        const win = slangWindows.get(key) ?? [];
        slangWindows.set(key, win.slice(messages.length));
        return;
      }
      let added = 0;
      let updated = 0;
      let seeded = 0;
      const researchCandidates = [];
      // 2026-11-20：研究门槛从「命中若干档位」改成「出现次数 ≥ researchMinCount」。
      // 原来的 [2,4,8] 只管触发、不管质量和频率，结果是 2000 条里 1700+ 条永远待研究；
      // 现在低频词根本不发研究请求（省钱），且种子字典已补释义的词也不再重复联网。
      const admitMin = Math.max(1, Number(getCfg().slang?.admitMinCount ?? 3));
      const researchMin = Math.max(1, Number(getCfg().slang?.researchMinCount ?? 10));
      const seenContents = new Set();
      let gated = 0;
      for (const item of items) {
        if (seenContents.has(item.content)) continue;
        seenContents.add(item.content);
        const idx = Number(item.source_id) - 1;
        const src = Number.isInteger(idx) && idx >= 0 && idx < messages.length ? messages[idx] : null;
        const evidence = src ? [{ key, sender: src.sender, text: src.text, time: src.time }] : [];
        const existing = getSlangEntries().find((x) => x.content === item.content);
        let result;
        if (existing) {
          result = upsertSlangEntry(getSlangEntries(), item.content, { evidence, countIncrement: 1 });
        } else {
          // 准入闸：同一个词要在多轮提取里反复出现，才算「群里的黑话」。
          // 只出现一次的噪声词只在这里计数，不占库容量（重启即清零，可接受）。
          const seen = (slangPendingSeen.get(item.content) || 0) + 1;
          if (seen < admitMin) {
            slangPendingSeen.set(item.content, seen);
            if (slangPendingSeen.size > 4000) slangPendingSeen.delete(slangPendingSeen.keys().next().value);
            gated += 1;
            continue;
          }
          slangPendingSeen.delete(item.content);
          // 首次入库直接把累计次数记上，面板上的「次数」才是真实的出现次数。
          result = upsertSlangEntry(getSlangEntries(), item.content, { evidence, count: seen });
        }
        if (fillSeedMeaning(result.entry)) seeded += 1;
        if (result.created) added += 1; else updated += 1;
        if (result.entry && result.entry.status === SLANG_STATUS.CANDIDATE
          && !result.entry.meaning
          && result.entry.count >= researchMin
          && result.entry.count > result.entry.lastInferenceCount) {
          researchCandidates.push(result.entry);
        }
      }
      const win = slangWindows.get(key) ?? [];
      slangWindows.set(key, win.slice(messages.length));
      saveSlangStore();
      log(`黑话提取：${key} 新增 ${added} 条，更新 ${updated} 条${gated ? `，${gated} 条未达入库阈值（≥${admitMin} 次才收）` : ''}${seeded ? `，种子补释义 ${seeded} 条` : ''}`);
      sweepStaleSlangCandidates();
      if (researchCandidates.length && getCfg().slang?.autoResearch !== false) {
        // 单轮最多送 6 条去研究（按出现次数取高的）：研究是串行批处理、单批还有 120 秒超时，
        // 一次把 20 条全排进去只会让队列堆到几小时后，看起来像「一直在研究、一直没有结果」。
        const queue = researchCandidates
          .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
          .slice(0, 6);
        queueSlangTask(() => runSlangResearch(queue));
      }
    } catch (error) {
      const msgText = String(error?.message ?? error ?? '');
      if (/会话|session|not found|404/i.test(msgText)) {
        invalidateSlangLearnerSession();
      }
      // 2026-11-04：黑话会话是独立 session，以前失败了只记一行日志就完事，
      // 于是它永远钉在链头那个死档上，每 5 分钟再撞一次（实测刷了 39 条 402）。
      // 现在把模型侧失败接进同一条降级链：推进全局光标并立刻重设该会话的模型。
      if (isTierQuotaExhausted(msgText) || isTierThrottled(msgText) || isTierHardFail(msgText) || isCapacityErrorMsg(msgText) || isAccountGatedTier(msgText)) {
        // 用独立的 key，别传 null：null 会被写成 state 里的 "null" 条目，
        // 和别的无主调用共用同一个光标与冷却，互相踩（实测磁盘里就有个 "null" 档位在漂）。
        try { handleModelFailure('slang:learner', msgText, getSlangLearnerSessionId()); } catch {}
      }
      // 同一个 402/429 每 5 分钟刷一行毫无信息量，限流成 5 分钟一条并合并计数。
      logThrottled(`slang-ext:${key}`, 5 * 60_000, `黑话提取失败 (${key}):`, error?.message ?? error);
    }
  }

  return runSlangExtraction;
}
