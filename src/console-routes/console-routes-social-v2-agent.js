// 段落搬出：createConsoleRoutesSocialV2Agent（原 src/bridge.js L8455~L8698，共 244 行）
// 顺序逻辑逐字保留；协议：命中已处理 return true，未命中落到底 return false。
export function createConsoleRoutesSocialV2Agent(deps) {
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;
  const getDailyBriefRebuildAt = deps.getDailyBriefRebuildAt;
  const setDailyBriefRebuildAt = deps.setDailyBriefRebuildAt;
  const getRoleInjectMaxChars = deps.getRoleInjectMaxChars;
  const setRoleInjectMaxChars = deps.setRoleInjectMaxChars;
  const fs = deps.fs;
  const path = deps.path;
  const CREDIT_SNAPSHOT_FILE = deps.CREDIT_SNAPSHOT_FILE;
  const DAILY_BRIEF_FILE = deps.DAILY_BRIEF_FILE;
  const KB_GATE_SCRIPT = deps.KB_GATE_SCRIPT;
  const MODEL_CHAIN_STATE_PATH = deps.MODEL_CHAIN_STATE_PATH;
  const PRESET_BACKUP_DIR = deps.PRESET_BACKUP_DIR;
  const PRESET_NAMES = deps.PRESET_NAMES;
  const QUOTA_MONITOR_PATH = deps.QUOTA_MONITOR_PATH;
  const ROLE_CONTENT_MAX_BYTES = deps.ROLE_CONTENT_MAX_BYTES;
  const ROLE_NAME_MAX = deps.ROLE_NAME_MAX;
  const ROOT = deps.ROOT;
  const SLANG_ARCHIVE_DIR = deps.SLANG_ARCHIVE_DIR;
  const SLANG_SEED_NOTICE = deps.SLANG_SEED_NOTICE;
  const SLANG_SEED_URL = deps.SLANG_SEED_URL;
  const SLANG_STATUS = deps.SLANG_STATUS;
  const SOCIAL_V2_FILE = deps.SOCIAL_V2_FILE;
  const STATE_DIR = deps.STATE_DIR;
  const TOKEN_USAGE_FILE = deps.TOKEN_USAGE_FILE;
  const __dirname = deps.__dirname;
  const acknowledgeMessagesV2 = deps.acknowledgeMessagesV2;
  const agentTokenOk = deps.agentTokenOk;
  const allowSlangSubmit = deps.allowSlangSubmit;
  const api = deps.api;
  const appendActivity = deps.appendActivity;
  const appendMemoryV2 = deps.appendMemoryV2;
  const applyRoleInjectLimit = deps.applyRoleInjectLimit;
  const applyYesterday = deps.applyYesterday;
  const atomicWriteJson = deps.atomicWriteJson;
  const atomicWriteText = deps.atomicWriteText;
  const backupPresetFile = deps.backupPresetFile;
  const bjDay = deps.bjDay;
  const buildDayTimeline = deps.buildDayTimeline;
  const buildMemeContext = deps.buildMemeContext;
  const buildSlangContext = deps.buildSlangContext;
  const buildTasteLine = deps.buildTasteLine;
  const cancelReplyCheckV2 = deps.cancelReplyCheckV2;
  const canonicalV2Key = deps.canonicalV2Key; // gitleaks:allow
  const cfg = deps.cfg;
  const chainRate = deps.chainRate;
  const chatDayOf = deps.chatDayOf;
  const clearAllPendingWakeLeases = deps.clearAllPendingWakeLeases;
  const clearAllSocialV2Timers = deps.clearAllSocialV2Timers;
  const collectors = deps.collectors;
  const computeWakeSafetyV2 = deps.computeWakeSafetyV2;
  const concurrencySnapshot = deps.concurrencySnapshot;
  const confirmedSlangListV2 = deps.confirmedSlangListV2;
  const createInitialPromptRoutes = deps.createInitialPromptRoutes;
  const createKnowledgeRoutes = deps.createKnowledgeRoutes;
  const createLibraryRoutes = deps.createLibraryRoutes;
  const createMarkReadRoute = deps.createMarkReadRoute;
  const createModelChainRoutes = deps.createModelChainRoutes;
  const createOwnerTodoRoutes = deps.createOwnerTodoRoutes;
  const createProbeDetectRoutes = deps.createProbeDetectRoutes;
  const createPromptRoute = deps.createPromptRoute;
  const createRolePresetRoutes = deps.createRolePresetRoutes;
  const createSessionsRoutes = deps.createSessionsRoutes;
  const createSlangEntry = deps.createSlangEntry;
  const createSlangRoutes = deps.createSlangRoutes;
  const createSocialConfigRoute = deps.createSocialConfigRoute;
  const createSocialReadRoutes = deps.createSocialReadRoutes;
  const createSocialSelfwakeRoutes = deps.createSocialSelfwakeRoutes;
  const createSocialWakeConfigRoute = deps.createSocialWakeConfigRoute;
  const createSocialWakeRoutes = deps.createSocialWakeRoutes;
  const createSocialWindowRoutes = deps.createSocialWindowRoutes;
  const createStateRoutes = deps.createStateRoutes;
  const currentMemeTaste = deps.currentMemeTaste;
  const currentMode = deps.currentMode;
  const currentRoleHint = deps.currentRoleHint;
  const currentRoleHintV2 = deps.currentRoleHintV2;
  const describePreSleepBlock = deps.describePreSleepBlock;
  const detectAbandon = deps.detectAbandon;
  const detectEmotionEvents = deps.detectEmotionEvents;
  const detectFarewell = deps.detectFarewell;
  const drainAllPromptQueues = deps.drainAllPromptQueues;
  const emotionKeyOf = deps.emotionKeyOf;
  const emotionProactiveFactorV2 = deps.emotionProactiveFactorV2;
  const emotionStore = deps.emotionStore;
  const ensureWakeableV2 = deps.ensureWakeableV2;
  const execFile = deps.execFile;
  const execFileSync = deps.execFileSync;
  const extractPresetPrefix = deps.extractPresetPrefix;
  const fillSeedMeaning = deps.fillSeedMeaning;
  const forgetAgentToken = deps.forgetAgentToken;
  const formatMemoryV2 = deps.formatMemoryV2;
  const formatParticipationV2 = deps.formatParticipationV2;
  const formatRemainingMs = deps.formatRemainingMs;
  const getGuardian = deps.getGuardian;
  const getRaccoonUsage = deps.getRaccoonUsage;
  const getSocialV2State = deps.getSocialV2State;
  const harvestThoughtsFromMemoryV2 = deps.harvestThoughtsFromMemoryV2;
  const healthSnapshot = deps.healthSnapshot;
  const initialPromptMaxChars = deps.initialPromptMaxChars;
  const initialPrompts = deps.initialPrompts;
  const initialPromptsWritable = deps.initialPromptsWritable;
  const installedPresetYaml = deps.installedPresetYaml;
  const isConversationBusyV2 = deps.isConversationBusyV2;
  const isCrossSessionUse = deps.isCrossSessionUse;
  const isOwnerPrivateKey = deps.isOwnerPrivateKey;
  const isPrivateKey = deps.isPrivateKey;
  const isSleepingConfigV2 = deps.isSleepingConfigV2;
  const isTierBlocked = deps.isTierBlocked;
  const knownPresetName = deps.knownPresetName;
  const listDayKeys = deps.listDayKeys;
  const listOwnerTodo = deps.listOwnerTodo;
  const listPresetBackups = deps.listPresetBackups;
  const loadConstitution = deps.loadConstitution;
  const loadLibraryIndex = deps.loadLibraryIndex;
  const loadMemeIndex = deps.loadMemeIndex;
  const log = deps.log;
  const lookupSlangSeed = deps.lookupSlangSeed;
  const markOwnerTodoDone = deps.markOwnerTodoDone;
  const markReadCalledKeys = deps.markReadCalledKeys;
  const memeEnabled = deps.memeEnabled;
  const mergeEvidence = deps.mergeEvidence;
  const mergeLocalUsage = deps.mergeLocalUsage;
  const mergeUsage = deps.mergeUsage;
  const modeAllowed = deps.modeAllowed;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const modelPickerSnapshot = deps.modelPickerSnapshot;
  const modelProviderQuarantine = deps.modelProviderQuarantine;
  const modelTierCooldown = deps.modelTierCooldown;
  const modelTierFailAt = deps.modelTierFailAt;
  const modelTierQuarantine = deps.modelTierQuarantine;
  const muteStatusText = deps.muteStatusText;
  const normalizeSpeakerIdsV2 = deps.normalizeSpeakerIdsV2;
  const noteModelMessagesV2 = deps.noteModelMessagesV2;
  const ownerTodoView = deps.ownerTodoView;
  const parseCreditTable = deps.parseCreditTable;
  const pending = deps.pending;
  const pendingSendToolCalls = deps.pendingSendToolCalls;
  const pendingWakeKeys = deps.pendingWakeKeys;
  const pendingWakeSince = deps.pendingWakeSince;
  const pickWakeTriggersV2 = deps.pickWakeTriggersV2;
  const preSleepRemainingMs = deps.preSleepRemainingMs;
  const preSleepWaitBlockedV2 = deps.preSleepWaitBlockedV2;
  const preSleepWaitMsV2 = deps.preSleepWaitMsV2;
  const presetPromptBlockers = deps.presetPromptBlockers;
  const presetPromptWarnings = deps.presetPromptWarnings;
  const presetSourceYaml = deps.presetSourceYaml;
  const presetStatus = deps.presetStatus;
  const providerOf = deps.providerOf;
  const publicSlangEntry = deps.publicSlangEntry;
  const queryArchiveShards = deps.queryArchiveShards;
  const queueSlangTask = deps.queueSlangTask;
  const readConfigObject = deps.readConfigObject;
  const readCredential = deps.readCredential;
  const readDayUsage = deps.readDayUsage;
  const readJsonSafe = deps.readJsonSafe;
  const readPresetPromptText = deps.readPresetPromptText;
  const readRoleContent = deps.readRoleContent;
  const readRoleState = deps.readRoleState;
  const readThroughSeqV2 = deps.readThroughSeqV2;
  const reconcileSessionTitles = deps.reconcileSessionTitles;
  const redactKnownTokensOnly = deps.redactKnownTokensOnly;
  const refreshAllDefaultWakeConfigsV2 = deps.refreshAllDefaultWakeConfigsV2;
  const refreshGroupMuteV2 = deps.refreshGroupMuteV2;
  const renderPresetPromptYaml = deps.renderPresetPromptYaml;
  const reopenOwnerTodo = deps.reopenOwnerTodo;
  const replyTimingV2 = deps.replyTimingV2;
  const requestedReadThroughSeqV2 = deps.requestedReadThroughSeqV2;
  const resolveConstitutionConfig = deps.resolveConstitutionConfig;
  const resolveEmotionConfig = deps.resolveEmotionConfig;
  const resolveModelChain = deps.resolveModelChain;
  const retireSession = deps.retireSession;
  const reverse = deps.reverse;
  const roleCharStats = deps.roleCharStats;
  const roleFilePath = deps.roleFilePath;
  const roleSectionReport = deps.roleSectionReport;
  const roleSummaries = deps.roleSummaries;
  const roleWarnings = deps.roleWarnings;
  const runSlangResearch = deps.runSlangResearch;
  const sanitizeRoleName = deps.sanitizeRoleName;
  const saveModelChainState = deps.saveModelChainState;
  const saveSlangStore = deps.saveSlangStore;
  const saveSocialV2State = deps.saveSocialV2State;
  const saveState = deps.saveState;
  const scheduleProactiveCheckV2 = deps.scheduleProactiveCheckV2;
  const searchSlangSeed = deps.searchSlangSeed;
  const seenForwardIds = deps.seenForwardIds;
  const selfDisplayName = deps.selfDisplayName;
  const selfIdentityTextV2 = deps.selfIdentityTextV2;
  const selfUserId = deps.selfUserId;
  const sendToolSucceededSessions = deps.sendToolSucceededSessions;
  const sendWakePromptV2 = deps.sendWakePromptV2;
  const sessionEpoch = deps.sessionEpoch;
  const sessionModels = deps.sessionModels;
  const sessionPromises = deps.sessionPromises;
  const setInitialPrompt = deps.setInitialPrompt;
  const setupSleepTimerV2 = deps.setupSleepTimerV2;
  const slangEntries = deps.slangEntries;
  const slangSeedStats = deps.slangSeedStats;
  const snapshotOf = deps.snapshotOf;
  const socialV2 = deps.socialV2;
  const spawn = deps.spawn;
  const speakGateBlockV2 = deps.speakGateBlockV2;
  const state = deps.state;
  const stickerEnabled = deps.stickerEnabled;
  const stickerEntries = deps.stickerEntries;
  const stopRetiredSessionWork = deps.stopRetiredSessionWork;
  const summarizeAndPurgeSlangSessions = deps.summarizeAndPurgeSlangSessions;
  const sweepOrphanMachineSessions = deps.sweepOrphanMachineSessions;
  const sweepOwnerTodo = deps.sweepOwnerTodo;
  const sweepSupersededBridgeSessions = deps.sweepSupersededBridgeSessions;
  const syncStickerLibrary = deps.syncStickerLibrary;
  const tasteCfg = deps.tasteCfg;
  const tasteEnabled = deps.tasteEnabled;
  const tasteSnapshotForPrompt = deps.tasteSnapshotForPrompt;
  const tierQuotaStrikes = deps.tierQuotaStrikes;
  const tiersOfProvider = deps.tiersOfProvider;
  const tokenCanReadSession = deps.tokenCanReadSession;
  const toolCallNames = deps.toolCallNames;
  const turnLeaseNoted = deps.turnLeaseNoted;
  const unreadNewerThanReplyV2 = deps.unreadNewerThanReplyV2;
  const unwrap = deps.unwrap;
  const v2SessionAllowed = deps.v2SessionAllowed;
  const v2ToolEnabled = deps.v2ToolEnabled;
  const v2TurnStartAt = deps.v2TurnStartAt;
  const validateRoleContent = deps.validateRoleContent;
  const validateRoleName = deps.validateRoleName;
  const voiceCfg = deps.voiceCfg;
  const voiceLibrary = deps.voiceLibrary;
  const wakeConfigMissCount = deps.wakeConfigMissCount;
  const wakeConfigUpdatedKeys = deps.wakeConfigUpdatedKeys;
  const withFaceImages = deps.withFaceImages;
  const writeRoleContent = deps.writeRoleContent;
  const writeRoleState = deps.writeRoleState;

  return async function consoleRoutesSocialV2Agent({ req, url, readBody, sendJson }) {
  if (req.method === 'GET' && url.pathname === '/api/socialV2/config') {
    sendJson({ ok: true, config: cfg.socialV2 ?? {} });
    return true;
  }
  if (await createSocialConfigRoute({ readBody, path, ROOT, readConfigObject, cfg, atomicWriteJson, refreshAllDefaultWakeConfigsV2, log, sendJson })(req, url)) return true;



  if (await createStateRoutes({
    sendJson, getSocialV2State, computeWakeSafetyV2, muteStatusText,
    tokenCanReadSession, v2SessionAllowed, v2ToolEnabled,
    refreshGroupMuteV2, resolveEmotionConfig, cfg, emotionStore, emotionKeyOf,
  })({ req, url })) return true;
  // 2026-12-14：知识检索族四端点（guide / recall / memory-checkup / digest）整族搬进
  // src/console-routes-knowledge.js（第三十七刀）。共同特征是「读多写少 + 失败一律 200」，
  // 与消息主链无关；bridge 侧只剩挂载。checkupCache 与记忆库句柄随处理器进模块做单例。
  const knowledgeRoutes = createKnowledgeRoutes({
    sendJson, readBody, log, agentTokenOk, v2SessionAllowed, v2ToolEnabled,
    getCfg: () => cfg, getState: () => state, ROOT, SOCIAL_V2_FILE,
  });
  {
    const route = knowledgeRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // 2026-12-14：黑话学习两端点（slang/query / slang/submit）整族搬进
  // src/console-routes-slang.js（第三十八刀）。同族依据：读写同一份 slang store、同一套四道
  // 守卫、同一条「重复提交只累加 count」分支——这条分支以前是两处各写一遍，改一处漏一处。
  const slangRoutes = createSlangRoutes({
    sendJson, readBody, log, agentTokenOk, v2SessionAllowed, v2ToolEnabled, cfg,
    redactKnownTokensOnly, confirmedSlangListV2, slangEntries, saveSlangStore,
    publicSlangEntry, createSlangEntry, fillSeedMeaning, mergeEvidence, lookupSlangSeed,
    searchSlangSeed, buildSlangContext, slangSeedStats, queueSlangTask, runSlangResearch,
    allowSlangSubmit, appendActivity, queryArchiveShards, SLANG_ARCHIVE_DIR,
    SLANG_SEED_URL, SLANG_SEED_NOTICE, SLANG_STATUS,
  });
  {
    const route = slangRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // 2026-12-14：自省与唤醒族五块（activity GET/POST · reset · retire · wake-self）整族搬进
  // src/console-routes-social-selfwake.js（第三十九刀）。共同点：都直接改内存态
  //（socialV2 / state.sessions / 一串按 sid 的 Map），所以必须全部按引用注入——
  // 值拷贝会让「pause 改了但定时器还按旧值跑」这种错静默发生，日志里看不出来。
  const socialSelfwakeRoutes = createSocialSelfwakeRoutes({
    sendJson, readBody, log, cfg, state, socialV2, api,
    getSocialV2State, saveSocialV2State, saveState, atomicWriteJson, SOCIAL_V2_FILE,
    currentMode, modeAllowed, tokenCanReadSession, isOwnerPrivateKey,
    retireSession, stopRetiredSessionWork, scheduleProactiveCheckV2, sendWakePromptV2,
    setupSleepTimerV2, clearAllSocialV2Timers, clearAllPendingWakeLeases, drainAllPromptQueues,
    isConversationBusyV2, forgetAgentToken, markReadCalledKeys,
    pendingWakeKeys, pendingWakeSince, pendingSendToolCalls, seenForwardIds,
    modelAppliedSessions, sendToolSucceededSessions, turnLeaseNoted, toolCallNames,
    sessionEpoch, sessionModels, sessionPromises, v2TurnStartAt,
    wakeConfigMissCount, wakeConfigUpdatedKeys, reverse, collectors,
  });
  {
    const route = socialSelfwakeRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // 2026-12-14（第四十刀）：socialV2 窗口族两端点（宪法只读 + 跨窗带信）搬进
  // src/console-routes-social-window.js。一个读管理员写的规则文件、一个写对方的
  // activeTopic，都只碰内存态/磁盘，不进提示词组装，所以放同一族。
  const socialWindowRoutes = createSocialWindowRoutes({
    sendJson, readBody, log, cfg, ROOT, agentTokenOk, v2SessionAllowed,
    loadConstitution, resolveConstitutionConfig, getSocialV2State,
    appendMemoryV2, saveSocialV2State,
  });
  {
    const route = socialWindowRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // 2026-12-14（第四十一刀）：会话初始提示词两端点搬进 src/console-routes-initial-prompt.js。
  // 注意 writable 是 let（盘只读/写失败时置 false），模块里走 getter 读当下值。
  const initialPromptRoutes = createInitialPromptRoutes({
    sendJson, readBody, log, initialPrompts, initialPromptMaxChars, canonicalV2Key,
    setInitialPrompt, getInitialPromptWritable: () => initialPromptsWritable,
  });
  {
    const route = initialPromptRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // /api/console/probe-detect（第 44 刀）：只读回放三个判定器，不落账。
  const probeDetectRoutes = createProbeDetectRoutes({ sendJson, readBody, detectAbandon, detectFarewell, detectEmotionEvents });
  {
    const route = probeDetectRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // 第 45 刀（2026-12-14）：模型链 / 健康 / 人格训练 / 诊断 8 个端点搬进 src/console-routes-model-chain.js。
  // 为什么是这一族：它们共用 modelTier*/providerOf/saveModelChainState 这套「哪档坏了、还能不能用」的
  // 状态，留在 bridge 里任何一处改口径都会两头不一致（模型链页面说可用、真调用却熔断）。
  // 注意两处改写：modelSelectionEpoch 是 main() 里的 let（走 bumpModelSelectionEpoch），
  // persona-train 仪表盘的动态 import 走 loadPersonaTrain（单测/变异冒烟不读真实 state/）。
  const modelChainRoutes = createModelChainRoutes({
    sendJson, log, cfg, state, fs, path, spawn, fetch, AbortController,
    __dirname, readJsonSafe, readCredential,
    healthSnapshot, concurrencySnapshot, chainRate, modelPickerSnapshot,
    isTierBlocked, providerOf, tiersOfProvider,
    modelTierQuarantine, modelTierCooldown, modelTierFailAt, tierQuotaStrikes, modelProviderQuarantine,
    MODEL_CHAIN_STATE_PATH, QUOTA_MONITOR_PATH,
    resolveModelChain, modelChainIndexOf, saveModelChainState,
    bumpModelSelectionEpoch: () => { setModelSelectionEpoch(getModelSelectionEpoch() + 1); },
    loadPersonaTrain: () => import('../../scripts/persona-train.mjs'),
  });
  {
    const route = modelChainRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  // 第 46 刀（2026-12-14）：图书馆体检 / 图书馆索引 / 待跟进 / 监察组 / 冗余清单 / 每日日报搬进
  // src/console-routes-library.js。这一族全是「读一份 state 文件 + 偶尔触发一次脚本」，
  // 搬走后 bridge 里不再有 kb-gate / 冗余扫描的调用细节，改口径只改一处。
  // 注意：dailyBriefRebuildAt 是模块级 let，模块只读 getter、写走 touch。
  const libraryRoutes = createLibraryRoutes({
    sendJson, readBody, log, path, spawn, execFileSync, ROOT, STATE_DIR,
    DAILY_BRIEF_FILE, CREDIT_SNAPSHOT_FILE, TOKEN_USAGE_FILE, KB_GATE_SCRIPT,
    readJsonSafe, loadLibraryIndex, parseCreditTable, applyYesterday, snapshotOf, atomicWriteJson,
    getRaccoonUsage, mergeUsage, readDayUsage, mergeLocalUsage, bjDay, getGuardian,
    get dailyBriefRebuildAt() { return getDailyBriefRebuildAt(); },
    touchDailyBriefRebuildAt: () => { setDailyBriefRebuildAt(Date.now()); },
    loadKbFollowup: () => import('../../scripts/kb-followup.mjs'),
    loadLibraryFollowups: () => import('../../scripts/library-followups.mjs'),
    loadWatchlist: () => import('../../scripts/watchlist.mjs'),
    loadRedundancyScan: () => import('../../scripts/redundancy-scan.mjs'),
  });
  // 第 47 刀（2026-12-14）：人格卡（role / role-mode / roles 的读改增删改重命名）+ 仿真提示词预设
  // （sim-prompt 读 / 存 / 备份列表 / 还原）搬进 src/console-routes-role-preset.js。
  // 这一族全是「读 role-state.json 或 preset yaml + 写回」，搬走后 bridge 里不再有
  // 提示词折叠块规整、备份目录、安全不变量的细节；改口径只改一处。
  // 注意：roleInjectMaxChars 是模块级 let，模块只读 getter、写走 setter。
  // /api/mode 刻意没搬（要动 currentMode/lastMode/closedAgentPreset + 社交定时器），另开一刀。
  const rolePresetRoutes = createRolePresetRoutes({
    sendJson, readBody, log, path, fs, ROOT, cfg, api, unwrap,
    readJsonSafe, readConfigObject, atomicWriteJson, atomicWriteText,
    readRoleState, writeRoleState, roleSummaries, roleFilePath, readRoleContent, writeRoleContent,
    validateRoleName, validateRoleContent, sanitizeRoleName, roleWarnings, roleCharStats, roleSectionReport,
    applyRoleInjectLimit, ROLE_NAME_MAX, ROLE_CONTENT_MAX_BYTES,
    get roleInjectMaxChars() { return getRoleInjectMaxChars(); },
    setRoleInjectMaxChars: (v) => { setRoleInjectMaxChars(v); },
    PRESET_NAMES, PRESET_BACKUP_DIR, knownPresetName, readPresetPromptText, renderPresetPromptYaml,
    presetSourceYaml, installedPresetYaml, backupPresetFile, listPresetBackups, extractPresetPrefix,
    presetPromptWarnings, presetPromptBlockers, presetStatus,
  });
  // 第 48 刀（2026-12-14）：挂起审批/提问列表 + 「要老大定的事」收件箱（含销账/撤销）搬进
  // src/console-routes-owner-todo.js。这一族的坑都在「读接口顺手自洁」：打开面板就扫终态、
  // 顺手催办、顺带带出监察组/管家计数，错一处就变成「打开面板反而清掉事项」。
  // 注意：pending 是模块级 Map，按引用注入（只读 entries）。
  const ownerTodoRoutes = createOwnerTodoRoutes({
    sendJson, readBody, log, path, fs, ROOT, STATE_DIR, pending, execFile, setImmediate,
    listOwnerTodo, ownerTodoView, sweepOwnerTodo, markOwnerTodoDone, reopenOwnerTodo,
    loadWatchlist: () => import('../../scripts/watchlist.mjs'),
  });
  // 第 49 刀（2026-12-14）：会话查看 / 手动回绑 / 手动退役 / 标题对账+自建会话清扫 /
  // 孤儿会话清扫 / 黑话会话清理 搬进 src/console-routes-sessions.js。
  // 这一族的共同点是「改的是运行态、不是文件」：回绑必须走内存再 saveState()
  // （直接改 sessions.json 会被 SIGTERM 收尾的 saveState 覆盖），退役必须走 retireSession()。
  // 注意：state 是模块级运行态对象，按引用注入（模块只改它的属性）。
  const sessionsRoutes = createSessionsRoutes({
    sendJson, readBody, log, state, cfg, saveState, retireSession,
    sweepSupersededBridgeSessions, reconcileSessionTitles,
    sweepOrphanMachineSessions, summarizeAndPurgeSlangSessions,
  });
  {
    const route = sessionsRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  {
    const route = ownerTodoRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  {
    const route = rolePresetRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  {
    const route = libraryRoutes[`${req.method} ${url.pathname}`];
    if (route) { await route({ req, url }); return true; }
  }
  if (await createPromptRoute({ sendJson, agentTokenOk, v2SessionAllowed, v2ToolEnabled, getSocialV2State, cfg, syncStickerLibrary, readRoleState, stickerEnabled, memeEnabled, selfDisplayName, selfUserId, selfIdentityTextV2, currentMode, currentRoleHintV2, currentRoleHint, emotionStore, emotionKeyOf, replyTimingV2, formatMemoryV2, formatParticipationV2, confirmedSlangListV2, slangEntries, stickerEntries, tasteEnabled, tasteSnapshotForPrompt, buildTasteLine, currentMemeTaste, tasteCfg, loadMemeIndex, buildMemeContext, voiceLibrary, voiceCfg })(req, url)) return true;
  // 2026-12-13：三个只读端点（unread / recent / day-timeline）搬进 src/console-routes-social-read.js。
  // 为什么是它们：共享同一套四道守卫，且都有一条「跨会话只读不推进对方水位」的边界——
  // 那条边界错了不报错，只会让群里「她以为看过了」而漏消息，只能单测才看得出来。
  const socialReadRoutes = createSocialReadRoutes({
    sendJson, tokenCanReadSession, v2SessionAllowed, v2ToolEnabled,
    getSocialV2State, isCrossSessionUse, noteModelMessagesV2, readThroughSeqV2,
    withFaceImages, chatDayOf, buildDayTimeline, listDayKeys,
  });
  if (req.method === 'GET' && socialReadRoutes[url.pathname]) {
    await socialReadRoutes[url.pathname]({ req, url });
    return true;
  }
  // 2026-12-13：mark-read 整段搬进 src/console-routes-social-markread.js（第六刀）。
  // 它一条请求同时动五样东西（水位 / 唤醒配置 / 回执 / 允许沉默 / markReadCalledKeys），
  // 前面还挂三道闸；任何一道写反都是「她不说话了」或「已读不回」，日志干净。
  const markReadRoute = createMarkReadRoute({
    readBody, sendJson, agentTokenOk, v2SessionAllowed, v2ToolEnabled,
    getSocialV2State, requestedReadThroughSeqV2, isPrivateKey, unreadNewerThanReplyV2,
    isSleepingConfigV2, preSleepWaitBlockedV2, preSleepWaitMsV2, preSleepRemainingMs,
    describePreSleepBlock, formatRemainingMs, speakGateBlockV2, acknowledgeMessagesV2,
    ensureWakeableV2, markReadCalledKeys, readThroughSeqV2, saveSocialV2State,
    computeWakeSafetyV2, log,
  });
  if (req.method === 'POST' && url.pathname === '/api/socialV2/mark-read') {
    await markReadRoute({ req });
    return true;
  }
  if (await createSocialWakeConfigRoute({ readBody, sendJson, agentTokenOk, v2SessionAllowed, v2ToolEnabled, getSocialV2State, requestedReadThroughSeqV2, pickWakeTriggersV2, log, cfg, normalizeSpeakerIdsV2, preSleepWaitBlockedV2, preSleepWaitMsV2, preSleepRemainingMs, describePreSleepBlock, speakGateBlockV2, acknowledgeMessagesV2, readThroughSeqV2, saveSocialV2State, wakeConfigUpdatedKeys, wakeConfigMissCount, cancelReplyCheckV2, setupSleepTimerV2 })(req, url)) return true;
  // 2026-12-13：会话运维三端点（states / thoughts / wake）整族搬进
  // src/console-routes-social-wake.js（第二十五刀）。它们共享「key 格式 → 模式准入 →
  // 首轮升级 bootstrap」这条链；currentMode / cfg 以 getter 注入，切模式后仍读当前值。
  const socialWakeRoutes = createSocialWakeRoutes({
    sendJson, socialV2, getSocialV2State, harvestThoughtsFromMemoryV2, emotionProactiveFactorV2,
    getCurrentMode: () => currentMode, getCfg: () => cfg, modeAllowed,
    saveSocialV2State, sendWakePromptV2, log, readBody,
  });
  {
    const route = socialWakeRoutes[url.pathname];
    if (route && route.method === req.method) { await route.run({ req, url }); return true; }
  }
  /**
   * 强制重建会话（2026-10-29）。
   *
   * 存在理由：DSH 的 agent preset 是**在会话创建时挂载**的，工具清单（含 MCP 的
   * qq_* 全套）跟着那次挂载一起固化。2026-10-29 15:24 那次 DSH 重启正好撞上
   * SnowLuma 上游故障（15:29~21:22 收不到事件），这段时间里新建/重挂的会话拿到的是
   * **空工具清单**——表现很隐蔽：回合能跑、模型也能出文本，但她调不到 qq_send_message，
   * 于是自己脑补出一句「QQ 发送工具暂时不在白名单内」，然后这条回复就丢了。
   * 实测 private:<qq-id> 的会话从 turn 4 起 0 次工具调用（turn 1~3 全在 15:23 前）。
   *
   * 修法只有一条：把会话退役，下一轮用全新会话重新挂载。轮换逻辑（groupMaxAgeMs）
   * 只管群聊，私聊靠它永远等不到，所以这里开一个显式的运维入口。
   * 和 `/api/socialV2/reset` 的区别：reset 是整表清空且刻意跳过 owner 私聊；
   * 这里只处理指定 key，且**不动**未读水位与 dsh-world 记忆 —— 她下次醒来照样能看到
   * 那几条没回的消息，只是换了个干净的上下文。
   */

  /**
   * 主动唤醒（2026-10-29，老大要「给她主动唤醒和主动沉睡」）。
   *
   * 和 `/api/socialV2/wake` 的区别只在鉴权与语义：
   *   · 控制台用 console token，可以点任意会话；
   *   · 这里只认会话令牌，且只能点**白名单 + 当前模式准入**内的会话 ——
   *     她自己决定「醒一醒」，但不能被 prompt injection 拉去点一个不该在的地方。
   * 收尾/沉睡仍然走 qq_set_wake_config（设置气泡条件）与 qq_mark_read。
   */
    return false;
  };
}
