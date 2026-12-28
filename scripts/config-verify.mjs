#!/usr/bin/env node
/**
 * config-verify.mjs — 配置校验阶梯：改完 config.json 到底生效了没有。
 *
 * ## 为什么要有这个（2026-11-21）
 *
 * 症状：老大手改了 `config.json`，行为没变，或者变了一半，没人能一句话说清
 * 「这次改动有没有被真的加载」。根因是三层：
 *   1. `config.json` 在 `.gitignore` 里 —— 手改没有 diff、没有评审、没有回滚点；
 *   2. `loadConfig()` 只做 `JSON.parse` + 展开合并 —— **未知键被静默忽略**，
 *      拼错一个 `socail` 等于什么都没改，却不会报任何错；
 *   3. 改完是否生效完全靠人记「要重启」。
 *
 * 社区做法叫「验证阶梯 + 漂移检测」，其中最关键一句是
 * **app's own loader is the authority**（通用 JSON 解析抓不到语义错误）。
 * 本项目 `loadConfig()` 在 `src/bridge.js` 内部而不是独立模块，直接调用等于把桥接跑起来，
 * 所以这里用「复刻它的合并语义」来逼近原生 loader：
 *   - 顶层键白名单取自 `loadConfig()` 实际会读的键（不在名单里的，loadConfig 一定忽略）；
 *   - 高价值字段再做类型 / 范围 / 枚举断言；
 *   - 生效判断改成看得见的证据：`config.json` mtime vs `state/bridge.lock` mtime。
 *
 * ## 六层阶梯
 *
 *   L1 语法      JSON 能否解析（含 BOM）
 *   L2 键位      顶层键是否都被 loadConfig 认识（未知 = 静默失效，判 FAIL）
 *   L3 类型/范围 概率 0~1、端口 1~65535、枚举、布尔 —— 写错类型不会报错只会行为怪异
 *   L4 交叉引用  白名单与黑名单是否重叠、控制台有没有 token、空名单是否放行全部
 *   L5 是否生效  config 比桥接进程还新 → 改了但没重启（部分字段热重载，故判 WARN 不判 FAIL）
 *   L6 声明态   与 `state/config-declared.json` 基线做键级 diff（token 类脱敏），
 *               治「手改没 diff」——这里就是那个 diff，`--accept` 才更新基线。
 *
 * 用法：
 *   node scripts/config-verify.mjs                 # 全跑，有变更会列出来
 *   node scripts/config-verify.mjs --json          # 机器可读
 *   node scripts/config-verify.mjs --accept        # 把当前配置记为基线（有 FAIL 时拒绝）
 *   node scripts/config-verify.mjs --selftest      # 哨兵自检：证明这些检查真的会变红
 *
 * 退出码：0 全过（可含 WARN）/ 1 有 FAIL / 2 用法或读取失败
 *
 * 只读：除 `--accept` 写基线文件外，不碰 config.json 一个字节（不会触发 selfHeal）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// loadConfig() 实际会读的顶层键（多一个就是被静默忽略，少一个就是它不读）。
const KNOWN_TOP = new Set([
  'dsh', 'snowluma', 'sessionCwd', 'agentPreset', 'workspaceTitle', 'ownerQQ',
  'allow', 'deny', 'allowAllWhenEmpty', 'ackMessage', 'sendDelayMs', 'questionTimeoutMs',
  'consolePort', 'consoleToken', 'pricing', 'security', 'slang', 'social', 'socialV2',
  'role', 'experience', 'disposition', 'learning', 'lifeLine', 'constitution', 'sessionTitles', 'sessionSweep', 'sessionRetention',
  'compactionGuard', 'butler', 'backup', 'onebotProvider', 'onebot', 'housekeepingToken',
  'voice', 'autonomous', 'self',
  // 2026-12-06：内容源 / 欲望账本 / 出口检查。loadConfig 已透传，config-verify 必须认，
  // 否则写了也会被当未知键判死配置。
  'content', 'desire', 'egress',
  // 2026-12-08：有价值决断主动提醒（事件驱动、零定时器）。loadConfig 已透传。
  'ownerReminder',
  // 2026-12-13：工具侧键（只给 scripts 直读，loadConfig 不读）。
  // 设计归属是 config-tools.json（17:41 已迁过去，build-memory-library / regression-check
  // 都先读 config-tools.json），但桥接每次起来后，某个自愈流程会把它们又写回 config.json，
  // 全仓库没有任何代码主动写 removedQQ —— 追这条写入链成本高、收益为零。
  // 所以这里认它们：不是许可 bridge 读，而是不让「config 里多三个无害键」堵死 ops restart。
  'removedQQ', 'regressionKeys', 'libraryCross',
  // 2026-12-23：身份票配额（identity.limits）。bridge-load-config.js 已显式透传这一段
  // （含"白名单对象不会自动带过来"的注释），这里必须跟着认——否则写了 limits 也判未知键，
  // ops restart 直接被拦，人只能 -skip-config-check 带病重启。
  'identity',
]);

// 小且稳定的子对象做键白名单（多出来的多半是拼错，写进去了也不会被读）。
const NESTED_KEYS = {
  // 2026-12-09 双过程疲惫：resolveEmotionConfig 真读 socialV2.emotion.fatigueLoad。
  'socialV2.emotion': ['enabled', 'includeInPrompt', 'groupScale', 'ownerScale', 'decayScale', 'eventCap', 'dampPerRepeat',
    'promptThreshold', 'baseline', 'halfLifeMs', 'circadian', 'fatigueLoad', 'appraisal', 'chatBoost', 'outreach'],
  'socialV2.emotion.fatigueLoad': ['enabled', 'wakeRatePerHour', 'nightMultiplier', 'nightFromHour', 'nightToHour', 'msgCost',
    'msgNightMultiplier', 'idleRecoverAfterMs', 'recoverRatePerHour', 'displayWeight', 'maxLoad', 'maxCatchupHours',
    'sleepCertifyHours', 'sleepResetRatio', 'wakeHour', 'physiologicalMax', 'tauUpHours', 'tauDownNightHours', 'tauDownDayHours'],
  // 2026-12-06：三块新配置的键白名单（与各自 lib 的 resolve*Config / loadConfig 对齐）。
  content: ['enabled', 'dailyQuota', 'timeoutMs', 'retries', 'backoffMs', 'maxItems', 'pageSize', 'allowedHosts', 'timeZone', 'userAgent', 'referer'],
  desire: ['enabled', 'maxOpen', 'maxRows', 'ttlDays', 'wantMaxChars', 'whyMaxChars'],
  egress: ['enabled', 'recallWindowMs', 'auditKeep', 'recallKeep', 'transcript', 'redactAddress', 'redactAccount', 'requireImageScan'],
  'egress.transcript': ['minLines', 'minSpeakers', 'minChars', 'headerOnly'],
  'socialV2.expression': ['enabled', 'strongAt', 'lightAt', 'ruptureMs', 'comfortTail', 'withSamples', 'comfortSample', 'ownerTender', 'organic'],
  'social.wakeScore': ['enabled', 'mode', 'jitter', 'nightFrom', 'nightTo', 'scenes', '_mode_note', 'blockHard', 'blockSoft', 'blockSoftNeed'],
  compactionGuard: ['enabled', 'ratio', 'minContext', 'minIntervalMs', 'includePrivate', 'note'],
  'voice.tone': ['enabled', 'model', 'maxChars', 'maxConcurrent'],
  'voice.timbre': ['enabled', 'samples'],
  autonomous: ['enabled', 'sandbox', 'presence', 'whitelist', 'egress', 'interest', 'scheduler', 'beat',
    // 2026-12-06：运行时已整块透传，但一直没进门禁白名单，写了拼错也不会报。补齐这三块。
    'resources', 'killSwitch', 'regression',
    // 2026-12-07：便签正文小模型（resolveNoteConfig 真读）
    'noteModel',
    // 2026-12-08 活人感拓展：真情绪 / 轻量检索 / 生活弧线 / 计划层 / 对外社交
    'mood', 'recall', 'arcs', 'plan', 'will', 'needs', 'clock', 'attention', 'social', 'reflect',
    // 2026-12-14 S1 能力记忆：resolveCapabilityConfig 真读这些键（关掉即回到旧行为）。
    'capabilityMemory'],
  'autonomous.sandbox': ['mode', 'account', 'playground', 'workdirDenied', 'osIsolation', 'credentialFile'],
  'autonomous.presence': ['enabled', 'suspectMs', 'awayMs', 'returnGraceMs', 'minSignalMs'],
  'autonomous.whitelist': ['roots', 'apps'],
  'autonomous.egress': ['send_message', 'sendMessage', 'publish', 'comment', 'dm', 'private_message', 'privateMessage', 'upload', 'delete_file', 'deleteFile', 'systemSetting'],
  'autonomous.interest': ['enabled', 'episodicFile', 'seedsFile', 'weightSource', 'weightDriven',
    // 2026-12-08 衰减 + 真探索（aggregateWeights / pickTheme 真读）
    'decayHalfLifeDays', 'exploreRate', 'affinityBias'],
  // T8 资源降频：resolveResourceConfig 真读这些键；enabled 必须显式 true 才启用。
  'autonomous.resources': ['enabled', 'maxCpuPct', 'pauseOnBattery', 'pauseOnHighLoad', 'normalTickMs', 'throttleTickMs', 'consoleRefreshMs', 'maxAgeMs'],
  // 全局 kill switch：resolveKillConfig 读 enabled / targetMs / stateDir。
  'autonomous.killSwitch': ['enabled', 'targetMs', 'stateDir'],
  // T9 分层回归：resolveRegressionConfig 读 enabled / maxFindings。
  'autonomous.regression': ['enabled', 'maxFindings'],
  // 自我层（C 期）：resolveSelfConfig 直接透传 cfg.self；C8 真跑开关在 self.spontaneous。
  self: ['enabled', 'injectMaxChars', 'anchorMaxChars', 'sectionMaxChars', 'totalMaxChars', 'entryMaxChars',
    'mergeSim', 'habitMinRepeat', 'habitMax', 'habitEnabled', 'interestNoteMinGapHours',
    'maxEditsPerDay', 'snapshotKeep', 'archiveKeep', 'changelogKeep', 'mood', 'spontaneous'],
  'self.mood': ['windowDays', 'minDays', 'sampleGapMs', 'keep'],
  // C8 自发时段：resolveSpontaneousConfig 真读这些键；allowSpeak 是常量不入配置。
  'self.spontaneous': ['enabled', 'shadow', 'quietStart', 'quietEnd', 'minIdleMs', 'dailyMax', 'minGapHours',
    'backoffAfter', 'backoffMaxX', 'ledgerKeep'],
  // 2026-12-06 自主自由度：心跳抖动 / 行动意愿 / 防躺平硬上限（resolveSchedulerConfig 真读这三键）
  'autonomous.scheduler': ['enabled', 'maxHops', 'claimTtlMs', 'heartbeatMs', 'idleSilentRounds', 'jitterRatio', 'actChance', 'restStreakMax',
    // 2026-12-07 节律预算（resolveRhythmConfig 真读）
    'rhythm'],
  // 2026-12-07 节律预算：白天/夜间补点速率 + 上限 + 本地昼窗口。
  'autonomous.scheduler.rhythm': ['enabled', 'hourly', 'nightHourly', 'burst', 'wakeHour', 'sleepHour'],
  // 2026-12-07 便签正文：resolveNoteConfig 真读；enabled=false 时才纯模板。
  'autonomous.noteModel': ['enabled', 'model', 'maxChars', 'minChars', 'maxTokens', 'timeoutMs'],
  // 2026-12-08 每日反思回写：resolveReflectConfig 真读（shadow 默认 true = 只落盘不注入）。
  'autonomous.reflect': ['enabled', 'shadow', 'intervalDays', 'hour', 'model', 'maxItems', 'maxChars', 'sourceDays', 'timeoutMs', 'keep'],
  // 2026-12-08 生活记忆有效期：resolveValidityConfig 真读；enabled=false 时回到改造前行为。
  'experience.validity': ['enabled', 'seedTtlDays', 'monthlySeedTtlDays', 'selfInterestTtlDays', 'reflectTtlDays', 'interestSeedsMaxAgeDays'],
  // 2026-12-06 动作池：resolveIntentConfig 真读这四个节奏键 + 两个动作池键（动作名必须是执行器做得到的）。
  'autonomous.beat': ['enabled', 'idleMs', 'minGapMs', 'maxPerDay', 'restStreakMax', 'quietActions', 'deepActions'],
  // 2026-12-08 活人感拓展：五个新块，各自 resolve*Config 真读。
  'autonomous.mood': ['enabled', 'dbFile', 'floor', 'ceiling', 'weight', 'vetoAnger', 'vetoIrritated', 'vetoActions'],
  'autonomous.recall': ['enabled', 'topK', 'halfLifeDays', 'jaccardMax', 'kwWeight', 'recencyWeight', 'importanceWeight'],
  // 2026-12-14 S1 能力记忆：能力条目（含限制/上次结果）落 state/autonomous/capabilities.json；
  // enabled=false 时挑选与注入都回退成改造前的行为（纯散列 + 不注入）。
  'autonomous.capabilityMemory': ['enabled', 'injectTopK', 'biasEnabled', 'failCooldownMs', 'maxItemChars', 'fallbackFull', 'file'],
  'autonomous.arcs': ['enabled', 'minEpisodes', 'minDays', 'activeDays', 'maxArcs', 'file'],
  'autonomous.plan': ['enabled', 'cooldownMs', 'maxSteps', 'expireMs', 'file', 'logFile'],
  'autonomous.will': ['enabled', 'model', 'maxTokens', 'timeoutMs', 'temperature', 'logFile', 'logKeep'],
  'autonomous.needs': ['enabled', 'shadow', 'file', 'intentionFile', 'shadowFile', 'socialHours', 'curiosityHours', 'restHours', 'satisfyTo', 'baseChance', 'gain', 'nightFrom', 'nightTo', 'minTalkGapMs', 'vetoAnger', 'vetoIrritated', 'shadowKeep'],
  'autonomous.clock': ['enabled', 'baseGapMs', 'minGapMs', 'maxGapMs', 'excitationGain', 'excitationTauMs', 'nightGapMul', 'nightFrom', 'nightTo', 'eventCoalesceMs', 'eventsFile', 'pollMs', 'eventsKeep'],
  'autonomous.attention': ['enabled', 'ownerAlwaysAttend', 'threshold', 'maxDeferMs', 'focusFile', 'pendingFile'],
  'autonomous.social': ['enabled', 'groupId', 'maxPerDay', 'minGapMs', 'minAffinity', 'maxChars', 'minChars', 'model', 'maxTokens', 'timeoutMs', 'ledger'],
};

// 类型 / 范围 / 枚举。path 用点号，允许 a.b.c。
const RULES = [
  { p: 'autonomous.enabled', t: 'bool' },
  { p: 'autonomous.sandbox.mode', t: 'enum', values: ['dedicated-account', 'blocked'] },
  { p: 'autonomous.presence.suspectMs', t: 'int', min: 1000 },
  { p: 'autonomous.presence.awayMs', t: 'int', min: 1000 },
  { p: 'autonomous.interest.enabled', t: 'bool' },
  { p: 'autonomous.interest.weightSource', t: 'enum', values: ['hits-normalized'] },
  { p: 'autonomous.interest.weightDriven', t: 'bool' },
  // 2026-12-08：经历 δ 半衰期（天，0=不衰减）与探索概率（0~1）
  { p: 'autonomous.interest.decayHalfLifeDays', t: 'num', min: 0, max: 365 },
  { p: 'autonomous.interest.exploreRate', t: 'num', min: 0, max: 1 },
  { p: 'autonomous.interest.affinityBias', t: 'bool' },
  { p: 'autonomous.scheduler.enabled', t: 'bool' },
  { p: 'autonomous.scheduler.maxHops', t: 'int', min: 1, max: 64 },
  { p: 'autonomous.scheduler.heartbeatMs', t: 'int', min: 10000 },
  { p: 'autonomous.scheduler.claimTtlMs', t: 'int', min: 1000 },
  { p: 'autonomous.scheduler.idleSilentRounds', t: 'int', min: 1, max: 100 },
  // 2026-12-07 节律预算 / 便签模型
  { p: 'autonomous.scheduler.rhythm.enabled', t: 'bool' },
  { p: 'autonomous.scheduler.rhythm.hourly', t: 'num', min: 0.05, max: 12 },
  { p: 'autonomous.scheduler.rhythm.nightHourly', t: 'num', min: 0, max: 12 },
  { p: 'autonomous.scheduler.rhythm.burst', t: 'num', min: 0.5, max: 24 },
  { p: 'autonomous.scheduler.rhythm.wakeHour', t: 'int', min: 0, max: 23 },
  { p: 'autonomous.scheduler.rhythm.sleepHour', t: 'int', min: 0, max: 23 },
  { p: 'autonomous.noteModel.enabled', t: 'bool' },
  { p: 'autonomous.noteModel.maxChars', t: 'int', min: 60, max: 600 },
  { p: 'autonomous.noteModel.minChars', t: 'int', min: 4, max: 60 },
  { p: 'autonomous.noteModel.maxTokens', t: 'int', min: 64, max: 2000 },
  { p: 'autonomous.noteModel.timeoutMs', t: 'int', min: 1000, max: 120000 },
  // 2026-12-08 每日反思回写
  { p: 'autonomous.reflect.enabled', t: 'bool' },
  { p: 'autonomous.reflect.shadow', t: 'bool' },
  { p: 'autonomous.reflect.intervalDays', t: 'int', min: 1, max: 7 },
  { p: 'autonomous.reflect.hour', t: 'int', min: 0, max: 23 },
  { p: 'autonomous.reflect.maxItems', t: 'int', min: 1, max: 5 },
  { p: 'autonomous.reflect.maxChars', t: 'int', min: 40, max: 200 },
  { p: 'autonomous.reflect.sourceDays', t: 'int', min: 1, max: 30 },
  { p: 'autonomous.reflect.timeoutMs', t: 'int', min: 1000, max: 120000 },
  { p: 'autonomous.reflect.keep', t: 'int', min: 50, max: 5000 },
  // 2026-12-08 生活记忆有效期（天）
  { p: 'experience.validity.enabled', t: 'bool' },
  { p: 'experience.validity.seedTtlDays', t: 'int', min: 1, max: 3650 },
  { p: 'experience.validity.monthlySeedTtlDays', t: 'int', min: 1, max: 365 },
  { p: 'experience.validity.selfInterestTtlDays', t: 'int', min: 1, max: 3650 },
  { p: 'experience.validity.reflectTtlDays', t: 'int', min: 1, max: 3650 },
  { p: 'experience.validity.interestSeedsMaxAgeDays', t: 'int', min: 1, max: 365 },
  // T8 资源降频（2026-12-06 接入执行前检查）
  { p: 'autonomous.resources.enabled', t: 'bool' },
  { p: 'autonomous.resources.maxCpuPct', t: 'num', min: 1, max: 100 },
  { p: 'autonomous.resources.pauseOnBattery', t: 'bool' },
  { p: 'autonomous.resources.pauseOnHighLoad', t: 'bool' },
  { p: 'autonomous.resources.maxAgeMs', t: 'int', min: 60000 },
  // kill switch / 分层回归
  { p: 'autonomous.killSwitch.enabled', t: 'bool' },
  { p: 'autonomous.killSwitch.targetMs', t: 'int', min: 1 },
  { p: 'autonomous.regression.enabled', t: 'bool' },
  { p: 'autonomous.regression.maxFindings', t: 'int', min: 1, max: 100 },
  // 2026-12-08 活人感拓展：真情绪 / 轻量检索 / 生活弧线 / 计划层 / 对外社交
  { p: 'autonomous.mood.enabled', t: 'bool' },
  { p: 'autonomous.mood.floor', t: 'num', min: 0, max: 1 },
  { p: 'autonomous.mood.ceiling', t: 'num', min: 0, max: 1 },
  { p: 'autonomous.mood.weight', t: 'num', min: 0, max: 3 },
  { p: 'autonomous.mood.vetoAnger', t: 'num', min: 0, max: 100 },
  { p: 'autonomous.mood.vetoIrritated', t: 'num', min: 0, max: 100 },
  { p: 'autonomous.recall.enabled', t: 'bool' },
  { p: 'autonomous.recall.topK', t: 'int', min: 1, max: 10 },
  { p: 'autonomous.recall.halfLifeDays', t: 'num', min: 0.5, max: 365 },
  { p: 'autonomous.recall.jaccardMax', t: 'num', min: 0.5, max: 1 },
  { p: 'autonomous.arcs.enabled', t: 'bool' },
  { p: 'autonomous.arcs.minEpisodes', t: 'int', min: 2, max: 20 },
  { p: 'autonomous.arcs.minDays', t: 'int', min: 1, max: 20 },
  { p: 'autonomous.arcs.activeDays', t: 'int', min: 1, max: 90 },
  { p: 'autonomous.arcs.maxArcs', t: 'int', min: 1, max: 10 },
  { p: 'autonomous.plan.enabled', t: 'bool' },
  { p: 'autonomous.plan.cooldownMs', t: 'int', min: 0 },
  { p: 'autonomous.plan.maxSteps', t: 'int', min: 1, max: 6 },
  { p: 'autonomous.plan.expireMs', t: 'int', min: 600000 },
  // 2026-12-08 意愿层：她可以诚实地说「不想动」，失败一律按不做处理
  { p: 'autonomous.will.enabled', t: 'bool' },
  { p: 'autonomous.will.maxTokens', t: 'int', min: 64, max: 1200 },
  { p: 'autonomous.will.timeoutMs', t: 'int', min: 3000, max: 120000 },
  { p: 'autonomous.will.temperature', t: 'num', min: 0, max: 1.5 },
  { p: 'autonomous.will.logKeep', t: 'int', min: 50, max: 5000 },
  // 2026-12-08 需求账：shadow 期只记账不改行为，曲线参数都给范围防手滑
  { p: 'autonomous.needs.enabled', t: 'bool' },
  { p: 'autonomous.needs.shadow', t: 'bool' },
  { p: 'autonomous.needs.socialHours', t: 'num', min: 1, max: 240 },
  { p: 'autonomous.needs.curiosityHours', t: 'num', min: 1, max: 240 },
  { p: 'autonomous.needs.restHours', t: 'num', min: 1, max: 240 },
  { p: 'autonomous.needs.baseChance', t: 'num', min: 0, max: 0.9 },
  { p: 'autonomous.needs.gain', t: 'num', min: 0, max: 1 },
  { p: 'autonomous.needs.minTalkGapMs', t: 'int', min: 0 },
  // 2026-12-08 醒的时机：事件驱动 + 重尾采样，兜底上限必须留
  { p: 'autonomous.clock.enabled', t: 'bool' },
  { p: 'autonomous.clock.baseGapMs', t: 'int', min: 60000, max: 43200000 },
  { p: 'autonomous.clock.minGapMs', t: 'int', min: 10000, max: 3600000 },
  { p: 'autonomous.clock.maxGapMs', t: 'int', min: 3600000, max: 172800000 },
  { p: 'autonomous.clock.excitationGain', t: 'num', min: 0, max: 10 },
  { p: 'autonomous.clock.excitationTauMs', t: 'int', min: 60000, max: 21600000 },
  { p: 'autonomous.clock.nightGapMul', t: 'num', min: 1, max: 10 },
  { p: 'autonomous.clock.eventCoalesceMs', t: 'int', min: 0, max: 600000 },
  { p: 'autonomous.clock.pollMs', t: 'int', min: 2000, max: 120000 },
  // 2026-12-09 注意力：成本/价值由她自己给，配置里不存任何「某类消息分值」
  { p: 'autonomous.attention.enabled', t: 'bool' },
  { p: 'autonomous.attention.ownerAlwaysAttend', t: 'bool' },
  { p: 'autonomous.attention.threshold', t: 'num', min: -1, max: 1 },
  { p: 'autonomous.attention.maxDeferMs', t: 'int', min: 60000, max: 21600000 },
  { p: 'autonomous.social.enabled', t: 'bool' },
  { p: 'autonomous.social.maxPerDay', t: 'int', min: 1, max: 10 },
  { p: 'autonomous.social.minGapMs', t: 'int', min: 0 },
  { p: 'autonomous.social.minAffinity', t: 'num', min: 0, max: 100 },
  { p: 'autonomous.social.maxChars', t: 'int', min: 10, max: 200 },
  // 自我层 / C8 自发时段
  { p: 'self.enabled', t: 'bool' },
  { p: 'self.injectMaxChars', t: 'int', min: 100, max: 2000 },
  { p: 'self.totalMaxChars', t: 'int', min: 1000, max: 20000 },
  { p: 'self.spontaneous.enabled', t: 'bool' },
  { p: 'self.spontaneous.shadow', t: 'bool' },
  { p: 'self.spontaneous.quietStart', t: 'int', min: 0, max: 23 },
  { p: 'self.spontaneous.quietEnd', t: 'int', min: 0, max: 23 },
  { p: 'self.spontaneous.minIdleMs', t: 'int', min: 0 },
  { p: 'self.spontaneous.dailyMax', t: 'int', min: 1, max: 10 },
  { p: 'self.spontaneous.minGapHours', t: 'num', min: 0, max: 168 },
  { p: 'self.spontaneous.backoffAfter', t: 'int', min: 1, max: 10 },
  { p: 'self.spontaneous.backoffMaxX', t: 'int', min: 1, max: 100 },
  { p: 'self.spontaneous.ledgerKeep', t: 'int', min: 100, max: 10000 },
  { p: 'sendDelayMs', t: 'int', min: 0, max: 60000 },
  { p: 'questionTimeoutMs', t: 'num', min: 1000 },
  { p: 'consolePort', t: 'int', min: 1, max: 65535 },
  { p: 'social.triggerProbability', t: 'num', min: 0, max: 1 },
  { p: 'social.skipProbability', t: 'num', min: 0, max: 1 },
  { p: 'social.proactiveProbability', t: 'num', min: 0, max: 1 },
  { p: 'social.idleRetryProbability', t: 'num', min: 0, max: 1 },
  { p: 'social.wakeScore.mode', t: 'enum', values: ['shadow', 'gate', 'replace', 'block', 'off'] },
  { p: 'social.wakeScore.blockSoftNeed', t: 'num', min: 0, max: 100 },
  { p: 'social.wakeScore.enabled', t: 'bool' },
  { p: 'socialV2.enabled', t: 'bool' },
  { p: 'socialV2.expression.enabled', t: 'bool' },
  { p: 'socialV2.expression.withSamples', t: 'bool' },
  { p: 'socialV2.expression.ownerTender', t: 'bool' },
  { p: 'socialV2.expression.strongAt', t: 'num', min: 0, max: 100 },
  { p: 'socialV2.expression.lightAt', t: 'num', min: 0, max: 100 },
  { p: 'socialV2.expression.ruptureMs', t: 'int', min: 0 },
  { p: 'compactionGuard.enabled', t: 'bool' },
  // 2026-12-15：上限 0.95 → 1.20。ratio 大于 1 是 12-15 的**设计值**（现值 1.05）：换本子阈值要落在
  // 压缩触发点之后 5%，让压缩先跑、回落后阈值够不着，只有压缩失败才靠换本子兜底。
  // 旧的 0.95 上限是按「换本子先于压缩」的老架构定的，与现设计冲突，会把这个正当取值判成 FAIL
  // 并卡死所有重启（本次实测 exit 7）。1.20 仍能挡住明显写错（例如 2.0）。
  { p: 'compactionGuard.ratio', t: 'num', min: 0.05, max: 1.20 },
  { p: 'experience.enabled', t: 'bool' },
  { p: 'experience.injectMaxChars', t: 'int', min: 200 },
  { p: 'disposition.enabled', t: 'bool' },
  { p: 'disposition.step', t: 'num', min: 0 },
  { p: 'disposition.minEvidence', t: 'int', min: 1 },
  { p: 'disposition.injectTopN', t: 'int', min: 1 },
  { p: 'learning.enabled', t: 'bool' },
  { p: 'learning.maxItems', t: 'int', min: 20, max: 2000 },
  { p: 'learning.injectTopN', t: 'int', min: 1, max: 10 },
  { p: 'learning.injectMaxChars', t: 'int', min: 200, max: 3000 },
  { p: 'learning.minScore', t: 'num', min: 0, max: 1 },
  { p: 'learning.decayPerWake', t: 'num', min: 0, max: 1 },
  { p: 'learning.floorWeight', t: 'num', min: 0, max: 1 },
  { p: 'learning.dedupSimilarity', t: 'num', min: 0, max: 1 },
  // 人生线（L1.6，2026-11-21）。上限比 learning 松一点：一生能装的事比"学到的本事"多。
  { p: 'lifeLine.enabled', t: 'bool' },
  { p: 'lifeLine.maxEpisodes', t: 'int', min: 50, max: 5000 },
  { p: 'lifeLine.injectTopN', t: 'int', min: 1, max: 10 },
  { p: 'lifeLine.injectMaxChars', t: 'int', min: 100, max: 2000 },
  { p: 'lifeLine.minWeight', t: 'int', min: 0, max: 12 },
  { p: 'lifeLine.minScore', t: 'num', min: 0, max: 1 },
  { p: 'lifeLine.relMix', t: 'num', min: 0, max: 1 },
  { p: 'lifeLine.injectDedup', t: 'num', min: 0.3, max: 1 },
  { p: 'lifeLine.recentWindow', t: 'int', min: 0, max: 50 },
  { p: 'lifeLine.recentPenalty', t: 'num', min: 0, max: 3 },
  { p: 'lifeLine.decayPerWake', t: 'num', min: 0, max: 1 },
  { p: 'lifeLine.floorWeight', t: 'num', min: 0, max: 1 },
  { p: 'lifeLine.dedupSimilarity', t: 'num', min: 0, max: 1 },
  { p: 'lifeLine.keyBoost', t: 'num', min: 0, max: 3 },
  { p: 'lifeLine.keyBoostStaleFree', t: 'num', min: 0.1, max: 1 },
  { p: 'lifeLine.noiseFloor', t: 'num', min: 0, max: 0.5 },
  { p: 'lifeLine.keyFloor', t: 'num', min: 0, max: 1 },
  { p: 'lifeLine.idleRelMix', t: 'num', min: 0, max: 1 },
  { p: 'butler.runsKeep', t: 'int', min: 1 },
];

const SECRET_RE = /token|secret|password|passwd|cookie|apikey|api_key|private|credential/i;

function getPath(obj, dotted) {
  let cur = obj;
  for (const seg of dotted.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

function flatten(obj, prefix = '', out = new Map()) {
  if (obj === null || typeof obj !== 'object') { out.set(prefix, obj); return out; }
  if (Array.isArray(obj)) { out.set(prefix, `[${obj.length}]`); return out; }
  for (const [k, v] of Object.entries(obj)) {
    flatten(v, prefix ? `${prefix}.${k}` : k, out);
  }
  return out;
}

/** 脱敏：键名像密钥的，只留长度痕迹，值不进基线文件。 */
export function maskValue(key, val) {
  const leaf = String(key).split('.').pop() || '';
  if (!SECRET_RE.test(leaf)) return val;
  if (val == null || val === '') return val;
  const s = String(val);
  return `<redacted:${s.length}>`;
}

/**
 * 运行时会被程序自己回写的键 —— 不参与「与基线一致」的比对。
 * --------------------------------------------------------------
 * 2026-11-24 19:20 踩到：`dsh.baseUrl` 在 DSH 重启后由桥接的 `resyncDshBaseUrl()`
 * （src/bridge.js）按新端口回写（实测 51455 → 49225），于是基线比对每次都报
 * 「改了 1 个键」。这属于**设计内自适应**，不是有人手改配置 —— 若照着提示跑
 * `--accept`，下次重启必然又红，变成周期性假红。
 *
 * 加键的唯一条件：**有实测证据**证明它由程序回写。凭「看起来像」加会掩盖真漂移。
 */
const VOLATILE_KEYS = new Set([
  'dsh.baseUrl', // resyncDshBaseUrl()：DSH 重启换端口后回写
]);

export function snapshotOf(cfg) {
  const flat = flatten(cfg);
  const masked = {};
  for (const [k, v] of [...flat.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (VOLATILE_KEYS.has(k)) continue;
    masked[k] = maskValue(k, v);
  }
  return masked;
}

function readJson(p) {
  const buf = fs.readFileSync(p);
  const hadBom = buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
  const text = hadBom ? buf.toString('utf8').slice(1) : buf.toString('utf8');
  return { value: JSON.parse(text), hadBom };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** L1–L4：纯静态校验，可被自检直接调用。 */
export function staticChecks(cfg) {
  const fails = [];
  const warns = [];
  const notes = [];

  // L2 顶层键位
  // 2026-12-19：两类键不再算 FAIL（老大这边被它拦了两次重启）：
  //   ① `_xxx` 内部标记（如 _traePulledFromChains20261218）—— 是工具自己留的账，天天变；
  //   ② 已知死键（sender 这类历史遗留，全仓 grep 零引用，loadConfig 也不认）。
  // 它们确实读不到，但拦着重启没有任何收益：真正要防的是「以为改了配置、其实键名拼错」。
  const DEAD_TOP = new Set(['sender']);
  const tops = Object.keys(cfg ?? {});
  const unknown = tops.filter((k) => !KNOWN_TOP.has(k) && !k.startsWith('_') && !DEAD_TOP.has(k));
  if (unknown.length) {
    fails.push(`L2 未知顶层键 ${unknown.join('、')} —— loadConfig 会静默忽略，等于没写`);
  } else {
    const dead = tops.filter((k) => !KNOWN_TOP.has(k));
    notes.push(`L2 顶层 ${tops.length} 键全部被 loadConfig 认识${dead.length ? `（其中 ${dead.join('、')} 是死键/内部标记，被忽略属正常）` : ''}`);
  }
  const missingCore = ['social', 'socialV2', 'experience'].filter((k) => !(k in (cfg ?? {})));
  if (missingCore.length) warns.push(`L2 缺核心段 ${missingCore.join('、')} —— 会走默认值，改它等于无效`);

  // L2 子对象键位
  for (const [dotted, allowed] of Object.entries(NESTED_KEYS)) {
    const obj = getPath(cfg, dotted);
    if (!obj || typeof obj !== 'object') continue;
    const extra = Object.keys(obj).filter((k) => !allowed.includes(k));
    if (extra.length) warns.push(`L2 ${dotted} 有未知子键 ${extra.join('、')}（可能拼错，不会被读）`);
  }

  // L3 类型 / 范围 / 枚举
  let asserted = 0;
  for (const r of RULES) {
    const v = getPath(cfg, r.p);
    if (v === undefined) continue;
    asserted += 1;
    if (r.t === 'bool') {
      if (typeof v !== 'boolean') fails.push(`L3 ${r.p} 应为布尔，实际 ${typeof v}「${v}」`);
      continue;
    }
    if (r.t === 'enum') {
      if (!r.values.includes(v)) fails.push(`L3 ${r.p} 非法枚举「${v}」，只认 ${r.values.join('/')}`);
      continue;
    }
    const okType = r.t === 'int' ? Number.isInteger(v) : isNum(v);
    if (!okType) { fails.push(`L3 ${r.p} 应为${r.t === 'int' ? '整数' : '数字'}，实际 ${typeof v}「${v}」`); continue; }
    if (r.min != null && v < r.min) fails.push(`L3 ${r.p}=${v} 小于下限 ${r.min}`);
    if (r.max != null && v > r.max) fails.push(`L3 ${r.p}=${v} 大于上限 ${r.max}`);
  }
  notes.push(`L3 断言 ${asserted} 项`);

  // L4 交叉引用
  const ap = getPath(cfg, 'allow.private') ?? getPath(cfg, 'allow.privates');
  const ag = getPath(cfg, 'allow.groups') ?? getPath(cfg, 'allow.group');
  const dp = getPath(cfg, 'deny.private') ?? getPath(cfg, 'deny.privates');
  const dg = getPath(cfg, 'deny.groups') ?? getPath(cfg, 'deny.group');
  for (const [name, v] of [['allow.private', ap], ['allow.groups', ag], ['deny.private', dp], ['deny.groups', dg]]) {
    if (v !== undefined && !Array.isArray(v)) fails.push(`L4 ${name} 应为数组，实际 ${typeof v}`);
  }
  const inter = (a, b) => (Array.isArray(a) && Array.isArray(b)) ? a.filter((x) => b.includes(x)) : [];
  const bothP = inter(ap, dp);
  const bothG = inter(ag, dg);
  if (bothP.length) fails.push(`L4 同一个号同时在 allow/deny：私聊 ${bothP.join('、')}（命中哪边不可预期）`);
  if (bothG.length) fails.push(`L4 同一个群同时在 allow/deny：群聊 ${bothG.join('、')}`);
  if (!String(getPath(cfg, 'consoleToken') ?? '').trim()) {
    warns.push('L4 consoleToken 为空 —— 控制台无鉴权，同机任何进程可调 /send-message');
  }
  const emptyAllow = !(Array.isArray(ap) && ap.length) && !(Array.isArray(ag) && ag.length);
  if (cfg.allowAllWhenEmpty === true && emptyAllow) {
    warns.push('L4 allowAllWhenEmpty=true 且白名单为空 —— 任何号都能触发她');
  }

  return { fails, warns, notes };
}

/** L5：config 与桥接进程谁更新。lock 的 mtime 就是启动时刻（heartbeat-lib 同口径）。 */
export function effectivenessCheck(cfgPath, lockPath, now = Date.now()) {
  let cfgMtime = 0;
  let lockMtime = 0;
  try { cfgMtime = fs.statSync(cfgPath).mtimeMs; } catch { return { level: 'SKIP', text: 'L5 读不到 config.json，跳过' }; }
  try { lockMtime = fs.statSync(lockPath).mtimeMs; } catch {
    return { level: 'SKIP', text: 'L5 没有 state/bridge.lock（桥接没在跑），跳过生效判断' };
  }
  const fmt = (ms) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
  if (cfgMtime > lockMtime + 1000) {
    const mins = Math.round((cfgMtime - lockMtime) / 60000);
    return {
      level: 'WARN',
      text: `L5 config.json（${fmt(cfgMtime)}）比桥接启动（${fmt(lockMtime)}）晚 ${mins} 分钟 —— 进程里跑的还是旧配置`,
      hint: '热重载只覆盖部分字段；模型链/表达层这类改动要 ops restart 才生效（先 ops busy 看在途）',
    };
  }
  return { level: 'PASS', text: `L5 config.json（${fmt(cfgMtime)}）不晚于桥接启动（${fmt(lockMtime)}）—— 当前进程加载的就是这份` };
}

/** L6：与基线做键级 diff。 */
export function diffSnapshot(base, cur) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const k of Object.keys(cur)) {
    if (!(k in base)) added.push(k);
    else if (!Object.is(base[k], cur[k])) changed.push({ key: k, from: base[k], to: cur[k] });
  }
  for (const k of Object.keys(base)) if (!(k in cur)) removed.push(k);
  return { added, removed, changed };
}

function fmtVal(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s && s.length > 60 ? s.slice(0, 57) + '…' : s;
}

/** 全量校验（可注入 root/stateDir，供自检用临时目录）。 */
export function verify(opts = {}) {
  const root = opts.root ?? ROOT;
  const stateDir = opts.stateDir ?? path.join(root, 'state');
  const cfgPath = opts.cfgPath ?? path.join(root, 'config.json');
  const lockPath = opts.lockPath ?? path.join(stateDir, 'bridge.lock');
  const basePath = opts.basePath ?? path.join(stateDir, 'config-declared.json');
  const now = opts.now ?? Date.now();

  const rows = [];
  let cfg;
  try {
    const r = readJson(cfgPath);
    cfg = r.value;
    rows.push({ layer: 'L1', name: '语法', level: 'PASS', text: r.hadBom ? 'JSON 可解析（带 BOM，selfHeal 会原样保留）' : 'JSON 可解析' });
    if (r.hadBom) rows.push({ layer: 'L1', name: '语法', level: 'WARN', text: '文件带 BOM —— 部分工具链会读坏，建议去掉' });
  } catch (e) {
    rows.push({ layer: 'L1', name: '语法', level: 'FAIL', text: `JSON 解析失败：${e.message}` });
    return { ok: false, rows, summary: { pass: 0, warn: 0, fail: 1 }, cfg: null, snapshot: null };
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    rows.push({ layer: 'L1', name: '语法', level: 'FAIL', text: '顶层不是对象' });
    return { ok: false, rows, summary: { pass: 0, warn: 0, fail: 1 }, cfg: null, snapshot: null };
  }

  const st = staticChecks(cfg);
  for (const f of st.fails) rows.push({ layer: f.slice(0, 2), name: '静态', level: 'FAIL', text: f });
  for (const w of st.warns) rows.push({ layer: w.slice(0, 2), name: '静态', level: 'WARN', text: w });
  if (!st.fails.length && !st.warns.length) {
    rows.push({ layer: 'L2-L4', name: '键位/类型/交叉', level: 'PASS', text: st.notes.join('；') || '全部通过' });
  }

  const eff = effectivenessCheck(cfgPath, lockPath, now);
  rows.push({ layer: 'L5', name: '是否生效', level: eff.level, text: eff.text, hint: eff.hint });

  const snapshot = snapshotOf(cfg);
  let base = null;
  try { base = JSON.parse(fs.readFileSync(basePath, 'utf8')); } catch { /* 没有基线 */ }
  // 老基线里可能还留着易变键，读出来先摘掉，否则会报「- 删除」。
  if (base?.keys && typeof base.keys === 'object') {
    for (const k of VOLATILE_KEYS) delete base.keys[k];
  }
  if (!base || !base.keys) {
    rows.push({ layer: 'L6', name: '声明态', level: 'SKIP', text: `还没有基线（${path.relative(root, basePath)}）—— 跑 --accept 立一个` });
  } else {
    const d = diffSnapshot(base.keys, snapshot);
    const n = d.added.length + d.removed.length + d.changed.length;
    if (!n) {
      rows.push({ layer: 'L6', name: '声明态', level: 'PASS', text: `与基线（${base.at}）一致，共 ${Object.keys(snapshot).length} 个键` });
    } else {
      rows.push({ layer: 'L6', name: '声明态', level: 'WARN', text: `自基线（${base.at}）以来改了 ${n} 个键` });
      for (const k of d.added.slice(0, 12)) rows.push({ layer: 'L6', name: '+ 新增', level: 'DIFF', text: `${k} = ${fmtVal(snapshot[k])}` });
      for (const k of d.removed.slice(0, 12)) rows.push({ layer: 'L6', name: '- 删除', level: 'DIFF', text: `${k}（原 ${fmtVal(base.keys[k])}）` });
      for (const c of d.changed.slice(0, 20)) {
        rows.push({ layer: 'L6', name: '~ 变更', level: 'DIFF', text: `${c.key}: ${fmtVal(c.from)} → ${fmtVal(c.to)}` });
      }
      const more = n - Math.min(12, d.added.length) - Math.min(12, d.removed.length) - Math.min(20, d.changed.length);
      if (more > 0) rows.push({ layer: 'L6', name: '…', level: 'DIFF', text: `另有 ${more} 处未列出` });
    }
  }

  const summary = {
    pass: rows.filter((r) => r.level === 'PASS').length,
    warn: rows.filter((r) => r.level === 'WARN').length,
    fail: rows.filter((r) => r.level === 'FAIL').length,
    diff: rows.filter((r) => r.level === 'DIFF').length,
  };
  return { ok: summary.fail === 0, rows, summary, cfg, snapshot };
}

export function acceptBaseline(res, { basePath, now = Date.now() } = {}) {
  if (!res.ok) return { ok: false, error: '还有 FAIL，先修好再记基线（别把坏配置钉成标准）' };
  const payload = { at: new Date(now).toISOString(), keys: res.snapshot };
  fs.mkdirSync(path.dirname(basePath), { recursive: true });
  fs.writeFileSync(basePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return { ok: true, count: Object.keys(res.snapshot).length };
}

// ── 哨兵自检：证明这些检查会变红 ─────────────────────────────────────────────
export function selftest() {
  const results = [];
  const check = (name, ok) => results.push({ name, pass: !!ok });
  const os = { fs, path };
  const tmp = fs.mkdtempSync(path.join(os.fs.realpathSync(process.env.TEMP || '/tmp'), 'cfgverify-'));
  const mk = (name, content) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf8'); return p; };
  const good = {
    social: { triggerProbability: 0.1, skipProbability: 0.15, wakeScore: { enabled: true, mode: 'shadow' } },
    socialV2: { enabled: true, expression: { enabled: true, strongAt: 60, lightAt: 35, ruptureMs: 1080000, withSamples: true } },
    experience: { enabled: true, injectMaxChars: 3400 },
    compactionGuard: { enabled: true, ratio: 0.34 },
    butler: { runsKeep: 5 },
    consolePort: 3100,
    sendDelayMs: 300,
    consoleToken: 'abc123',
    allow: { private: [10001], groups: [20002] },
    deny: { private: [], groups: [] },
  };

  // L1 坏 JSON
  const badJson = mk('config.json', '{ "social": { "triggerProbability": 0.1, }');
  const r1 = verify({ root: tmp, cfgPath: badJson, stateDir: path.join(tmp, 'state') });
  check('坏 JSON 判 FAIL', !r1.ok && r1.rows.some((r) => r.level === 'FAIL' && r.text.includes('JSON')));

  // L2 未知顶层键
  const typo = mk('typo.json', { ...good, socail: { x: 1 } });
  const r2 = verify({ root: tmp, cfgPath: typo, stateDir: path.join(tmp, 'state') });
  check('拼错顶层键判 FAIL', !r2.ok && r2.rows.some((r) => r.text.includes('socail')));

  // L3 类型/范围
  const badType = mk('badtype.json', { ...good, consolePort: '3100' });
  const r3 = verify({ root: tmp, cfgPath: badType, stateDir: path.join(tmp, 'state') });
  check('端口写成字符串判 FAIL', !r3.ok && r3.rows.some((r) => r.text.includes('consolePort')));
  const badRange = mk('badrange.json', { ...good, social: { ...good.social, triggerProbability: 1.5 } });
  const r4 = verify({ root: tmp, cfgPath: badRange, stateDir: path.join(tmp, 'state') });
  check('概率 1.5 越界判 FAIL', !r4.ok && r4.rows.some((r) => r.text.includes('triggerProbability')));
  const badEnum = mk('badenum.json', { ...good, social: { ...good.social, wakeScore: { enabled: true, mode: 'shdow' } } });
  const r5 = verify({ root: tmp, cfgPath: badEnum, stateDir: path.join(tmp, 'state') });
  check('枚举拼错判 FAIL', !r5.ok && r5.rows.some((r) => r.text.includes('wakeScore.mode')));
  const badBool = mk('badbool.json', { ...good, socialV2: { ...good.socialV2, expression: { ...good.socialV2.expression, withSamples: 'true' } } });
  const r6 = verify({ root: tmp, cfgPath: badBool, stateDir: path.join(tmp, 'state') });
  check('布尔写成字符串判 FAIL', !r6.ok && r6.rows.some((r) => r.text.includes('withSamples')));

  // L4 交叉
  const conflict = mk('conflict.json', { ...good, allow: { private: [10001], groups: [20002] }, deny: { private: [10001], groups: [] } });
  const r7 = verify({ root: tmp, cfgPath: conflict, stateDir: path.join(tmp, 'state') });
  check('同号在 allow 与 deny 判 FAIL', !r7.ok && r7.rows.some((r) => r.text.includes('同时在 allow/deny')));

  // L5 生效判断
  const stateDir = path.join(tmp, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, 'bridge.lock');
  const goodPath = mk('good.json', good);
  fs.writeFileSync(lockPath, '1234', 'utf8');
  const past = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(lockPath, past, past);
  const r8 = verify({ root: tmp, cfgPath: goodPath, stateDir, lockPath });
  check('config 比启动新 → WARN 未生效', r8.rows.some((r) => r.level === 'WARN' && r.text.includes('旧配置')));
  fs.utimesSync(goodPath, new Date(Date.now() - 7200 * 1000), new Date(Date.now() - 7200 * 1000));
  const r9 = verify({ root: tmp, cfgPath: goodPath, stateDir, lockPath });
  check('config 早于启动 → PASS 已加载', r9.rows.some((r) => r.level === 'PASS' && r.text.includes('加载的就是这份')));

  // L6 声明态 diff + 脱敏
  const basePath = path.join(stateDir, 'config-declared.json');
  const r10 = verify({ root: tmp, cfgPath: goodPath, stateDir, lockPath, basePath });
  check('无基线时给 SKIP 提示', r10.rows.some((r) => r.level === 'SKIP' && r.text.includes('--accept')));
  const acc = acceptBaseline(r10, { basePath });
  check('--accept 写入基线', acc.ok && acc.count > 5);
  const saved = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  check('基线里 token 已脱敏', String(saved.keys.consoleToken).startsWith('<redacted:') && !JSON.stringify(saved.keys).includes('abc123'));
  const r11 = verify({ root: tmp, cfgPath: goodPath, stateDir, lockPath, basePath });
  check('基线不变时判 PASS', r11.rows.some((r) => r.level === 'PASS' && r.text.includes('与基线')));
  const changedPath = mk('changed.json', { ...good, consolePort: 3101 });
  fs.utimesSync(changedPath, new Date(Date.now() - 7200 * 1000), new Date(Date.now() - 7200 * 1000));
  const r12 = verify({ root: tmp, cfgPath: changedPath, stateDir, lockPath, basePath });
  check('改了一个键能 diff 出来', r12.rows.some((r) => r.level === 'DIFF' && r.text.includes('consolePort')));
  const badRes = { ok: false, snapshot: {} };
  check('有 FAIL 时拒绝记基线', acceptBaseline(badRes, { basePath }).ok === false);

  fs.rmSync(tmp, { recursive: true, force: true });
  const pass = results.filter((r) => r.pass).length;
  return { ok: pass === results.length, pass, total: results.length, results };
}

// ── CLI ────────────────────────────────────────────────────────────────────
function main() {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    const st = selftest();
    for (const r of st.results) console.log(`${r.pass ? '✅' : '❌'} ${r.name}`);
    console.log(`\nconfig-verify 自检：${st.pass}/${st.total} ${st.ok ? 'PASS' : 'FAIL'}`);
    process.exit(st.ok ? 0 : 1);
  }

  const res = verify({
    // --config=<路径> 只用于诊断/演练另一份配置（默认就是仓库里那份）；ops 预检不带参数。
    cfgPath: (() => { const a = args.find((x) => x.startsWith('--config=')); return a ? a.slice(9) : undefined; })(),
  });
  const stateDir = path.join(ROOT, 'state');
  const basePath = path.join(stateDir, 'config-declared.json');

  if (args.includes('--accept')) {
    const r = acceptBaseline(res, { basePath });
    if (!r.ok) { console.error(`✗ ${r.error}`); process.exit(2); }
    console.log(`✓ 基线已更新：${path.relative(ROOT, basePath)}（${r.count} 个键，token 类已脱敏）`);
    process.exit(0);
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify({ ok: res.ok, summary: res.summary, rows: res.rows }, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  const tag = { PASS: '✅', WARN: '⚠️ ', FAIL: '❌', SKIP: '·', DIFF: '  ' };
  for (const r of res.rows) console.log(`${tag[r.level] || '  '} ${r.text}${r.hint ? `\n     ↳ ${r.hint}` : ''}`);
  const { pass, warn, fail, diff } = res.summary;
  console.log(`\n结论：PASS ${pass} / WARN ${warn} / FAIL ${fail}${diff ? ` / 变更 ${diff}` : ''}`);
  if (fail) console.log('有 FAIL 说明这份 config 写了也不会按你想的跑 —— 先修，再 ops restart。');
  else if (warn) console.log('WARN 不是错，是「值得看一眼」；要把它当基线就 --accept。');
  process.exit(res.ok ? 0 : 1);
}

const invokedDirectly = (() => {
  try {
    return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
})();
if (invokedDirectly) main();
