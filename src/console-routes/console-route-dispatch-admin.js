// 2026-12-27 从 console-route-table.js 搬出：原 handleConsoleRouteChainInner（785 行）按语义切段后，
// 本文件承载其中「trae / 账号 / 管家 / 控制台管理 / 俚语 / 会话与白名单段」。段函数协议与搬出前一致：命中已处理 return true，未命中 return false。
// 拆模块是为了同时满足 size 闸（单函数有效行 ≥100 即红）与 file-cap 闸（单文件行数上限）。
// 段内 deps 用到；原来定义在 785 行大函数内部靠声明提升跨段可见，搬出后就近放这里。
async function readJsonBody(req) {
      return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        const fail = (status, message) => { const e = new Error(message); e.statusCode = status; reject(e); };
        req.on('data', (c) => {
          total += c.length;
          if (total > 1_000_000) { fail(413, '请求体过大'); req.destroy(); return true; }
          chunks.push(c);
        });
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8').trim();
          if (!raw) return resolve({});
          try { resolve(JSON.parse(raw)); } catch { fail(400, 'JSON 解析失败'); }
        });
        req.on('error', (e) => fail(400, e.message));
      });
}

async function dispatchTraeAndAccounts(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // 项目级定时任务看板（2026-12-09）：实现整段在 src/console-routes-trae-tasks.js，只读，不写文件不改 enabled。
    if (await scope.createTraeTasksRoute({ sendJson })(req, url)) return true;
    // 实时模型健康快照（只读，随控制台鉴权）。数据来自事件驱动的 tierHealth，
    // 不是定时探针；只含档位名/健康分/连续成败/是否隔离，不含任何凭证字段。
    // /api/model-health 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 可选性清单（2026-11-24）：给「模型下拉禁用」消费的权威真相源 ────────────
    // 与 /api/model-health.concurrency 的区别：那份只算「并发满没满」，隔离/冷却在另一个
    // map 里（isTierBlocked）。只按 saturated 做禁用，下拉会把正在冷却的档显示成「可选」，
    // 选完立刻 session/model-unavailable；只按档位算又漏判账户级（同厂 2 路被别的档占光）。
    // 三态合成一个 selectable，缺一条下拉就在骗人。纯只读，零写入。
    // /api/model-picker 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 手动解除隔离（2026-12-02 16:40）───────────────────────────────────
    // 为什么需要出口：provider 级隔离只有在「该厂**全部**档位探针都通」时才自动解除
    // （见 releaseTierQuarantine）。魔搭是**按模型**计额度的，一句「当前请求的额度已用尽」
    // 曾被我当成账号级 → 封 provider 到次日 00:05；同厂 Qwen3.5 还有额度，却因
    // GLM-5.2 这一档死透而永远解不开，housekeeping 直接「跳过（blocked）」。
    // 本端点只清内存里的隔离/冷却（可逆、不发外部请求），给「已确认额度回来了」
    // 或「判定写错了」留一条人工纠偏路。
    // /api/model-chain/clear-quarantine 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 手动置隔离（2026-12-02 16:50）：与上面成对 ─────────────────────────
    // 用途：已知某档今天打满（如魔搭 429「当前请求的额度已用尽」），但探针还写着「可用」，
    // 轮换就会一轮轮把它顶回链首。给它一个明确的到期点，代码不用猜。
    // /api/model-chain/quarantine 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）

    // ── 模型链面板（2026-11-15）：只读快照，给控制台「模型链」页 ─────────────
    // 为什么不复用 /api/model-health：那份只有健康分。控制台要回答的三件事——
    // 「链现在长什么样、每个会话落在第几档、每档今日额度还剩多少」——散在
    // model-chain-state.json / quota-monitor.json / 链配置三处，前端拼不出来。
    // 本端点只读文件与内存快照：不触发探针、不改光标、不发任何外部请求。
    // /api/model-chain 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── Trae 多账号签到（2026-11-17）：控制台「模型链」页里看哪个号没签、手动补签 ──
    // 数据：D:/TraeAccounts/accounts.json（0600）+ 官方签到 status 接口，逐号实时问一次并缓存 60s。
    // 安全：token 只在桥接进程内使用，响应只回脱敏 userId（前 4 后 4）与设备号后 4 位，
    // 错误信息也不带 token；agent token 已被上面的白名单默认拒绝，只有控制台能调。
    // ── 人性化（语气训练）面板：GET 只读，POST 才跑批 ─────────────────────
    // 为什么不在 GET 里顺手算：面板 5 秒轮询一次，在 GET 里打分等于每 5 秒烧一遍 CPU。
    // buildDashboard 只读 state/persona-train/*.json，纯文件读，安全可反复调。
    // /api/persona-train 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // 手动「现在跑一次」：后台进程跑，不阻塞 HTTP（打分 + 写报告要几秒）。
    // /api/persona-train/run 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
            // Trae 签到面板（状态 + 手动补签）已整族搬出：src/console-routes-trae-checkin.js（2026-12-15 第三刀）
    if (await scope.createTraeCheckinRoutes({ sendJson, readJsonSafe: scope.readJsonSafe, readBody, log: scope.log })({ req, url })) return true;
    // ── 账号签到总览（2026-11-18）：Qoder / WPS 灵犀 / Loomy 等 ──
    // 全部只读本地状态文件：不代签、不自动探测（真实探测会花额度或触发频控）。
    // Trae 走上面的 /api/trae-checkin（那里能真补签），这里只补其他平台。
    // 华为码道（2026-11-27 不可用）已从本总览摘除，不再显示卡片。
    if (await scope.createAccountsOverviewRoute({ readJsonSafe: scope.readJsonSafe, fs: scope.fs, path: scope.path, log: scope.log, os: scope.os, lingxiPluginAction: scope.lingxiPluginAction, readLingxiAuto: scope.readLingxiAuto, logThrottled: scope.logThrottled, loomyCreditRowsForConsole: scope.loomyCreditRowsForConsole, loomyTodayLocal: scope.loomyTodayLocal, yaml: scope.yaml, sendJson, overviewState: scope.accountsOverviewState })(req, url)) return true;
    // 手动补签（2026-11-19）：灵犀走插件 claim-checkin；MiniMax（2026-11-21）跑签到脚本补三号，均幂等。
    // 手动补签/补领：整段搬出到 src/console-routes-accounts-claim.js（2026-12-13）
    if (await scope.createAccountsClaimRoute({
      readBody, sendJson, log: scope.log, readJsonSafe: scope.readJsonSafe, execFile: scope.execFile, writeLingxiAuto: scope.writeLingxiAuto, lingxiPluginAction: scope.lingxiPluginAction, yaml: scope.yaml, fs: scope.fs,
    })(req, url)) return true;
  return false;
}

async function dispatchButlerRoutes(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // ── 判定回放：这句话会不会被判成「告别」/「攻击」────────
    //
    // 2026-11-22 加的。起因：11-21 18:05「过来亲我一下再走」被判成弱档告别，她记了
    // abandon_cling_hard（伤心+48.3）并进 18 分钟冷淡期。事后想验证修没修好，只有两条路：
    //   ① 跑离线测试（但要自己想起来跑，且测的是源码不是运行中的那份）；
    //   ② 重启桥接（要掐断正在聊的天）。
    // 两条都不合适。这个接口只调**运行中**的那份判定函数，不记账、不发消息、不碰任何状态，
    // 所以随时可问、问多少次都一样。修完同类问题先调它确认，再决定要不要重启。
    //
    // 刻意只读：调 detectAbandon / detectEmotionEvents 两个纯函数，绝不调 apply* 那一侧。
    // /api/console/probe-detect 已搬出：src/console-routes-probe-detect.js（第 44 刀，2026-12-14）
    // 手动补签：body {userId?}，不传=全量。跑 daily-checkin.mjs（单号靠 TRAE_CHECKIN_ONLY）。
    // 9074 活动限流时脚本内部会退避重试 5 次，最坏要等一分钟左右，前端按钮显示「签到中…」。

    // /api/diagnostics/hfapi-models 已搬出：src/console-routes-model-chain.js（第 45 刀，2026-12-14）
    // ── 图书馆·资料跟进体检：只读 ──────────────────────────────────────
    // 回答「资料写完以后世界变了没有」：锚点指向的文件/符号还在不在、
    // 绑定的回归还通不通电、open 案例挂了多久、哪些从没被确认过。
    // 默认读上次落账的报告（毫秒级）；?refresh=1 才现算（含全库锚点校验，可能几秒）。
    // 懒加载 + 兜底：脚本缺失或报错只让这个面板空着，绝不连累桥接。
    // /api/console/kb-followup 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 图书馆（library）：只读索引 ────────────────────────────────────
    // 解析 knowledge/ 下各项目卡，给控制台「图书馆」面板：做了哪些项目、
    // 哪些高价值推进还悬着、哪些高风险没收尾。
    // 懒加载 + 兜底：索引脚本缺失或解析报错绝不能连累桥接本身
    // （少一个面板是小事，桥接起不来是 QQ 全挂）。
    // /api/library 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 图书馆·待跟进：手动登记 / 已处理（2026-11-17）─────────────────────
    // 补两个边界：① agent 在聊天里提过、但没落卡也没写日志的建议，正文抓不到，
    // 给控制台一个一键补录口；② 「动过」不能只看标题文字，做完的用手动「已处理」收口。
    // agent token 进不来（上面的白名单默认拒绝），只有控制台能写。
    // /api/library/followups 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 监察组：需要观察几天才知道生没生效的变更（2026-11-17）──────────────
    // 与「待跟进」分工：待跟进催没做的事；监察组管「做完了、等真实消息验证」的。
    // 台账在 state/watchlist.json；agent 用 scripts/watchlist.mjs 登记，控制台可增删改。
    // 写操作只给控制台：agent token 一律拒绝（结论要有人的证据，不许 AI 自己销账）。
    // /api/watchlist 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // /api/watchlist 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 冗余待查清单（2026-11-19）────────────────────────────────────────
    // 只读扫描器的产物（state/redundancy-queue.json）：哪些东西造出来用得少、白占地方。
    // 写操作只允许「标记保留/忽略」和「重扫」，绝不在这里删文件——删不删由人看过清单再决定。
    // /api/redundancy 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // /api/redundancy 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // ── 杂项管家（butler）：只读报告 / 手动跑一次 ────────────────────────
    // 这三个端点都在管理端白名单内（agent token 默认拒绝新增管理端点），
    // POST 还会被上面的 CSRF 中间件强制 application/json + 本机 Origin。
    // 每日开会（2026-11-15）：读 kb-gate 开工时落盘的那份结论，控制台负责展示。
    // /api/daily-brief 已搬出：src/console-routes-library.js（第 46 刀，2026-12-14）
    // 杂项管家端点已搬出：src/console-routes-butler.js（2026-12-15 第九刀）
    // execFile 也注进去：run 会真起子进程巡检，模块自己 import 就没法测了。
    if (await scope.createButlerRoutes({
      sendJson, readBody, flushButlerNotification: scope.flushButlerNotification, readJsonSafe: scope.readJsonSafe, STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, execFile: scope.execFile,
    })({ req, url })) return true;
  return false;
}

async function dispatchConsoleAdminAndRuntime(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // ── 控制台管理面板族已搬出（src/console-routes-console-admin.js，第 54 刀 2026-12-15）──
    // health-alerts / token / notify-ai / context / refine-experiences(GET+POST) / refine-rollback：
    // 原本散在本文件四段 if 里（13116 / 13594 / 13797 / 14360），中间夹着别的端点；
    // 它们共用同一批控制台依赖（sendJson / readBody / cfg / STATE_DIR / 经验精炼三件），
    // 散着放等于改一处口径要跳四段。搬出后只剩这一处派发，四段原位各留一句指路。
    // cfg 与 consoleToken 走 getter/setter（都是可变状态，按值注入会把「改了令牌还在用旧值」写进代码），
    // state.sessions / social.silentTurns / dshReady 同理 —— 传引用或 getter，不拷值。
    const consoleAdminRoutes = scope.createConsoleAdminRoutes({
      sendJson, readBody, readJsonBody, readJsonSafe: scope.readJsonSafe, log: scope.log, appendActivity: scope.appendActivity,
      STATE_DIR: scope.STATE_DIR, ROOT: scope.ROOT, readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, atomicWriteText: scope.atomicWriteText,
      getCfg: () => scope.cfg, getCurrentMode: () => scope.currentMode,
      getConsoleToken: () => scope.consoleToken, setConsoleToken: (t) => { scope.consoleToken = t; },
      modeAllowed: scope.modeAllowed, allowed: scope.allowed, getSessions: () => scope.state.sessions,
      isDshReady: () => scope.dshReady, readRoleState: scope.readRoleState, getSocialV2State: scope.getSocialV2State,
      TOOL_REAL_NAME_LINE: scope.TOOL_REAL_NAME_LINE, closingTools: scope.closingTools, ensureSession: scope.ensureSession,
      getSilentTurns: () => scope.social.silentTurns, deliverPrompt: scope.deliverPrompt,
      resolveExperienceConfig: scope.resolveExperienceConfig, refineExperiences: scope.refineExperiences, listRefineBackups: scope.listRefineBackups, rollbackRefine: scope.rollbackRefine,
    });
    {
      const consoleAdminRoute = consoleAdminRoutes[`${req.method} ${url.pathname}`];
      if (consoleAdminRoute) { await consoleAdminRoute({ req, url }); return true; }
    }
    // 运行时状态与模式端点已搬出：src/console-routes-runtime-state.js（2026-12-15 第八刀）
    // currentMode / lastMode / closedAgentPreset 都是 let，模块里写不了，读写都走回调。
    if (await scope.createRuntimeStateRoutes({
      readRoleState: scope.readRoleState, readActivityTail: scope.readActivityTail, normalizeModeInput: scope.normalizeModeInput, VALID_MODES: scope.VALID_MODES, readJsonSafe: scope.readJsonSafe,
      atomicWriteJson: scope.atomicWriteJson, STATE_DIR: scope.STATE_DIR, unwrap: scope.unwrap, log: scope.log, sendJson, readBody, cfg: scope.cfg, socialV2: scope.socialV2,
      snowlumaHealthSnapshot: scope.snowlumaHealthSnapshot, v2TurnStartAt: scope.v2TurnStartAt, oldestPendingWakeAtV2: scope.oldestPendingWakeAtV2, pendingWakeMaxWaitMs: scope.pendingWakeMaxWaitMs,
      busyReasonV2: scope.busyReasonV2, hasRealInflightV2: scope.hasRealInflightV2, pendingWakeStats: scope.pendingWakeStats, steerStats: scope.steerStats, api: scope.api,
      cleanupSocialForModeChange: scope.cleanupSocialForModeChange, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, drainAllPromptQueues: scope.drainAllPromptQueues,
      reconcileSessionPolicies: scope.reconcileSessionPolicies, setupSleepTimerV2: scope.setupSleepTimerV2, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2,
      getCurrentMode: () => scope.currentMode,
      getClosedAgentPreset: () => scope.closedAgentPreset,
      getDshReady: () => scope.dshReady,
      setCurrentMode: (v) => { scope.currentMode = v; },
      setClosedAgentPreset: (v) => { scope.closedAgentPreset = v; },
      setLastMode: (v) => { scope.lastMode = v; },
    })({ req, url })) return true;
  return false;
}

async function dispatchSlangRoutes(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // /api/role 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/role-mode 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // ── 人格管理 ──────────────────────────────────────────────────────────
    // /api/roles 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/content 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/limit 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/create 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/update 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/rename 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/roles/delete 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）

    // ── 仿真提示词（一代 / 二代各自的预设内置提示词）──────────────────────
    // /api/preset/sim-prompt 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/preset/sim-prompt 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/preset/sim-prompt/backups 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    // /api/preset/sim-prompt/restore 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）

    // ── 黑话库管理九端点已搬出（src/console-routes-slang-admin.js，第五十一刀）──
    // 与 src/console-routes-slang.js（她的两把黑话学习工具）不是一回事，别混。
    // slangEntries 是模块级 let 且会被整段替换（filter 结果 / 清空成 []）：
    // 只给 getter 在严格模式下会 TypeError，只按引用注入又会写丢——给一对 getter/setter。
    const slangState = {
      get entries() { return scope.slangEntries; },
      set entries(next) { scope.slangEntries = next; },
      get writable() { return scope.slangStoreWritable; },
    };
    const slangAdminRoutes = scope.createSlangAdminRoutes({
      sendJson, readBody, log: scope.log, cfg: scope.cfg, path: scope.path, ROOT: scope.ROOT, SLANG_STATUS: scope.SLANG_STATUS,
      createSlangEntry: scope.createSlangEntry, saveSlangStore: scope.saveSlangStore, slangState,
      slangWindows: scope.slangWindows, slangExtractionCooldowns: scope.slangExtractionCooldowns, slangSubmitTimes: scope.slangSubmitTimes, slangResearchingIds: scope.slangResearchingIds,
      queueSlangTask: scope.queueSlangTask, runSlangExtraction: scope.runSlangExtraction, runSlangResearch: scope.runSlangResearch,
      readConfigObject: scope.readConfigObject, atomicWriteJson: scope.atomicWriteJson, invalidateSlangLearnerSession: scope.invalidateSlangLearnerSession,
    });
    {
      const route = slangAdminRoutes[`${req.method} ${url.pathname}`];
      if (route) { await route({ req, url }); return true; }
    }
    // ── 黑话单条子资源（regex 前奏 + 4 个 handler）已搬出（src/console-routes-slang-ids.js，第五十二刀）──
    // 路径是 /api/slang/:id 与 /:id/(confirm|reject)，没有字面量键，故仍是「先算 slangMatch 再分派」；
    // 模块内 route() 返回 true=已处理、false=未命中，未命中继续走后面的端点（原 4 个 if 都不会命中）。
    {
      const slangIdRoutes = scope.createSlangIdRoutes({ sendJson, readBody, log: scope.log, SLANG_STATUS: scope.SLANG_STATUS, saveSlangStore: scope.saveSlangStore, slangState });
      if (await slangIdRoutes({ req, url })) return true;
    }
  return false;
}

async function dispatchSessionAndWhitelist(scope, ctx) {
  const { readBody, req, sendJson, url } = ctx;
    // ── 会话查看 ──────────────────────────────────────────────────────────
    // /api/sessions 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 手动回绑会话（2026-11-17）────────────────────────────────────
    // 用途：退役会话属于「不可逆代价」时给一条补救路——把 key 重新指回旧 sessionId，
    // 让下一轮重新续上原上下文。必须走运行态：SIGTERM 收尾会 saveState()，
    // 直接改 sessions.json 会被内存里的旧映射覆盖（已实测）。
    // /api/session/bind 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // 用途：会话里残留的 in-flight turn 卡住（日志反复出现「重连后恢复了进行中的回合」），
    // 或模型只写正文、不再调用任何 QQ 工具时，退役旧会话，下一条消息用全新会话重新挂载
    // preset 与工具集。记忆（socialV2）不丢，只是新会话不带旧上下文。
    // /api/session/retire 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 清理机器会话孤儿（默认试运行，?apply=1 才真归档）──────────────────
    //
    // 2026-10-30：机器一次性会话（黑话学习器、mnemon delegated review 等）作废后
    // 从不回收，实测 253 个会话里只有 19 个被归档，聊天列表被淹没。
    // 增量侧已由 invalidateSlangLearnerSession 改成「作废即归档」；这个端点负责
    // 清理**存量**。
    //
    // 默认只读（返回待归档清单），必须显式带 apply=1 才会真的调 DSH 归档。
    // 归档是可逆的（会话仍在，只是从列表收起），但分批下手前仍建议先看 dry run 结果。
    // 可选：minAgeMs（默认 6 小时）、limit（默认 200）。
    // ── 会话标题对账 + 被换掉的自建会话清扫（2026-11-05）─────────────
    // 两个都是「平时自动跑」的动作，这里开一个手动入口方便排查：
    //   GET /api/sessions/tidy?apply=1&titles=1&superseded=1
    // /api/sessions/tidy 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // /api/sessions/sweep-orphans 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 黑话会话：先摘要入库，再删除（可逆性为零，所以默认只试运行） ─────
    // /api/sessions/purge-slang-agent 已搬出：src/console-routes-sessions.js（第 49 刀，2026-12-14）
    // ── 挂起审批 / 提问 ───────────────────────────────────────────────────
    // /api/pending 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // ── 「要老大定的事」统一收件箱（2026-11-20）─────────────────────────
    // 老大定过：凡是要他看/拍板的事都放控制台，他只看这一处。
    // 由服务端读而不是前端直接拉文件：浏览器没有 state/ 的读取权限，
    // 也不该为了一个角标把 state 目录挂成静态资源。
    // /api/owner-todo 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // /api/owner-todo/done 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // 撤销：勾错一条的成本比多一个接口高——老大手抖点了「已处理」，
    // 那条提醒就再也看不到了，等于静默丢事项。
    // /api/owner-todo/reopen 已搬出：src/console-routes-owner-todo.js（第 48 刀，2026-12-14）
    // ── 白名单可视化编辑（写 config.json + 热更新内存） ───────────────────
    // 白名单读写（第 64 刀搬出）：读的是内存 cfg，写的是 config.json + 立刻回灌 cfg + 重算会话策略。
    if (scope.createWhitelistRoutes({
      sendJson, readBody, cfg: scope.cfg, ROOT: scope.ROOT, path: scope.path, readConfigObject: scope.readConfigObject,
      normalizeOwnerQQ: scope.normalizeOwnerQQ, atomicWriteJson: scope.atomicWriteJson, reconcileSessionPolicies: scope.reconcileSessionPolicies, log: scope.log
    })({ req, url })) return true;

    // ── 配置热重载（手动：从文件重新读入内存，等价于监听到的文件变更）──
    // 给「只改了 config.json 文件、忘了走 API」的兜底入口；也可用于验证热重载逻辑。
  return false;
}

export const adminDispatchers = [dispatchTraeAndAccounts, dispatchButlerRoutes, dispatchConsoleAdminAndRuntime, dispatchSlangRoutes, dispatchSessionAndWhitelist];
