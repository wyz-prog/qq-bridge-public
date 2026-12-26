// 整函数搬出：ensureSlangLearnerSession（37 行，原 src/bridge.js L6320~L6356）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnsureSlangLearnerSession(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const unwrap = deps.unwrap;
  const log = deps.log;
  const resolvePresetName = deps.resolvePresetName;
  const invalidateSlangLearnerSession = deps.invalidateSlangLearnerSession;
  const ensureChatModel = deps.ensureChatModel;
  const cfg = deps.cfg;
  const getSlangLearnerSessionId = deps.getSlangLearnerSessionId;
  const setSlangLearnerSessionId = deps.setSlangLearnerSessionId;
  const learnerSessions = deps.learnerSessions;
  const api = deps.api;
  const readJsonSafe = deps.readJsonSafe;
  const SLANG_SESSION_FILE = deps.SLANG_SESSION_FILE;
  const STATE_DIR = deps.STATE_DIR;
  const atomicWriteJson = deps.atomicWriteJson;

  async function ensureSlangLearnerSession() {
    const preset = resolvePresetName(cfg.slang?.learnerPreset || cfg.agentPreset, { strict: true });
    if (!preset) throw new Error('黑话学习缺少已验证的安全 preset，拒绝创建或复用会话');
    const saved = readJsonSafe(SLANG_SESSION_FILE, null);
    // 旧记录没有 preset 元数据，无法证明其权限，必须重新创建。
    if (saved?.preset !== preset) invalidateSlangLearnerSession();
    if (getSlangLearnerSessionId()) {
      learnerSessions.add(getSlangLearnerSessionId());
      api.events.follow(getSlangLearnerSessionId());
      return getSlangLearnerSessionId();
    }
    if (saved?.sessionId && saved.preset === preset) {
      setSlangLearnerSessionId(String(saved.sessionId));
      learnerSessions.add(getSlangLearnerSessionId());
      api.events.follow(getSlangLearnerSessionId());
      await ensureChatModel(getSlangLearnerSessionId(), 'slang:learner');
      return getSlangLearnerSessionId();
    }
    const dir = path.join(STATE_DIR, 'slang-agent');
    fs.mkdirSync(dir, { recursive: true });
    const wsValue = unwrap(await api.workspace.create({ path: dir }), 'slang workspace.create');
    const workspaceTitle = cfg.slang?.workspaceTitle || 'QQ 黑话学习';
    if (wsValue.created && workspaceTitle) {
      try { await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: workspaceTitle }); } catch {}
    }
    const params = { workspaceId: wsValue.workspace.workspaceId };
    params.agentPreset = preset;
    const value = unwrap(await api.sessions.create(params), 'slang session.create');
    setSlangLearnerSessionId(value.sessionId);
    learnerSessions.add(getSlangLearnerSessionId());
    api.events.follow(getSlangLearnerSessionId());
    await ensureChatModel(getSlangLearnerSessionId(), 'slang:learner');
    fs.mkdirSync(STATE_DIR, { recursive: true });
    atomicWriteJson(SLANG_SESSION_FILE, { sessionId: getSlangLearnerSessionId(), preset });
    log(`黑话学习会话已创建：${getSlangLearnerSessionId()}`);
    return getSlangLearnerSessionId();
  }

  return ensureSlangLearnerSession;
}
