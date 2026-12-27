// 2026-12-27 从 console-route-table.js 搬出：原 handleConsoleRouteChainInner（785 行）按语义切段后，
// 本文件承载其中「自身账本 / 学习 / 生命自主 / 记忆 / 授权与收尾段」。段函数协议与搬出前一致：命中已处理 return true，未命中 return false。
// 拆模块是为了同时满足 size 闸（单函数有效行 ≥100 即红）与 file-cap 闸（单文件行数上限）。
import { buildSendUnifiedDeps, buildSessionLifecycleDeps, buildMemoryDeps, buildMediaInspectDeps } from './console-route-deps.js';

async function dispatchSelfLedgerAndStudy(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // ── 宪法（L0）：只读端点，唯一用途是让她自己查到全文 ──────────
    // 这里刻意**只实现 GET**：宪法没有任何 agent 可调的写端点，
    // 写入只能走 scripts/admin.js（管理员令牌 + 哈希链审计）。
    // ── 宪法只读已搬出（src/console-routes-social-window.js，第四十刀）──
    // ── 内在三本账（经验/自我/欲望）已搬出（src/console-routes-self-ledger.js）──
    const selfLedgerRoutes = scope.createSelfLedgerRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getCfg: () => scope.cfg, stateDir: scope.STATE_DIR,
      redactKnownTokensOnly: scope.redactKnownTokensOnly, experienceScope: scope.EXPERIENCE_SCOPE, selfSections: scope.SELF_SECTIONS,
      resolveExperienceConfig: scope.resolveExperienceConfig, addExperience: scope.addExperience, recallExperiences: scope.recallExperiences, listExperiences: scope.listExperiences,
      removeExperience: scope.removeExperience, applyRevise: scope.applyRevise, proposeRevise: scope.proposeRevise, markExperienceNoInject: scope.markExperienceNoInject,
      loadExperiences: scope.loadExperiences, effectiveMaxItems: scope.effectiveMaxItems, setCapacity: scope.setCapacity,
      loadSelf: scope.loadSelf, setAnchor: scope.setAnchor, editSelf: scope.editSelf, removeSelf: scope.removeSelf,
      findKeyByAgentToken: scope.findKeyByAgentToken, parseDesireText: scope.parseDesireText, createDesire: scope.createDesire, findLeaseByDesire: scope.findLeaseByDesire,
      askDesire: scope.askDesire, recordRequest: scope.recordRequest, availableDesires: scope.availableDesires,
    });
    {
      const ledgerRoute = selfLedgerRoutes[`${req.method} ${url.pathname}`];
      if (ledgerRoute) { await ledgerRoute({ req, url }); return true; }
    }
    // ── 学习闭环四端点已搬出（src/console-routes-social-study.js）──
    const socialStudyRoutes = scope.createSocialStudyRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled,
      getCfg: () => scope.cfg, stateDir: scope.STATE_DIR,
      resolveLearningConfig: scope.resolveLearningConfig, redactKnownTokensOnly: scope.redactKnownTokensOnly,
      addLearning: scope.addLearning, recallLearning: scope.recallLearning, listLearning: scope.listLearning, removeLearning: scope.removeLearning, gaps: scope.gaps,
    });
    {
      const studyRoute = socialStudyRoutes[`${req.method} ${url.pathname}`];
      if (studyRoute) { await studyRoute({ req, url }); return true; }
    }
  return false;
}

async function dispatchLifeAutonomousMemory(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;

    // ── 人生线 + 日记原文七端点已搬出（src/console-routes-social-life.js）──
    const socialLifeRoutes = scope.createSocialLifeRoutes({
      sendJson, readBody, agentTokenOk: scope.agentTokenOk, v2SessionAllowed: scope.v2SessionAllowed, v2ToolEnabled: scope.v2ToolEnabled, log: scope.log,
      getCfg: () => scope.cfg, stateDir: scope.STATE_DIR,
      redactKnownTokensOnly: scope.redactKnownTokensOnly,
      resolveLifeConfig: scope.resolveLifeConfig, addEpisode: scope.addEpisode, listEpisodes: scope.listEpisodes, recallLife: scope.recallLife, touchLife: scope.touchLife, parseCues: scope.parseCues,
      listChapters: scope.listChapters, buildOverviewBlock: scope.buildOverviewBlock, lifeStats: scope.lifeStats, lifeGaps: scope.lifeGaps, removeEpisode: scope.removeEpisode,
      diarySceneOfKey: scope.diarySceneOfKey, diaryTodaySH: scope.diaryTodaySH, isPureCorrectionText: scope.isPureCorrectionText, checkDiaryQuotes: scope.checkDiaryQuotes,
      rejectDiaryAttr: scope.rejectDiaryAttr, appendSceneDiary: scope.appendSceneDiary, recordDiaryProvenance: scope.recordDiaryProvenance, drainProvenanceOutbox: scope.drainProvenanceOutbox,
      readSceneDay: scope.readSceneDay, searchSceneDiary: scope.searchSceneDiary, recentSceneDiary: scope.recentSceneDiary, listSceneDays: scope.listSceneDays,
    });
    {
      const lifeRoute = socialLifeRoutes[`${req.method} ${url.pathname}`];
      if (lifeRoute) { await lifeRoute({ req, url }); return true; }
    }
    // ── 自主只读观测七端点已搬出（src/console-routes-autonomous.js，第五十刀）──
    // 全族只读：不写 audit.jsonl、不碰总闸、不触发自主动作；异常一律降级返回而不是 500。
    const autonomousRoutes = scope.createAutonomousRoutes({
      sendJson, readBody, fs: scope.fs, path: scope.path, STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, cfg: scope.cfg,
      resolveViewConfig: scope.resolveViewConfig, buildView: scope.buildView, RESOURCE_STATES: scope.RESOURCE_STATES, buildResourceView: scope.buildResourceView,
      classifyResource: scope.classifyResource, readResourceSnapshot: scope.readResourceSnapshot, readArtifact: scope.readArtifact, latestDiaryFile: scope.latestDiaryFile,
      readPermissionQueue: scope.readPermissionQueue, decidePermission: scope.decidePermission, runLayeredRegression: scope.runLayeredRegression,
    });
    {
      const route = autonomousRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
    // ── 自主进化观测（控制台只读聚合）：宪法 / 经验 / 人格 / 审计 / 活跃度 ──
    if (await scope.createEvolutionRoutes({ cfg: scope.cfg, STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, tasteStore: scope.tasteStore, tasteCfg: scope.tasteCfg, peopleEmotion: scope.peopleEmotion, readRoleState: scope.readRoleState, roleFilePath: scope.roleFilePath, sendJson })(req, url)) return true;
    // ── 情绪系统运行状况（只读聚合，控制台展示用；与 DSH /api/emotion 同数据源、同字段）────
    // ── 控制台情绪聚合已搬出（src/console-routes-emotion-console.js，第四十三刀）──
    // ── 家会话上下文水位 + 经验精炼预览/精炼/回滚 4 条（第 54 刀已搬出：src/console-routes-console-admin.js）──
    // 2026-12-13：memory 六端点（stats/append/update/query/remove/clear）整族搬进
    // src/console-routes-social-memory.js（第十刀）。依赖全部注入，行为逐字保留。
    if (await scope.createMemoryRoutes(buildMemoryDeps(scope, { readBody, sendJson }))({ req, url })) return true;
    // 跨窗口传话（2026-11-01 老大：让小吉能主动给另一个窗口留带信/提醒）
    // ── 跨窗带信已搬出（src/console-routes-social-window.js，第四十刀）──
  return false;
}

async function dispatchAuthorizeAndTail(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;


    if (req.method === 'POST' && url.pathname === '/api/authorize/read') {
      const body = await readBody();
      const key = String(body.key ?? '').trim();
      const token = String(body.token ?? '').trim();
      const keyMatch = /^(group|private):(\d+)$/.exec(key);
      if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
      if (!token || !scope.agentTokenOk(key, token)) {
        // 空 token 一律拒绝：该端点对 agent 流量开放（见 startConsoleServer 里的
        // agent 白名单），而 MCP 的 agentApi 总是带着真实控制台令牌，
        // 所以「不传 token 就跳过校验」等于把它变成免鉴权端点。
        sendJson({ ok: false, error: token ? 'agent token 无效' : '缺少会话令牌；旧只读工具在需要令牌的模式下不可用，请改用带会话令牌的 v2 读工具' }, 403);
        return true;
      }
      const kind = keyMatch[1];
      const id = Number(keyMatch[2]);
      if (!Number.isFinite(id) || id <= 0 || !scope.modeAllowed(key, kind, id, scope.cfg, scope.currentMode)) {
        sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
        return true;
      }
      sendJson({ ok: true, key });
      return true;
    }
    // ── 图片/表情查询端点（MCP qq_get_message_images 走这里） ────────────
            // 图片按需读取 / 视频抽帧已整族搬出：src/console-routes-media-inspect.js（2026-12-15 第六刀）
    if (await scope.createMediaInspectRoutes(buildMediaInspectDeps(scope, { sendJson }))({ req, url })) return true;

    // ── 视频抽帧端点（MCP qq_get_message_video_frames 走这里） ──────────


    // ── 统一发送端点（/api/send/group|private|reply）已搬出（src/console-routes-send-unified.js，第五十三刀下半）──
    // 五道闸（模式/token/目标/内容/限频）全在模块里；currentMode 与 socialV2.paused 传的是 getter，
    // 不是值拷贝。st/now 在 try 外声明这条结构约束也在模块里，别把 catch 的回滚额度改没了。
    {
      const sendUnifiedRoutes = scope.createSendUnifiedRoutes(buildSendUnifiedDeps(scope, { sendJson, readBody }));
      const route = sendUnifiedRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
    // ── 清除上下文 / 清空工作区 ──────────────────────────────────────────
    // 会话生命周期端点已搬出：src/console-routes-session-lifecycle.js（2026-12-15 第七刀）
    // sessionEpoch 是 let，模块里写不了，只能由这边传自增回调进去。
    if (await scope.createSessionLifecycleRoutes(buildSessionLifecycleDeps(scope, { readBody, sendJson }))({ req, url })) return true;
    // ── 重启桥接（守护模式下 5 秒后自动拉起） ──────────────────────────────
            // 重启桥接已搬出：src/console-routes-restart.js（2026-12-15 第四刀）
    if (await scope.createRestartRoute({ sendJson, log: scope.log, stateDir: scope.STATE_DIR, saveState: scope.saveState, saveSocialV2State: scope.saveSocialV2State, disposeAllSync: scope.disposeAllSync, releaseLock: scope.releaseLock })({ req, url })) return true;
  return false;
}

export const tailDispatchers = [dispatchSelfLedgerAndStudy, dispatchLifeAutonomousMemory, dispatchAuthorizeAndTail];
