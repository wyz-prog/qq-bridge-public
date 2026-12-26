// 整函数搬出：ensureVisionWorkerSession（67 行，原 src/bridge.js L6366~L6432）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createEnsureVisionWorkerSession(deps) {
  const log = deps.log;
  const path = deps.path;
  const fs = deps.fs;
  const unwrap = deps.unwrap;
  const visionTierKey = deps.visionTierKey;
  const VISION_ROLE_RESET = deps.VISION_ROLE_RESET;
  const resolvePresetName = deps.resolvePresetName;
  const waitLearnerTurn = deps.waitLearnerTurn;
  const cfg = deps.cfg;
  const learnerSessions = deps.learnerSessions;
  const api = deps.api;
  const VISION_CHAIN = deps.VISION_CHAIN;
  const readJsonSafe = deps.readJsonSafe;
  const VISION_SESSION_FILE = deps.VISION_SESSION_FILE;
  const visionTierCooling = deps.visionTierCooling;
  const STATE_DIR = deps.STATE_DIR;
  const visionTierFail = deps.visionTierFail;
  const atomicWriteJson = deps.atomicWriteJson;
  const visionTierOk = deps.visionTierOk;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getVisionWorkerSessionId = deps.getVisionWorkerSessionId;
  const setVisionWorkerSessionId = deps.setVisionWorkerSessionId;

  async function ensureVisionWorkerSession() {
    const preset = resolvePresetName(cfg.slang?.learnerPreset || cfg.agentPreset, { strict: true });
    if (!preset) throw new Error('视觉转述缺少已验证的安全 preset');
    if (getVisionWorkerSessionId()) {
      learnerSessions.add(getVisionWorkerSessionId());
      api.events.follow(getVisionWorkerSessionId());
      return getVisionWorkerSessionId();
    }
    const saved = readJsonSafe(VISION_SESSION_FILE, null);
    // personaReset 标记：没有它的旧会话还带着 qq-chat 人格劫持，必须重建并注入角色重置。
    // 复用前先看该会话粘的档是否已冷却：限流中的档必须换掉，否则永远粘在坏档上撞限流。
    const stuckTier = saved?.tier || '';
    const tierCooling = stuckTier && visionTierCooling(stuckTier);
    if (saved?.sessionId && saved.preset === preset && saved.personaReset === true && !tierCooling) {
      setVisionWorkerSessionId(String(saved.sessionId));
      learnerSessions.add(getVisionWorkerSessionId());
      api.events.follow(getVisionWorkerSessionId());
      return getVisionWorkerSessionId();
    }
    if (saved?.sessionId) {
      const why = tierCooling ? `档 ${stuckTier} 限流冷却中` : '无 personaReset 标记（人格劫持）';
      log(`[vision] 旧视觉会话重建（${why}）：${String(saved.sessionId).slice(-8)}`);
    }
    const dir = path.join(STATE_DIR, 'vision-agent');
    fs.mkdirSync(dir, { recursive: true });
    const wsValue = unwrap(await api.workspace.create({ path: dir }), 'vision workspace.create');
    const created = unwrap(await api.sessions.create({
      workspaceId: wsValue.workspace.workspaceId, agentPreset: preset
    }), 'vision session.create');
    setVisionWorkerSessionId(created.sessionId);
    learnerSessions.add(getVisionWorkerSessionId());
    api.events.follow(getVisionWorkerSessionId());
    let picked = null;
    // 2026-12-11：按档级冷却状态跳过限流中的档（ms-pool 分级退避语义接到视觉链）。
    // 全链都在冷却时退回链首硬试（总比不试强），但记日志说明。
    const coolingKeys = VISION_CHAIN.filter((t) => visionTierCooling(visionTierKey(t))).map(visionTierKey);
    if (coolingKeys.length) log(`[vision-tier] 选模型跳过冷却档：${coolingKeys.join(', ')}`);
    const ordered = [
      ...VISION_CHAIN.filter((t) => !visionTierCooling(visionTierKey(t))),
      ...VISION_CHAIN.filter((t) => visionTierCooling(visionTierKey(t)))
    ];
    for (const tier of ordered) {
      try {
        const r = await api.sessions.selectModel({ sessionId: getVisionWorkerSessionId(), provider: tier.provider, model: tier.model });
        if (r?.result?.ok !== false) { picked = tier; break; }
      } catch (e) {
        visionTierFail(visionTierKey(tier), 0, String(e?.message ?? e ?? 'selectModel failed'));
      }
    }
    // 人格劫持根修：向新会话注入角色重置，压过 qq-chat persona 的「看图工具」约束。
    // 只发一次（新会话必做）。2026-12-11 补：注入失败（尤其限流）时**不写** personaReset 标记——
    // 否则这个还带着小吉人格的"带病会话"会被 permanent 复用，永远说「我看不了图」。
    // 不写标记 → 下一轮 ensure 会重建会话、重试注入。describe prompt 里也有同样的防护兜底。
    let personaResetOk = false;
    try {
      await api.sessions.prompt({ sessionId: getVisionWorkerSessionId(), mode: 'queue', content: [{ type: 'text', text: VISION_ROLE_RESET }] });
      await waitLearnerTurn(getVisionWorkerSessionId(), 60_000);
      personaResetOk = true;
      log(`[vision] 视觉会话角色重置已注入：${String(getVisionWorkerSessionId()).slice(-8)}`);
    } catch (e) {
      log(`[vision] 视觉会话角色重置注入失败（本次会话不标记 personaReset，下轮重建）：${String(e?.message ?? e).slice(0, 80)}`);
    }
    atomicWriteJson(VISION_SESSION_FILE, { sessionId: getVisionWorkerSessionId(), preset, personaReset: personaResetOk, tier: picked ? visionTierKey(picked) : '' });
    if (picked) visionTierOk(visionTierKey(picked));
    log(`视觉转述会话已创建：${getVisionWorkerSessionId()} → ${picked ? `${picked.provider}/${picked.model}` : '未选上视觉档（将回落 Agnes）'}`);
    return getVisionWorkerSessionId();
  }

  return ensureVisionWorkerSession;
}
