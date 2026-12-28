// 整函数搬出：runSlangResearchBatch（61 行，原 src/bridge.js L7248~L7308）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRunSlangResearchBatch(deps) {
  const logThrottled = deps.logThrottled;
  const log = deps.log;
  const buildResearchPrompt = deps.buildResearchPrompt;
  const parseResearchJson = deps.parseResearchJson;
  const ensureSlangLearnerSession = deps.ensureSlangLearnerSession;
  const noteSlangResearchFailure = deps.noteSlangResearchFailure;
  const waitLearnerTurn = deps.waitLearnerTurn;
  const saveSlangStore = deps.saveSlangStore;
  const invalidateSlangLearnerSession = deps.invalidateSlangLearnerSession;
  const slangResearchingIds = deps.slangResearchingIds;
  const api = deps.api;
  const cfg = deps.cfg;
  const slangResearchBackoff = deps.slangResearchBackoff;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getModelPausedUntil = deps.getModelPausedUntil;
  const getModelPauseReason = deps.getModelPauseReason;
  const getSlangEntries = deps.getSlangEntries;

  async function runSlangResearchBatch(targets) {
    const ids = targets.map((e) => e.id);
    for (const id of ids) slangResearchingIds.add(id);
    // 与提取轮同一道闸门（2026-11-04）：模型侧熔断时研究会话同样只会撞墙，
    // 而研究轮的重试退避是独立的，不拦住就会在提取轮之外再刷一串失败。
    if (Number(getModelPausedUntil()) > Date.now()) {
      for (const id of ids) slangResearchingIds.delete(id);
      logThrottled('slang-research-hold', 10 * 60_000, `黑话研究跳过：模型侧熔断中（${getModelPauseReason() || '额度耗尽'}）`);
      return;
    }
    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession();
    } catch (error) {
      log('黑话研究会话创建失败:', error?.message ?? error);
      noteSlangResearchFailure(ids, String(error?.message ?? error));
      return;
    }
    const promptText = buildResearchPrompt(targets);
    try {
      const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      if (!accepted.result.ok) {
        const msg = `${accepted.result.error.code}: ${accepted.result.error.message}`;
        log(`黑话研究被拒: ${msg}`);
        noteSlangResearchFailure(ids, msg);
        return;
      }
      const output = await waitLearnerTurn(sessionId, Number(cfg.slang?.researchTimeoutMs) || 120000);
      const results = parseResearchJson(output);
      for (const r of results) {
        const entry = getSlangEntries().find((e) => e.content === r.content);
        if (!entry) continue;
        // 只有明确确认（confirmed: true）的结果才写入解释字段；
        // 不确定/未确认的结果保留原状，允许后续再次研究。
        if (r.confirmed !== true) {
          log(`黑话研究：${r.content} 未确认，保留候选待后续研究`);
          continue;
        }
        if (r.meaning) entry.meaning = r.meaning;
        if (r.usage) entry.usage = r.usage;
        if (r.example) entry.example = r.example;
        if (r.risk) entry.risk = r.risk;
        if (Array.isArray(r.sources) && r.sources.length) entry.sources = r.sources.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 10);
        entry.lastInferenceCount = entry.count;
        entry.updatedAt = new Date().toISOString();
      }
      saveSlangStore();
      // 这一批跑通了：清掉它们的退避记录，让后续批次不受之前失败的影响。
      for (const id of ids) slangResearchBackoff.delete(id);
      log(`黑话研究：${targets.map((t) => t.content).join('、').slice(0, 60)} → 已更新 ${results.length} 条候选解释`);
    } catch (error) {
      const msg = String(error?.message ?? error);
      noteSlangResearchFailure(ids, msg);
      log(`黑话研究失败（${targets.map((t) => t.content).join('、').slice(0, 60)}）：${msg}`);
      if (/会话|session|not found|404/i.test(msg)) {
        invalidateSlangLearnerSession();
      }
    } finally {
      for (const id of ids) slangResearchingIds.delete(id);
    }
  }

  return runSlangResearchBatch;
}
