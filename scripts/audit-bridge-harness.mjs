// Execute the real bridge initialization/functions against temporary files and fake peers.
// No production config, QQ connection, DSH process, or persistent home is accessed.
//
// 2026-12-24：**测试也不许拉起真实签到子进程**。harness 起的是真 bridge，bridge-stage-02b 会挂
// 5 个签到调度（workbuddy/modelscope/dumate/doubao/teleagent），每个 harness 实例在 boot 延迟后
// 都会 spawn 真的签到脚本。实测一次 test-tool-surface 之后台上留着 7 个 workbuddy-checkin（48MB/个）
// + 2 个 modelscope --warm + 5 个 web_checkin（60MB/个）≈ 770MB，且测试退出后它们还活着。
// 置这个变量后 src/checkin-domains.js 只读戳不 spawn；生产不设 → 行为不变。
process.env.QQ_BRIDGE_NO_CHECKIN_SPAWN = '1';
// 测试沙箱不硬化临时 state 目录：硬化去掉继承后测试进程列举临时目录会 EPERM，夹具文件断言失败。
process.env.QQ_BRIDGE_NO_ACL_HARDEN = '1';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import vm from 'node:vm';
// eslint-disable-next-line no-unused-vars -- 这几个名字给 vm context 自检清单用，静态扫描看不出使用点
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { glueSplitAssembly, makeTrackTurnEvent as makeTrackTurnEventInGlue } from './audit-harness-glue.mjs';
import * as markdown from '../src/md-to-plain.js';
import * as sensitive from '../src/sensitive.js';
import * as wait from '../src/v2-wait.js';
import * as safeFetch from '../src/safe-fetch.js';
import * as mediaNormalize from '../src/media-normalize.js';
import * as forward from '../src/forward.js';
import * as slang from '../src/slang/slang-learner.js';
import * as sticker from '../src/sticker-lib.js';
import * as faceLib from '../src/qq-face-lib.js';
import * as modelPrices from '../src/model-prices.js';
import * as tokenLedger from '../src/token/token-ledger.js';
// 2026-12-06 13:38 bridge.js 外部更新新增 import，纯函数无副作用，直接 spread。
import * as tokenRenew from '../src/token/token-renew.js';
// 2026-12-11 bridge 新增 import：话题新鲜度（纯函数，整模块 spread）；
// 语义召回会连 embedding API，vm 审计里用桩（下面的 semanticRecall/syncItemVectors），
// 真逻辑由 test-experience-semantic / test-topic-freshness 覆盖。
import * as topicFreshness from '../src/topic-freshness.js';
// 档位质量分台账（2026-12-05 P2）：bridge 具名 import createTierQuality，纯函数无副作用，直连。
import * as tierQuality from '../src/tier/tier-quality.js';
import * as groupBudget from '../src/group-budget.js';
import * as roast from '../src/roast-lib.js';
import * as affinitySemantic from '../src/affinity/affinity-semantic.js';
import * as affinityAxes from '../src/affinity/affinity-axes.js';
// 关系统筹层（2026-11-26）：bridge 具名导入 composeAttitudeScore / stageGateOpen / describeAttitude，纯函数，直连。
import * as relationshipLib from '../src/relationship-lib.js';
// 关系身份阶梯（2026-11-26）：bridge 具名导入 createTierStore / tierInstruction，纯函数+本地文件，直连。
import * as relationTiers from '../src/relation-tiers.js';
// 关系动态整段注入（2026-11-26）：纯函数，直连。
import * as relationshipDynamics from '../src/relationship-dynamics.js';
// 五轴模型自评影子（2026-11-26）：真跑会去调百炼，vm 审计里桩掉（逻辑由 test-affinity-axis-selfeval 覆盖）。
// eslint-disable-next-line no-unused-vars -- 这几个名字给 vm context 自检清单用，静态扫描看不出使用点
import * as affinityAxisSelfEval from '../src/affinity/affinity-axis-selfeval.js';
import * as voiceLib from '../src/send-voice-lib.js';
// 2026-12-16：状态对象化后，Map 状态（modelChainCursor / modelTierCooldown / capacityRetryState…）
// 都住在 bridge-state.js，而 stage 用的是这个模块实例。白盒断言必须拿到同一份引用，
// 否则 h.modelChainCursor 是 undefined（症状：Cannot read properties of undefined (reading get)）。
import * as bridgeState from '../src/bridge-state.js';
// 2026-12-16：这批是拆分后落在独立模块、但 stage 没挂到 S 上的白盒 API（promoExclusionDecision / sendToQQ…）。
// 整模块前置 spread，S 的装配值在后面仍然覆盖同名键。
import * as harX00 from '../src/bridge-pure-utils.js'; // 2026-12-16 白盒 API 补齐
import * as harX01 from '../src/bridge-pure-utils-misc.js'; // 2026-12-16 白盒 API 补齐
import * as harX02 from '../src/bridge-model-failure.js'; // 2026-12-16 白盒 API 补齐
import * as harX03 from '../src/bridge-schedule-capacity-retry.js'; // 2026-12-16 白盒 API 补齐
import * as harX04 from '../src/bridge-resolve-model-chain.js'; // 2026-12-16 白盒 API 补齐
import * as harX05 from '../src/bridge-maintain-pool-ledger.js'; // 2026-12-16 白盒 API 补齐
import * as harX06 from '../src/bridge-promotion-policy-cfg.js'; // 2026-12-16 白盒 API 补齐
import * as harX07 from '../src/bridge-promotion-surplus-of.js'; // 2026-12-16 白盒 API 补齐
import * as harX08 from '../src/bridge-auto-promotion.js'; // 2026-12-16 白盒 API 补齐
import * as harX09 from '../src/bridge-schedule-promotion-expiry.js'; // 2026-12-16 白盒 API 补齐
import * as harX10 from '../src/bridge-quota-tier.js'; // 2026-12-16 白盒 API 补齐
import * as harX11 from '../src/bridge-quarantine-tier-until.js'; // 2026-12-16 白盒 API 补齐
import * as harX12 from '../src/bridge-release-tier-quarantine.js'; // 2026-12-16 白盒 API 补齐
// 2026-12-19：白盒补 applyProbeResult（stage-03 局部 const，没挂 S；test-probe-gate 要直接驱动它）
import { createQuotaProbe } from '../src/bridge-quota-probe.js';
import { createReleaseDailyPause } from '../src/bridge-release-daily-pause.js';
import { createModelChainState } from '../src/bridge-model-chain-state.js';
import * as harX13 from '../src/bridge-voice-library.js'; // 2026-12-16 白盒 API 补齐
import * as harX14 from '../src/bridge-voice-path.js'; // 2026-12-16 白盒 API 补齐
import * as harX15 from '../src/bridge-sticker-send.js'; // 2026-12-16 白盒 API 补齐
import * as harX16 from '../src/bridge-send-text.js'; // 2026-12-16 白盒 API 补齐
import * as harX17 from '../src/bridge-send-voice-for-v2.js'; // 2026-12-16 白盒 API 补齐
import * as harX18 from '../src/bridge-resolve-preset-name.js'; // 2026-12-16 白盒 API 补齐
import * as harX19 from '../src/bridge-refresh-mode.js'; // 2026-12-16 白盒 API 补齐
import * as harX20 from '../src/bridge-get-social-v2-state.js'; // 2026-12-16 白盒 API 补齐
import * as harX21 from '../src/bridge-ensure-slang-learner-session.js'; // 2026-12-16 白盒 API 补齐
import * as harX22 from '../src/bridge-session.js'; // 2026-12-16 白盒 API 补齐
import * as harX23 from '../src/bridge-track-turn-event.js'; // 2026-12-16 白盒 API 补齐（R5）
import * as msgSeg from '../src/message-segments.js'; // 2026-12-17 白盒 API：extractMediaFromSegments
import * as islandsPeel2 from '../src/bridge-islands-peel-2.js'; // 2026-12-17 白盒 API：getInitialPrompt
import * as presetPrompt from '../src/preset-prompt.js';
import * as stateAcl from '../src/state-acl.mjs';
// 记忆体检（2026-11-17 bridge 新增 `runCheckup`，checkupCache 处调用）：纯函数，只读传入的
// stateFile；不注入就是 `runCheckup is not defined`，被 assertBridgeImportsInjected 拦下整套用例。
import * as memoryCheckup from '../src/memory/memory-checkup-core.js';
// 魔搭号池（2026-11-26）：bridge 顶层具名 import msPickKeys/msReport/msClassifyFailure。
// pickKeys/report 会读写 state/ms-pool.json 并可能落到 ~/.dsh/.credentials.yaml，
// 所以注入时换成桩（空池 + noop）；只有纯判定的 classifyFailure 直连。
import * as msPool from '../src/ms-pool.js';
// 额度作用域策略（2026-12-01）：bridge 具名 import 3 个符号（resolveQuarantineScope 别名 /
// DAILY_HARD_RE / isRateOnlyFailure 别名 isRateOnly）。纯函数无副作用，直连即可；漏注入会被
// assertBridgeImportsInjected 点名拦下（这正是它的用途）。
import * as quotaScopePolicy from '../src/quota-scope-policy.js';
// 积分日报表格（2026-12-02）：bridge 具名 import parseCreditTable / snapshotOf / applyYesterday。
// 纯函数模块（不碰 fs / 网络），直连即可；漏注入会被 assertBridgeImportsInjected 点名拦下。
import * as creditTable from '../src/credit-table.mjs';
// 2026-12-12：bridge.js 把 getImageDimensions / decideSmartSwitch / SMART_REGULATE_DEFAULTS
// 外移到 bridge-pure.js（并行会话架构拆分）。纯函数无副作用，整模块 spread 进 vm，
// 漏注入会被 assertBridgeImportsInjected 点名拦下整套用例（历史坑复发）。
import * as bridgePure from '../src/bridge-pure.js';
// 2026-12-16：promoKindOf 等第二批纯函数落在 bridge-pure-utils-more.js（bridge.js 已不再 import 它们，
// 改用 stage 内部直连），白盒断言要直接拿到，故单独整模块导入。
import * as bridgePureUtilsMore from '../src/bridge-pure-utils-more.js';
// 2026-12-16：早期「劈巨石」遗留的 islands-peel-1（754 行，纯函数/常量，无顶层副作用）
// 里还有 applyLedgerSpend 这批名字，bridge.js 现在只经 06c/08 依赖桶间接用它们。
import * as islandsPeel1 from '../src/bridge-islands-peel-1.js';
// 桥接侧新增的纯函数模块必须在这里同步导入并在 context 里展开（见下方 ...spread）。
// 漏一个的症状是 `X is not defined` —— 2026-10-26 饭盆接入时就是因为只改了 bridge 的
// import、没改 harness，导致 5 个 bridge-harness 用例整套红掉（表现为"机制有 bug"的假象）。
import * as foodBank from '../src/food-bank.js';
import * as memoryForgetting from '../src/memory/memory-forgetting.js';
// C9 记忆情绪标签（2026-12-11）：bridge 顶层 import createMemoryAffect。
// 纯函数工厂，顶层无副作用，直连即可；漏注入会被 assertBridgeImportsInjected 点名。
import * as memoryAffect from '../src/memory/memory-affect.js';
import * as thoughtHarvestTmp from '../src/thought-harvest.js';
import * as balanceGuard from '../src/balance-guard.js';
// 2026-12-06：Loomy 真实积分映射（bridge.js 顶层具名 import loomyCreditRowsForConsole / loomyTodayLocal）。
// 纯函数无副作用，直连即可；漏注入会被 assertBridgeImportsInjected 点名拦下。
import * as loomyConsoleCredit from '../src/loomy-console-credit.mjs';
// 2026-12-06：搭子实时积分（bridge.js 顶层具名 import readDumateCredits）。
// readDumateCredits 会读 ~/.dsh/dumate-provider/state.json（真实 home），白盒判据不碰生产数据，
// 注入时换成固定 null 的桩；纯翻译函数 dumateCreditsFromState 直连，供单独判据调用。
import * as dumateCredits from '../src/dumate-credits.mjs';
import * as presleepGate from '../src/presleep-gate.js';
import * as wakeSpeech from '../src/wake/wake-speech.js';
import * as wakeCooldown from '../src/wake/wake-cooldown.js';
// 「该不该开口」评分器 + 待续话题（2026-11-20）。加了就要在这里注入，否则 harness
// 的自检会直接报「漏注入 import」——这正是为了防止白盒测试悄悄跑偏。
import * as wakeScore from '../src/wake/wake-score.js';
import * as pendingTopicsLib from '../src/pending-topics.js';
// eslint-disable-next-line no-unused-vars -- 这几个名字给 vm context 自检清单用，静态扫描看不出使用点
import * as ownerTodoLib from '../src/owner/owner-todo-lib.js';
import * as roleCard from '../src/role-card.js';
import * as expressionGuard from '../src/expression-guard.js';
import * as organicLib from '../src/organic-lib.js';
import * as ruptureLib from '../src/rupture-lib.js';
// 黑话种子字典（2026-11-20）：bridge 具名 import 的 6 个符号，纯查询函数 + 两个常量，直连。
// 漏注入会让 harness 自检报「漏注入 import」（Trae 那次改动留下的，本轮顺手补齐）。
import * as slangSeed from '../src/slang/slang-seed.js';
// 回访计划（2026-11-22）：bridge import 了 buildFollowupPlan / FOLLOWUP_DEFAULTS（as FOLLOWUP_DEFAULTS_V）。
// 纯判定函数，无副作用，直连即可。漏注入会让 assertBridgeImportsInjected 把 15 个用例整片打红。
import * as followupLib from '../src/followup-lib.js';
import * as affinity from '../src/affinity/affinity-lib.js';
// 亲密度×情绪联动（2026-11-17）：bridge 新增的具名 import，漏注入会让 G5/G5e 假红。纯函数无副作用，直连。
import * as intimacyEmotion from '../src/intimacy-emotion-lib.js';
// 语境→输出（2026-11-17）：bridge 新增 detectContext / buildContextLine / resolveContextConfig。
// 同一坑第五次复发，好在下面 assertBridgeImportsInjected() 已能自动抓出来；纯函数，直连。
import * as contextLib from '../src/context-lib.js';
// 关系姿态裁决（2026-11-18）：bridge 新增 stanceOf / allowsWarmth / buildRelationStanceLine。
import * as relationStance from '../src/relation-stance-lib.js';
import * as intimacyCurve from '../src/intimacy-curve-lib.js';
// 对方情绪识别（2026-11-19）：bridge 顶层 import readEmotion / buildEmotionReadLine。
import * as emotionRead from '../src/emotion/emotion-read-lib.js';
// 情绪维度升级（2026-11-19 02:30）：bridge 顶层新增调制/余温 import，漏注入会假红。
import * as emotionModulation from '../src/emotion/emotion-modulation-lib.js';
import * as peerEmotionState from '../src/peer-emotion-state-lib.js';
// 情景卡（2026-11-19）：bridge 顶层新 import，漏注入会假红（同 key-hint 的老坑）。
import * as sceneCards from '../src/scene-cards-lib.js';
// 关系网（2026-11-19 另一路并发改动）：bridge 顶层新增 buildRelationsGraph，漏注入 audit 会假红。
import * as relationsGraph from '../src/lib-relations-graph.mjs';
import * as closing from '../src/closing-lib.js';
import * as persona from '../src/persona-lib.js';
import * as taste from '../src/taste/taste-lib.js';
// key 提示（2026-11-12 bridge 新增 `key-hint.js`，用于区分「key 填错」与「令牌失效」）。
// 同一坑第四次复发：只改 bridge 的 import、没改 harness → G5 / G5e 整套假红。
// 该模块纯导出无顶层副作用，直连真实模块。
import * as keyHint from '../src/key-hint.js';
// 输入侧 PII 脱敏（2026-11-24 安全件）：bridge 顶层 import shieldIfEnabled / restorePii /
// mergePlaceholders / isInboundRedactEnabled。漏注入 → 所有 bridge-harness 套件在 setup 阶段
// 被 assertBridgeImportsInjected 拦下（11-24 回归审计 18 红的主因）。纯函数、只依赖 node:crypto。
import * as piiShield from '../src/pii-shield.js';
// 情绪三层（2026-10-30）：bridge 的 import 是 `emotion-lib` + `emotion-people`。
// 少注入任何一个，vm 里就是 `createEmotionStore is not defined` —— 表现像「机制有 bug」
// 的假红灯。这是 10-27 那条教训的第二次复发：改 bridge 的新 import 必须同时改 harness。
import * as emotionLib from '../src/emotion/emotion-lib.js';
import * as emotionPeople from '../src/emotion/emotion-people.js';
// 2026-12-06：自我层 / 自发时段 / 结果回流 / 统一出口检查。bridge 顶层已具名 import，
// harness 不注入会在 setup 阶段被 assertBridgeImportsInjected 点名拦下（本轮实际踩到）。
import * as selfLib from '../src/self/self-lib.js';
import * as selfSpontaneousLib from '../src/self/self-spontaneous-lib.js';
import * as experienceFeedback from '../src/experience/experience-feedback.js';
import * as egressGuardLib from '../src/egress-guard-lib.js';
// 2026-12-06：欲望申请（desire-lib 账本 + permission-lib 审批/租约）。顶层无副作用，直连真模块。
import * as desireLib from '../src/desire-lib.js';
import * as permissionLib from '../src/permission-lib.js';
// 心念层（2026-11-09）：bridge 新增 `mind-lib`。同一坑第三次复发——
// 漏注入就是 `createMindStore is not defined`（本轮回归 G5 假红）。
// 为了不再复发，本次同时加了「import 自检」：见下方 assertBridgeImportsInjected()。
import * as mindLib from '../src/mind/mind-lib.js';
// 2026-12-09：自主时钟 / 注意力（bridge 里 pushEvent as pushAutonomousEvent）。
// 纯函数导出，顶层无副作用；pushAutonomousEvent 走别名显式挂（见 createContext 处）。
import * as autonomousClockLib from '../src/autonomous/autonomous-clock-lib.js';
import * as autonomousAttentionLib from '../src/autonomous/autonomous-attention-lib.js';
// 以下是 bridge.js 早已 import、但 harness 长期没注入的模块（2026-11-09 自检一次抓出 31 个名字）。
// 之前没炸是因为测试没走到那些分支；一旦走到就是 ReferenceError，且看着像机制 bug。
// 全部确认过无顶层副作用（纯导出），可以直连真实模块。
import * as experienceLib from '../src/experience/experience-lib.js';
import * as constitutionLib from '../src/constitution-lib.js';
import * as historyCatchup from '../src/history-catchup.js';
import * as ourMemory from '../src/dsh/dsh-our-memory.js';
// 阶段 1（2026-12-05）：bridge 顶层新增 noteRuntimeVenue，漏注入会让整套 bridge-harness
// 在 setup 阶段假红（assertBridgeImportsInjected 第四+次抓同一坑）。纯文件 I/O，可直连。
import * as runtimeEventBridge from '../src/runtime/runtime-event-bridge.mjs';
// 顺手清另一路任务（22:12 negative bond stage）遗留的 harness 漏注入：
// bridge 顶层有 resolveNegativeBondStage 具名 import，缺它整批 bridge-harness 假红。
import { resolveNegativeBondStage } from '../src/bond-stage-lib.js';
import * as sessionSummary from '../src/session-summary.js';
import * as slangArchive from '../src/slang/slang-archive.js';
import * as dshClient from '../src/dsh/dsh-client.js';
// 复读拦截（bridge 顶层 import）：send-burst 失败路径会调 findRepeat，
// 之前漏注入 → 抛 `findRepeat is not defined`，被 R2 当成「又一个 ReferenceError」。
import * as repeatGuard from '../src/repeat-guard.js';
// 系统播报识别（2026-11-12）：入站丢弃 ⚠️ 故障播报、快照回顾过滤、换本子尾巴过滤
// 三处都调它。漏注入 → vm 里 `isSystemNotice is not defined`，整批用例炸在 setup 阶段。
import * as systemNotice from '../src/system-notice.js';
// 正文质量（兜底转发用）：detectNonReply / looksLikeChatReply / stripStageDirections / splitChatBubbles。
// 漏注入 → vm 里 `stripStageDirections is not defined`，表现为「测试崩了」而不是断言失败。
import * as replyQuality from '../src/reply/reply-quality.js';
// 发件指纹账本（bridge 顶层 `const aiSent = createAiSentLedger(...)`，2026-10-31 新增）：
// 不注入 → vm 里 `createAiSentLedger is not defined`，所有走 harness 的测试集体假红。
// 这是「改 bridge 新 import 必须同步改 harness」的第三次复发。
import * as aiSentLib from '../src/ai-sent.js';
// 出站净化（bridge 顶层 named import，2026-10-31 新增）。
import * as outboundGuard from '../src/outbound/outbound-guard.js';
import * as ttsEdge from '../src/tts-edge.js';
import * as snowlumaConn from '../src/snowluma-conn.js';
import * as qqModelView from '../src/qq-model-view.js';
// 消息语义标注（bridge 顶层 named import，2026-11-01 新增）：resolveAim/detectTone/
// buildSocialSenseGuide。漏注入 → vm 里 `resolveAim is not defined` 假红灯。
import * as messageAim from '../src/message-aim.js';
import * as dshWorldMemory from '../src/dsh/dsh-world-memory.js';
// 三层记忆纯函数层（2026-11-17）：bridge 的增量注入直接调 buildTieredMemoryBlock，
// 不注入 → vm 里 ReferenceError。纯函数、无顶层副作用，可直连。
import * as memoryTiers from '../src/memory/memory-tiers.js';
// 旧话本检索（2026-11-17 bridge 新增 searchOldChat）：纯解析 + 只读归档，无顶层副作用。
// 不注入 → vm 里 ReferenceError（自检能抓，但抓出来也得人补）。
import * as dshRecall from '../src/dsh/dsh-recall.js';
// 家里日记注入（2026-11-17 bridge 新增 buildHomeLifeBlock）：只读 diary 目录，无顶层副作用。
import * as homeLife from '../src/home-life.js';
// 每日摘要（2026-11-17 bridge 新增 appendDigest/dayOf）：纯函数 + 显式文件参数，无顶层副作用。
import * as dailyDigest from '../src/daily-digest.js';
// 性情沉淀 / 本事 / 人生线（2026-11-21 bridge 新增三个 lib 的具名 import，共 25 个符号）。
// 三个模块都只在函数内按传入的 stateDir 读写，顶层无副作用，与 guideLib 一样可直连真实模块。
// 漏注入的症状同老坑：assertBridgeImportsInjected 直接拦下，整套用例一条都跑不起来
// （本轮 test-tool-surface 1/8 就是这 25 个名字没注入）。
import * as dispositionLib from '../src/disposition-lib.js';
import * as learningLib from '../src/learning-lib.js';
import * as lifeLineLib from '../src/life/life-line-lib.js';
// config.json 自愈（2026-11-04 补注入）。bridge 顶层 import 了 selfHealConfig，
// 不注入 → vm 里 loadConfig 一进来就 ReferenceError，整套 harness 用例全红。
// 这是「改 bridge 新 import 必须同步改 harness」的第四次复发，别再漏。
import * as configSelfHeal from '../src/config-selfheal.mjs';
// 做法手册的按需检索（2026-11-14 bridge 新增 `guide-lib`：guideCatalog / searchGuides /
// readGuide）。纯导出、无顶层副作用、目录只在函数调用时才读盘，可直连真实模块。
// 漏注入 → vm 里 `guideCatalog is not defined`，G5 与媒体系列整批假红。
// 这是「改 bridge 新 import 必须同步改 harness」的第 N 次复发——自检已能抓，
// 但抓出来只是报错，还是得人来补。
import * as guideLib from '../src/guide-lib.js';
// 语音转写（record 段 → 文字）。bridge.js 的 segmentsToText 会调 describeVoiceSegment，
// 不在这里注入的话 vm 里会 ReferenceError —— 又一个「改 import 忘改 harness」的坑。
import * as voiceAsr from '../src/voice-asr.js';
// 撤回留档（2026-11-18 bridge 新增 `appendRecallArchive`）：bridge.js 从 ./recall-archive.js 导入。
// 该模块只写本地 jsonl（无自动回复、不外发），纯函数、无顶层副作用，可直连真实模块。
// 漏注入→ vm 里 `appendRecallArchive is not defined`，G5 / G5e 整套假红（本坑第六次复发）。
import * as recallArchive from '../src/recall-archive.js';
// 视频理解（2026-11-10 并行工作区给 bridge 新增 buildVideoNudge / pickBestVideoMedia /
// videoMediaToImageParts，harness 没同步 → G5 假红，本坑第五次复发）。
// video-understand 只做纯函数拼提示 + 委托 video-frames 抽帧，无顶层副作用，可直连。
import * as videoUnderstand from '../src/video-understand.js';
// 真睡判定（2026-11-27）：bridge 顶层 import isDeepSleep / shouldSuppressWake。纯函数，直连。
import * as deepSleepLib from '../src/deep-sleep-lib.js';
// 情绪自评 / 语义复核影子 / 外部内容净化（2026-11-27 同批新增）：bridge 顶层具名 import，
// 漏注入 → assertBridgeImportsInjected 在 setup 阶段拦下所有 bridge-harness 用例
// （test-modelchain-group-free 就是这样整条跑不起来的）。三个模块顶层都无副作用：
// emotion-semantic 的 store 只在函数内按传入 stateDir 读写，harness 传的是临时目录。
import * as emotionAppraisal from '../src/emotion/emotion-appraisal.js';
import * as emotionSemantic from '../src/emotion/emotion-semantic.js';
import * as webContentGuard from '../src/web-content-guard.js';
// onebot-provider 会真实 import '@snowluma/sdk'，而 harness 刻意用 FakeBot 桩避开真 SDK
// （见下方 SnowLumaWebSocketClient）。所以不加载真模块，改为在 bridgeHarness 内部注入同名桩
// —— FakeBot 是函数内的局部类，模块顶层取不到，桩必须写在 context 里（见 ...spread 处）。
import { unwrap, createTurnCollector } from '../src/dsh/dsh-client.js';
// 2026-11-28：bridge 顶层新增 5 个模块的具名 import（出站文本清洗 / 场景日记 /
// 经验自动反刍 / 身份快照 / projectState 别名）。漏注入会让 assertBridgeImportsInjected
// 在 setup 阶段拦下全部 bridge-harness 用例（test-model-allocation、test-modelchain-group-free
// 就是这样一条断言都跑不起来）。这些模块顶层均无副作用，可直连真实模块。
import * as outgoingText from '../src/outgoing-text.mjs';
import * as sceneDiary from '../src/scene-diary.js';
import * as chatDayArchive from '../src/chat-day-archive.js';
// 2026-12-06：日记引用归属闸门 + 素材分层采样（bridge 顶层新增 4 个符号）。
// 两个模块顶层无副作用（纯函数导出），直连真实模块即可。漏注入 → assertBridgeImportsInjected
// 在 setup 阶段拦下整套 bridge-harness，表现像「机制坏了」的假红——同一坑第 N 次复发。
import * as diaryAttributionCheck from '../src/diary-attribution-check.js';
import * as diaryMaterialSampler from '../src/diary-material-sampler.js';
import * as experienceAutoreflect from '../src/experience/experience-autoreflect.js';
// 2026-12-05：睡眠期后台反刍 agent，顶层无副作用，直连真模块。
import * as sleepReflectLib from '../src/sleep-reflect-lib.js';
// 2026-12-05：上游 family 换档（搭子系马甲按一个厂商处理）。
import * as tierFamilyLib from '../src/tier/tier-family-lib.js';
// 2026-12-05：记忆修正层（工作笔记过滤）。
import * as memoryConsolidateLib from '../src/memory/memory-consolidate-lib.js';
// 2026-12-05 第 3 步：离线时间 rollup + 感知种子。
import * as offlineRollupLib from '../src/offline-rollup-lib.js';
// 2026-12-08：bridge 顶层新增 artifact-lib / autonomous-permission-lib 的具名 import，
// harness 漏注入会让 assertBridgeImportsInjected 在 setup 阶段拦下全部用例（test-memory-incremental
// 就是这样整条跑不起来的）。两个模块顶层无副作用，直连真模块。
import * as artifactLib from '../src/artifact-lib.js';
import * as autonomousPermissionLib from '../src/autonomous/autonomous-permission-lib.js';
// 2026-12-08：引用行的相对时间（bridge 顶层 import formatQuoteAge）。
// 纯函数、顶层无副作用，直连真模块；漏注入会让 assertBridgeImportsInjected 拦下整套用例。
import * as quoteMeta from '../src/quote-meta.js';
// 2026-12-08：bridge 顶层 import interestSeedsStatus（兴趣种子保鲜判定）。
// 纯函数、顶层无副作用；漏注入同样会让 assertBridgeImportsInjected 拦下整套用例。
import * as autonomousInterestLib from '../src/autonomous/autonomous-interest-lib.js';
// 2026-12-05 T2：体验层只读投影（控制台「它的一天」）。
import * as autonomousViewLib from '../src/autonomous/autonomous-view-lib.js';
// 2026-12-05 T8：资源降频判定（纯函数无副作用，直连真模块）。
import * as autonomousResourceLib from '../src/autonomous/autonomous-resource-lib.js';
// 2026-12-05 T9：分层回归只读门禁（纯函数，顶层无副作用，直连真模块）。
import * as autonomousRegressionLib from '../src/autonomous/autonomous-regression-lib.js';
import * as identitySnapshotLib from '../src/identity/identity-snapshot-lib.js';
// 2026-12-10 P0 小吉本体化：本体锚点（纯本地读文件、零副作用），bridge.js 每轮注入用。
import * as soulAnchorLib from '../src/soul-anchor-lib.js';
// 2026-12-02：积分表格/守卫/浣熊账单链（本会话新增）的命名 import，顶层无副作用，直连真模块。
import * as raccoonUsage from '../src/raccoon/raccoon-usage.mjs';
import * as creditGuardian from '../src/credit-guardian.mjs';
// 2026-12-05：本地账本昨日用量（零探针），bridge.js daily-brief 新增 import，纯函数无副作用直连。
import * as localUsage from '../src/local-usage.mjs';
// 视频合成（2026-12-02 bridge 新增 `import { imagesToVideo } from './slideshow-video.js'`）：
// 该模块顶层只 import node:fs/os/path/child_process，ffmpeg 只在调用时才解析（resolveFfmpeg 是 async 函数），
// 顶层无副作用，可直连真实模块。漏注入 → vm 里 `imagesToVideo is not defined`，
// assertBridgeImportsInjected 在 setup 阶段拦下所有 bridge-harness 用例。
import * as slideshowVideo from '../src/slideshow-video.js';
// 天翼签到调度（2026-12-03 bridge 新增 7 个具名 import：BOOT_DELAY_MS / CHECKIN_TICK_MS /
// decide / msUntilNextDailyWindow / notaskBeforeWindow / stampSaysDone / utc8DayKey）。
// 全是纯函数与常量，顶层无副作用，可直连真实模块。漏注入同上，会把整套用例打红。
import * as checkinSchedule from '../src/teleagent-checkin-schedule.mjs';
// 豆包签到调度（2026-12-05）：bridge 具名 import 7 个符号且全用别名（避免与 teleagent 撞名），
// assertBridgeImportsInjected 按导入名核对，所以别名必须逐个显式补进 context。
import * as doubaoCheckinSchedule from '../src/doubao-checkin-schedule.mjs';
// 链条频率闸（2026-12-05）：bridge 用别名导入 6 个符号，自检按导入名核对，逐个显式注入。
import * as chainRateLimit from '../src/chain-rate-limit.mjs';
// 2026-12-08：归档后隐藏 projcache 投影（bridge 顶层 3 个具名 import，全用别名）。
// shouldHideProjection 纯判定 / HOME_SESSION_ID 常量，直连；hideProjection 会真 move
// ~/.dsh/storages/session_projcache 下的文件，白盒沙箱里必须桩掉（否则改动真实家目录）。
// assertBridgeImportsInjected 按 bridge.js 的导入名核对，3 个别名须逐个显式挂上。
import * as projcacheHide from '../scripts/lib-projcache-hide.mjs';
// 2026-12-11 补：这些模块的命名导出必须进沙箱，否则 assertBridgeImportsInjected 整轮抛错。
import * as textSplit from '../src/text/text-split.js';
import * as disposerRegistry from '../src/disposer-registry.js';
import * as faultsLib from '../src/faults.js';
import * as quoteData from '../src/quote-data.js';
import * as turnGate from '../src/turn-gate.js';
import * as outboundShape from '../src/outbound/outbound-shape.js';
import * as identityGuard from '../src/identity/identity-guard.js';
import * as lateNoteLib from '../src/late-note.js';
import * as absenceNote from '../src/absence-note.js';
import * as identityEcho from '../src/identity/identity-echo.js';
import * as planShadow from '../src/plan/plan-shadow.js';
import * as pureHelpers from '../src/pure-helpers.js';
import * as checkinOrchestrator from '../src/checkin-orchestrator.js';
import * as checkinDomains from '../src/checkin-domains.js';
import * as promptTemplates from '../src/prompt-templates.js';
import * as viewedImageMemory from '../src/viewed-image-memory-lib.js';
import * as autoViewedImage from '../src/auto-viewed-image-lib.js';
import * as memoryDomain from '../src/memory/memory-domain.js';
// C10 印象带证据（2026-12-11）：bridge 顶层 import normalizeTraits / renderTraitLine。
import * as impressionTrait from '../src/impression-trait.js';
// 2026-12-11 视觉退避/配置/预热/网关错误识别外移：bridge 顶层 import 的符号都要注入沙箱。
import * as visionTierBackoff from '../src/vision/vision-tier-backoff.js';
import * as visionConfig from '../src/vision/vision-config.js';
// 2026-12-11：IMAGE_DESCRIBE 配置解析外移到 image-describe-config.js。
import * as imageDescribeConfig from '../src/image-describe-config.js';
import * as visionPrompts from '../src/vision/vision-prompts.js';
import * as visionWarm from '../src/vision/vision-warm.js';
import * as gatewayBodyError from '../src/gateway/gateway-body-error.js';
import * as socialMediaDomain from '../src/social/social-media-domain.js';
import * as emotionDomain from '../src/emotion/emotion-domain.js';
import * as appStateLib from '../src/app-state.js';
import { buildHarnessContext } from './audit-harness-context.mjs';
import { buildHarnessSource } from './audit-harness-source.mjs';

// 审计临时目录注册表：集中兜底清理，避免每次 bridgeHarness 都挂一个 exit 监听器
// （否则单进程多次调用会触发 MaxListeners 警告）。进程退出时统一删除，与既有 close() 互不冲突。
const _auditTempDirs = new Set();
process.once('exit', () => { for (const d of _auditTempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

const root = fileURLToPath(new URL('..', import.meta.url));
/**
 * 机器检查「bridge.js 的每个命名 import 是否都注入进了 vm」。
 *
 * 为什么需要：这条坑已复发三次——findRepeat(复读拦截)、createEmotionStore(情绪)、
 * createMindStore(心念)。每次表现都是「测试崩了」而不是「断言失败」，很容易被
 * 误判成机制本身有 bug，白花时间排查。靠记性维护清单不可靠，改成每次跑都查。
 *
 * 只查 `import { ... } from` 的命名导入；默认导入/命名空间导入不查（不是每个都用得到）。
 * 允许用 `globals` 覆盖成桩，只要名字在 context 里有值就算注入成功。
 */
function assertBridgeImportsInjected(root, context) {
  const src = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');
  const re = /^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm;
  const missing = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    const spec = m[1].trim();
    if (!spec.startsWith('{')) continue;
    const names = spec.replace(/[{}]/g, '').split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.split(/\s+as\s+/).pop().trim());
    for (const n of names) {
      if (!(n in context)) missing.push(`${n}  ← ${m[2]}`);
    }
  }
  if (missing.length) {
    throw new Error(
      `audit-bridge-harness 漏注入 bridge.js 的 import（${missing.length} 个）：\n  `
      + `${missing.join('\n  ')}\n`
      + '→ 在 harness 顶部 import 对应模块，spread 进 vm.createContext 的对象里；'
      + '有副作用的 store 用桩（参考 createPeopleEmotion / createMindStore）。'
    );
  }
}

export async function bridgeHarness({ config = {}, savedState, files = {}, globals = {} } = {}) {
  // 2026-12-17：孤儿保护。测试用例一旦卡在等端口/等唤醒上，进程就一直挂着，而它 import 的
  // src/* 会按模块目录算出正式 state 目录（现场 pid 17216 挂了 8 分钟，每 20 秒往正式
  // bridge.log 刷一轮挂载日志）。日志落点已按入口分流，这里再补一道保险：实例超时直接退。
  // 10 分钟对现有用例足够（最慢的 test-audit-bridge 约 3 分钟），要更长用 HARNESS_MAX_MINUTES。
  const harnessDeadlineMs = Math.max(1, Number(process.env.HARNESS_MAX_MINUTES || 10)) * 60_000;
  const orphanGuard = setTimeout(() => {
    console.error(`[harness] 超过 ${harnessDeadlineMs / 60_000} 分钟未结束，强制退出（疑似卡在等待上；已设 HARNESS_MAX_MINUTES 可调）`);
    process.exit(124);
  }, harnessDeadlineMs);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-audit-bridge-'));
  _auditTempDirs.add(temp); // 注册到模块级兜底清理集合（进程退出时统一删除，避免泄漏）
  fs.mkdirSync(path.join(temp, 'src'));
  fs.mkdirSync(path.join(temp, 'state'));
  // 2026-12-18：对话日档落点也钉到临时目录。chat-day-archive 以前把 ROOT 写成模块级常量，
  // 不认这里的临时 state，测试跑起来照样往生产 D:/qq-bridge/state/chat-days 追加 fixture 行
  // （实测 12-17 一天混进 955 条）。现在那边改成按调用时解析，这里给个只对本实例生效的覆盖。
  const prevChatDayDir = globalThis.__QQ_CHAT_DAY_DIR;
  globalThis.__QQ_CHAT_DAY_DIR = path.join(temp, 'state/chat-days');
  // 三钉：测试会传真实 config 把上面的桩值整个覆盖，真跑 stage 就会连生产 DSH、抢生产 3100 端口。
  // 所以先 spread 造出 fixture，再逐键钉死（写成重复键会被 eslint no-dupe-keys 拦下）。
  const fixtureConfig = {
    dsh: { authToken: 'fixture-only' }, ownerQQ: 123,
    allow: { private: ['123'], groups: ['456'] }, consolePort: 0,
    consoleToken: 'fixture-console-token', slang: { enabled: false }, ...config,
  };
  fixtureConfig.dsh = { ...(config.dsh ?? {}), baseUrl: 'http://127.0.0.1:1', authToken: 'fixture-only' };
  fixtureConfig.consolePort = 0;
  // onebot 同理：真实 config 里 wsUrl 指着生产 3001，真跑 stage-01 会连上去。
  fixtureConfig.onebot = { wsUrl: 'ws://127.0.0.1:1', httpUrl: 'http://127.0.0.1:1', accessToken: '' };
  // snowluma 才是实际生效的那份：loadConfig 只认 cfg.snowluma（默认 ws://127.0.0.1:3001），
  // cfg.onebot 连键都不产出 —— 只钉 onebot 等于没钉，R1 的 closed-agent 发送会打到本机 3001 真 OneBot
  // （实测回 unauthorized）。这里把 snowluma 一起钉死。
  fixtureConfig.snowluma = { wsUrl: 'ws://127.0.0.1:1', httpUrl: 'http://127.0.0.1:1', accessToken: '' };
  fs.writeFileSync(path.join(temp, 'config.json'), JSON.stringify(fixtureConfig));
  if (savedState) fs.writeFileSync(path.join(temp, 'state/sessions.json'), JSON.stringify(savedState));
  // 额外状态文件（用于测试"启动时读到损坏/旧版文件"这类路径）。
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(temp, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
  }
  const calls = { created: [], archived: [], renamed: [], sessionItems: [], sent: [], prompts: [], follows: [], cancelled: [], images: [], faces: [], http: [] };
  // 语音发送在桥接里是**直接 fetch 网关**（与文本/表情共用 sendChain，但要自己带 record 段），
  // 所以这里给 VM 注入一个记录型 fetch：既不让测试真的发 QQ 消息，又能断言发出的段内容。
  const fakeFetch = async (url, init = {}) => {
    const body = (() => { try { return JSON.parse(init.body ?? '{}'); } catch { return init.body; } })();
    calls.http.push({ url: String(url), body });
    const action = String(url).split('/').pop();
    // fetch_custom_face_detail：同步收藏表情的 HTTP 兜底路径要拿到**数组**（WS 失败时用）。
    if (action === 'fetch_custom_face_detail') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          retcode: 0,
          data: [{ emoji_id: 'http-fixture-sticker', resId: 'http-fixture-sticker', url: 'https://public.invalid/http-sticker', md5: 'AABBCCDDEEFF00112233445566778899', desc: 'HTTP 兜底表情' }]
        })
      };
    }
    if (action === 'fetch_ptt_text') {
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { text: 'fixture-transcript' } }) };
    }
    // get_stranger_info：会话标题 = QQ 账号名（2026-11-05）要用它取备注/昵称。
    // 网关真实返回是 { retcode: 0, data: { user_id, nickname, remark } }。
    if (action === 'get_stranger_info') {
      const uid = String(body?.user_id ?? '');
      const names = { '1016074470': { nickname: '大叔', remark: '大叔' }, '768819321': { nickname: 'RiverStyx', remark: '' } };
      const hit = names[uid] || { nickname: `路人${uid}`, remark: '' };
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { user_id: Number(uid), ...hit } }) };
    }
    // get_group_info：群名（标题兜底）—— 只回名字，禁言字段留空。
    if (action === 'get_group_info') {
      const gid = String(body?.group_id ?? '');
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { group_id: Number(gid), group_name: 'fixture群', shut_up_timestamp: 0, group_all_shut: 0 } }) };
    }
    // get_msg：语音落地校验用 —— 回一个带 record 段的消息，模拟真实网关
    if (action === 'get_msg') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          retcode: 0,
          data: { message_id: 9001, message: [{ type: 'record', data: { file: 'fixture-record.amr', duration: 3 } }] }
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 9001 } }) };
  };
  const success = (value) => ({ result: { ok: true, value } });
  // 拆出去的一次性模块（bridge-onebot-send / send-generated-image 等）是在真实 ESM 里跑的，
  // 里面的 `fetch` 解析到 Node 全局，拿不到 vm context 注入的桩 —— 症状是 R1/R2 报「fetch failed」，
  // 真去连了 config 里的死端口（拆分前这些代码在 vm 里，fetch 就是上面的 fakeFetch）。
  // 这里做进程级替换，close() 里恢复原值。
  const realFetch = globalThis.fetch;
  globalThis.fetch = globals.fetch ?? fakeFetch;
  const api = {
    events: { follow: (id) => calls.follows.push(id) },
    // settings.describe 的默认桩：没有 qq-mode 命名空间 ⇒ refreshMode() 回退到本地 mode.json。
    // 测试可覆盖它来验证「DSH 设置里的空 ownerQQ 不得覆盖 config.json」等契约。
    settings: {
      describe: async () => success({ namespaces: [] }),
      update: async () => success({ updated: true })
    },
    workspace: {
      create: async () => success({ created: false, workspace: { workspaceId: 'fixture-workspace' } }),
      archiveSession: async ({ sessionId }) => { calls.archived.push(sessionId); return success({}); },
    },
    sessions: {
      create: async (params) => { calls.created.push(params); return success({ sessionId: `fixture-${calls.created.length}` }); },
      selectModel: async () => success({ selected: { provider: 'fixture', model: 'fixture' } }),
      prompt: async (params) => { calls.prompts.push(params); return success({}); },
      // 会话标题（2026-11-05）：rename 记在 calls.renamed，list 回 calls.sessionItems，
      // 让「标题对账」这类逻辑可以在 VM 里断言，而不必连真的 DSH。
      rename: async ({ sessionId, title }) => { calls.renamed.push({ sessionId, title }); return success({}); },
      list: async () => success({ items: calls.sessionItems.slice() }),
    },
    respond: async () => success({}),
    stopSessionWork: async (sessionId) => { calls.cancelled.push(sessionId); return { removed: 0 }; },
    callUnary: async (method, params) => { calls.cancelled.push({ method, params }); return success({ accepted: true }); },
  };
  class FakeBot {
    // OneBot 提供商抽象层（2026-11-10）：bridge 现在通过 createOneBotClient({cfg}) 取客户端，
    // 不再直接 new SnowLumaWebSocketClient。下面把这些回调/查询方法补成 no-op，
    // 让 vm 里的 main() 能完整跑完初始化（不补就是 `bot.onPrivateMessage is not a function`）。
    on() {}
    onEvent() {}
    onBotStatus() {}
    onPrivateMessage() {}
    onGroupMessage() {}
    onNotice() {}
    async connect() {}
    async close() {}
    async raw() { return { status: 'ok', retcode: 0, data: null }; }
    async getLoginInfo() { return { user_id: 10000, nickname: 'fixture-bot' }; }
    async getMessage() { return { status: 'ok', retcode: 0, data: null }; }
    async getGroupMemberInfo({ user_id: userId, group_id: groupId } = {}) {
      return { status: 'ok', retcode: 0, data: { user_id: userId, group_id: groupId, nickname: 'fixture', role: 'member' } };
    }
    async getGroupMemberList({ group_id: groupId } = {}) {
      return {
        status: 'ok', retcode: 0,
        data: [
          { user_id: 111, group_id: groupId, nickname: '小明', card: '小明', role: 'member' },
          { user_id: 222, group_id: groupId, nickname: '路人', card: '' },
          { user_id: 123, group_id: groupId, nickname: '管理员', card: '群主', role: 'owner' }
        ]
      };
    }
    async sendPrivateMessage(id, text) { calls.sent.push({ kind: 'private', id, text }); }
    async sendGroupMessage(id, text) { calls.sent.push({ kind: 'group', id, text }); }
    async getImage({ file }) {
      calls.images.push(file);
      // Valid 1 × 1 PNG, supplied entirely in memory by the fixture gateway.
      return { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=' };
    }
    async fetchFaceEntity(id) { calls.faces.push(id); return null; }
    async request(action, params = {}) {
      // 群成员列表：v2 读工具 qq_get_group_members 会用到（含 WS 不可用时的 HTTP 兜底路径）。
      if (action === 'get_group_member_list') {
        return {
          status: 'ok', retcode: 0,
          data: [
            { user_id: 111, nickname: '小明', card: '小明', role: 'member' },
            { user_id: 222, nickname: '路人', card: '' },
            { user_id: 123, nickname: '管理员', card: '群主', role: 'owner' }
          ]
        };
      }
      return { status: 'ok', retcode: 0, data: [{ emoji_id: 'fixture-sticker', url: 'https://public.invalid/sticker' }] };
    }
  }
const source = buildHarnessSource(
{
  fs, path, pathToFileURL, root, temp
});
  const timers = new Set();
const spawnCalls = [];
  // 自动派生：扫 bridge.js 的具名 import，把对应模块整份注入 context。
  // 背景：手工清单必然落后 —— 12-11 补过 30 个名字，12-14 bridge.js 又新增 message-segments 等依赖，
  // 每次落后都表现为「测试文件存在、但从没跑通过」。清单改成自动派生，assert 只兜底真正取不到的。
  const autoMods = {};
  {
    const src = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');
    for (const m of src.matchAll(/^import\s+\{([\s\S]*?)\}\s+from\s+'(\.{1,2}\/[^']+)';/gm)) {
      const spec = m[2];
      const abs = path.resolve(root, 'src', spec);
      try {
        const mod = await import(pathToFileURL(abs).href);
        // 必须按 import 列表逐名映射：bridge.js 有 `appendEpisode as appendEpisodeRow` 这类改名，
        // 直接 Object.assign(mod) 只会注入模块原名，assert 查的是本地别名，照样报缺。
        for (const raw of m[1].split(',')) {
          const t = raw.trim();
          if (!t) continue;
          const [orig, alias] = t.split(/\s+as\s+/).map((s) => s.trim());
          const local = alias || orig;
          if (orig in mod) autoMods[local] = mod[orig];
        }
      } catch (e) { if (process.env.KB_DEBUG_HARNESS) console.error('[autoMods] ' + spec + ' → ' + e.message); }
    }
    // 2026-12-16：`import * as X from './x.js'` 也要注入（autoMods 上面只扫具名 import）。
    // 症状：vm 里 `bootstrap is not defined` / `stageNS17 is not defined`。
    for (const m of src.matchAll(/^import\s+\*\s+as\s+(\w+)\s+from\s+'(\.{1,2}\/[^']+)';/gm)) {
      const [, local, spec] = m;
      if (local in autoMods) continue;
      try {
        autoMods[local] = await import(pathToFileURL(path.resolve(root, 'src', spec)).href);
      } catch (e) { if (process.env.KB_DEBUG_HARNESS) console.error('[autoMods:*] ' + spec + ' → ' + e.message); }
    }
  }
  // 2026-12-16：第 170~173 刀后 bridge.js 的 main() = 16 个 `stageNSxx.runStageXX(S)` + 6 个 installWiringNN()，
  // 而白盒要的 API 面（resolveModelChain / handleModelFailure / startConsoleServer / setPresets…）
  // 已经全部从 bridge.js 顶层搬进 stage、由 stage 装配到 S 上。所以必须真注入 stage 模块，
  // 桩掉就只剩空壳（症状：`bridge.setPresets is not a function`）。副作用靠三钉 + context 桩钉死：
  //  ① temp config 的 dsh.baseUrl 强制 127.0.0.1:1（死端口，连不上就快失败，绝不碰生产 50604）
  //  ② consolePort 强制 0（随机端口，不抢生产 3100）
  //  ③ selfHealConfig 桩成 no-op（否则拆分配置里的端口会被"自愈"回生产并落盘）
  const stageMods = {};
  for (const t of ['01', '01b', '02', '02b', '03', '03b', '04', '04b', '05', '06', '06b', '06c', '07', '07b', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17']) {
    try {
      const mod = await import(pathToFileURL(path.join(root, 'src', `bridge-stage-${t}.js`)).href);
      const fnName = `runStage${t}`;
      const orig = mod[fnName];
      // KB_DEBUG_STAGE=1 时逐阶段打点，用来定位"卡在哪个 stage"。
      stageMods[`stageNS${t}`] = typeof orig === 'function' && process.env.KB_DEBUG_STAGE
        ? { ...mod, [fnName]: async (scope) => { console.error('[stage-in]', t); const r = await orig(scope); console.error('[stage-out]', t, r); return r; } }
        : mod;
    } catch (e) {
      if (process.env.KB_DEBUG_HARNESS) console.error('[stage] ' + t + ' → ' + e.message);
      stageMods[`stageNS${t}`] = { [`runStage${t}`]: async () => false };
    }
  }
  // stage-01 / 01b = QQ 网关 + DSH 事件流：会连 onebot、连 DSH（还会走端口自愈把死端口改回生产），
  // 且事件流断线是重连循环 —— 真跑就永远不返回（12-16 实测卡在 01、日志出现 401 + 重连）。
  // 白盒用例都不需要网关，单独桩成惰性。
  stageMods.stageNS01 = { runStage01: async () => false };
  stageMods.stageNS01b = { runStage01b: async () => false };

const context = await buildHarnessContext(
{
  FakeBot, absenceNote, affinity, affinityAxes, affinitySemantic, aiSentLib, api, appStateLib,
  artifactLib, autoMods, autoViewedImage, autonomousAttentionLib, autonomousClockLib, autonomousInterestLib, autonomousPermissionLib, autonomousRegressionLib,
  autonomousResourceLib, autonomousViewLib, balanceGuard, bridgePure, chainRateLimit, chatDayArchive, checkinDomains, checkinOrchestrator,
  checkinSchedule, closing, configSelfHeal, constitutionLib, contextLib, createTurnCollector, creditGuardian, creditTable,
  crypto, dailyDigest, deepSleepLib, desireLib, diaryAttributionCheck, diaryMaterialSampler, disposerRegistry, dispositionLib,
  doubaoCheckinSchedule, dshClient, dshRecall, dshWorldMemory, dumateCredits, egressGuardLib, emotionAppraisal, emotionDomain,
  emotionLib, emotionModulation, emotionPeople, emotionRead, emotionSemantic, execFile, experienceAutoreflect, experienceFeedback,
  experienceLib, expressionGuard, faceLib, fakeFetch, faultsLib, fileURLToPath, followupLib, foodBank,
  forward, fs, gatewayBodyError, globals, groupBudget, guideLib, historyCatchup, homeLife,
  http, identityEcho, identityGuard, identitySnapshotLib, imageDescribeConfig, impressionTrait, intimacyCurve, intimacyEmotion,
  keyHint, lateNoteLib, learningLib, lifeLineLib, localUsage, loomyConsoleCredit, markdown, mediaNormalize,
  memoryAffect, memoryCheckup, memoryConsolidateLib, memoryDomain, memoryForgetting, memoryTiers, messageAim, mindLib,
  modelPrices, msPool, offlineRollupLib, organicLib, os, ourMemory, outboundGuard, outboundShape,
  outgoingText, path, peerEmotionState, pendingTopicsLib, permissionLib, persona, piiShield, planShadow,
  presetPrompt, presleepGate, projcacheHide, promptTemplates, pureHelpers, qqModelView, quotaScopePolicy, quoteData,
  quoteMeta, raccoonUsage, recallArchive, relationStance, relationTiers, relationsGraph, relationshipDynamics, relationshipLib,
  repeatGuard, replyQuality, resolveNegativeBondStage, roast, roleCard, runtimeEventBridge, ruptureLib, safeFetch,
  sceneCards, sceneDiary, selfLib, selfSpontaneousLib, sensitive, sessionSummary, slang, slangArchive,
  slangSeed, sleepReflectLib, slideshowVideo, snowlumaConn, socialMediaDomain, soulAnchorLib, spawnCalls, stageMods,
  stateAcl, sticker, systemNotice, taste, textSplit, thoughtHarvestTmp, tierFamilyLib, tierQuality,
  timers, tokenLedger, tokenRenew, topicFreshness, ttsEdge, turnGate, unwrap, videoUnderstand,
  viewedImageMemory, visionConfig, visionPrompts, visionTierBackoff, visionWarm, vm, voiceAsr, voiceLib,
  wait, wakeCooldown, wakeScore, wakeSpeech, webContentGuard, zlib
});
  assertBridgeImportsInjected(root, context);
  // Execute the pure model view in the bridge realm. Its plain-object checks  // should see the same prototypes as real bridge messages, just as in Node.
  const modelViewSource = fs.readFileSync(path.join(root, 'src/qq-model-view.js'), 'utf8').replace(/^export /gm, '');
  vm.runInContext(`Object.assign(globalThis, (() => { ${modelViewSource}\nreturn { compactModelMessage, compactModelData, serializeModelData, describeAge }; })());`, context);
  vm.runInContext(source + '\nglobalThis.auditReady = main();', context);
  const bridge = await context.auditReady;
  // 拆分后 setMode/setReady/setPresets 跟着 api 对象走（bridge.api），S 本身上没有。
  // 两个位置都试，缺了不抛 —— 是装配细节，不该让整份用例死在这一行。
  const face = bridge?.api ?? bridge ?? {};
  (face.setPresets ?? bridge?.setPresets)?.call(face, ['standard', 'qq-chat', 'qq-chat-v2']);
  (face.setReady ?? bridge?.setReady)?.call(face, true);
  // 上面两行是拆分前的做法（桩 api 上有 setPresets/setReady）。现在 S.api 是 stage-07 用真的
  // NodeApiClient 建的，没有这两个方法 —— 等于 no-op：dshReady 一直 false，refreshMode 不覆盖
  // ownerQQ（R6）、唤醒补发被 dshReady 闸掉（R4）。直接写 S 兜底。
  bridgeState.S.dshReady = true;
  bridgeState.S.dshPresetIds = ['standard', 'qq-chat', 'qq-chat-v2'];
  bridgeState.S.dshDefaultPreset = 'standard';
  // 拆分后的补装配（freshAngle / deliverWake / api 调用面 / compactRepeatBlocks）见 audit-harness-glue.mjs，
  // 单独一个文件是为了不把 harness 顶过 1200 行上限。
  // 测试用 globals.safeFetchBuffer 换掉下载实现：fetchOneBotImage / sendStickerV2 都搬进了 stage，
  // 捕获的是模块里 import 的真实现，globals 桩够不着（症状：CDN 地址从没被请求、sticker 取不到字节）。
  // stage-15 里改成 `scope.safeFetchBuffer || 真实现`，这里把桩挂到 S 上，懒装配时会取到它。
  if (globals?.safeFetchBuffer) bridgeState.S.safeFetchBuffer = globals.safeFetchBuffer;
  // 测试可用 globals.botStub 注入自定义 bot 实例（如模拟 WS 断线的 WsDownBot）；
  // 没传才回退默认 FakeBot。不传时 S.bot 仍由 glue 的「缺才补」逻辑挂 FakeBot。
  await glueSplitAssembly({ S: bridgeState.S, apiStub: api, botStub: globals?.botStub ?? new FakeBot(), safeFetchBufferStub: globals.safeFetchBuffer });
  // getter 字段（S 上 defineProperties 挂的）展开会被求值成快照，测试里是当函数调的（h.modelSelectionEpoch()），
  // 所以按老清单的写法显式包一层。
  // R5 的 trackTurnEvent 现场装配已搬到 glue（harness 顶到 1200 行软线），这里只留一个惰性入口。
  const makeTrackTurnEvent = () => makeTrackTurnEventInGlue(bridgeState.S);
  const harnessApi = {
    // 前置：独立模块纯函数（S 上没挂的那些），同名键随后被 ...bridge 覆盖
    ...harX00, ...harX01, ...harX02, ...harX03, ...harX04, ...harX05, ...harX06, ...harX07, ...harX08, ...harX09, ...harX10, ...harX11, ...harX12, ...harX13, ...harX14, ...harX15, ...harX16, ...harX17, ...harX18, ...harX19, ...harX20, ...harX21, ...harX22, ...harX23,
    ...islandsPeel1, ...bridgePure, ...bridgePureUtilsMore, ...bridgeState, ...bridge,
    // 2026-12-17：拆分后这三个模块只被 stage 直接 import，白盒返回面漏了 spread，
    // h.extractMediaFromSegments / h.getInitialPrompt 于是 undefined（test-qq-model-view / test-v2-initial-prompt 红）。
    ...msgSeg, ...islandsPeel2,
    modelSelectionEpoch: () => bridge?.modelSelectionEpoch,
    autoPromotionPlan: () => bridge?.autoPromotionPlan,
    // getMode：控制台路由表里挂的是 `() => scope.currentMode` 的 getter，S 上没这个键，测试要按函数调。
    getMode: () => bridgeState.S.currentMode,
    // 收尾提醒：生产在 stage-01（白盒被桩）里装配，return 字面量求值时它还不在 S 上，
    // 由 glue ①d 现场装配；这里转成活引用（否则字面量展开成 undefined）。
    buildWakeReminderPromptV2: (...a) => bridgeState.S.buildWakeReminderPromptV2(...a),
    // 原清单里 setMode/setReady/setPresets/resetEpoch 是 harness 侧 api 对象的桩方法。
    // 拆分后 S.api 由 stage-07 用**真的** NodeApiClient 建（harness 注入的 vm 版 api 桩根本没被用上，
    // h.api.setMode 实测 undefined），而 mode/ready 这些状态住在 S 上（stage 里一律读 scope.xxx）。
    // 所以这里必须直接写 S，否则是死桩：/api/status 仍报 'chat'，R1/R2/R8/R10/R15 全部 403。
    setMode: (v) => { bridgeState.S.currentMode = v; bridge.api?.setMode?.(v); },
    setReady: (v) => { bridgeState.S.dshReady = v; bridge.api?.setReady?.(v); },
    setPresets: (v) => { bridgeState.S.dshPresetIds = v; bridgeState.S.dshDefaultPreset = 'standard'; bridge.api?.setPresets?.(v); },
    resetEpoch: () => { bridgeState.S.sessionEpoch = (bridgeState.S.sessionEpoch ?? 0) + 1; bridge.api?.resetEpoch?.(); },
    // 机器人自己的昵称/QQ：生产由 stage-01b 从 bot login 写 scope.selfDisplayName/selfUserId（白盒 01b 被桩，永远是 ''），
    // 而 selfIdentityTextV2 是懒装配、把这两个值**按值**捕获进闭包 —— 所以要改值必须同时清 impl，否则读到旧值。
    setSelfIdentity: (name, id) => {
      bridgeState.S.selfDisplayName = String(name ?? '').trim();
      bridgeState.S.selfUserId = String(id ?? '');
      bridgeState.S.selfIdentityTextV2Impl = null;
    },
    // R16：appendSocialV2Message 只在 stage-01（白盒里被桩掉）作用域里，S 上没有；
    // 但它就是 getSocialMediaDomain().appendSocialV2Message 的薄包装（stage-15 挂的），直接转发。
    appendSocialV2Message: (...args) => bridge?.getSocialMediaDomain?.()?.appendSocialV2Message?.(...args),
    trackTurnEvent: (sessionId, event) => makeTrackTurnEvent()(sessionId, event),
    // 2026-12-19 白盒补口：stage-03 的 `applyProbeResult` 是那里的局部 const（只直接喂给 quota-monitor），
    // 从来没挂到 S 上，于是 test-probe-gate 一调 h.applyProbeResult 就 TypeError。
    // 这里按 stage-03 同一份依赖清单重建（依赖全取 S 上的活引用，不另抄实现）。
    // releaseDailyPause 在 S 上缺（同一批工厂化的薄包装没挂上去），用真工厂 createReleaseDailyPause 现装配。
    applyProbeResult: (target, r, probe) => {
      const S0 = bridgeState.S;
      if (!S0.__harnessApplyProbeResult) {
        const releaseDailyPause = (...a) => createReleaseDailyPause({
          log: S0.log ?? (() => {}),
          saveModelPause: S0.saveModelPause,
          getModelPausedUntil: () => S0.modelPausedUntil,
          setModelPausedUntil: (v) => { S0.modelPausedUntil = v; },
          getModelPauseReason: () => S0.modelPauseReason,
          setModelPauseReason: (v) => { S0.modelPauseReason = v; },
        })(...a);
        S0.__harnessApplyProbeResult = createQuotaProbe({
          quarantineTier: (...a) => S0.quarantineTier(...a),
          quarantineTierUntil: (...a) => S0.quarantineTierUntil(...a),
          releaseTierQuarantine: (...a) => S0.releaseTierQuarantine(...a),
          releaseDailyPause,
          QUOTA_USAGE_BLOCK_RATIO: S0.QUOTA_USAGE_BLOCK_RATIO,
          QUOTA_POOL_BACKED_PROVIDERS: S0.QUOTA_POOL_BACKED_PROVIDERS,
          QUOTA_REQ_HARDCAP_RATIO: S0.QUOTA_REQ_HARDCAP_RATIO,
          isProtectedProvider: (...a) => S0.isProtectedProvider(...a),
          QUOTA_USAGE_WARN_RATIO: S0.QUOTA_USAGE_WARN_RATIO,
        }).applyProbeResult;
      }
      return S0.__harnessApplyProbeResult(target, r, probe);
    },
    // 同一批搬出：loadModelChainState/saveModelChainState 也只在 stage 里装配，没挂 S。
    // test-probe-gate 要读「隔离/失败计数落盘后再回灌」这条路径，这里按工厂同一份依赖清单现装配。
    loadModelChainState: (...a) => {
      const S0 = bridgeState.S;
      if (!S0.__harnessModelChainState) {
        S0.__harnessModelChainState = createModelChainState({
          smartRegulateCfg: S0.smartRegulateCfg,
          resolveModelChain: S0.resolveModelChain,
          chainSignature: S0.chainSignature,
          schedulePromotionExpiry: S0.schedulePromotionExpiry,
          MODEL_CHAIN_STATE_PATH: S0.MODEL_CHAIN_STATE_PATH,
          isProtectedProvider: S0.isProtectedProvider,
          VISION_BLIND_TIERS: S0.VISION_BLIND_TIERS,
        });
      }
      return S0.__harnessModelChainState.loadModelChainState(...a);
    },
    saveModelChainState: (...a) => {
      const S0 = bridgeState.S;
      if (!S0.__harnessModelChainState) {
        S0.__harnessModelChainState = createModelChainState({
          smartRegulateCfg: S0.smartRegulateCfg,
          resolveModelChain: S0.resolveModelChain,
          chainSignature: S0.chainSignature,
          schedulePromotionExpiry: S0.schedulePromotionExpiry,
          MODEL_CHAIN_STATE_PATH: S0.MODEL_CHAIN_STATE_PATH,
          isProtectedProvider: S0.isProtectedProvider,
          VISION_BLIND_TIERS: S0.VISION_BLIND_TIERS,
        });
      }
      return S0.__harnessModelChainState.saveModelChainState(...a);
    },
    calls, temp, async close() {
    clearTimeout(orphanGuard); // 正常收尾就把孤儿保护摘掉，别让 10 分钟的定时器拖着进程不退出
    // 摘掉对话日档的临时落点（只回退自己设的那一份，别误清新实例的）。
    if (globalThis.__QQ_CHAT_DAY_DIR === path.join(temp, 'state/chat-days')) {
      if (prevChatDayDir) globalThis.__QQ_CHAT_DAY_DIR = prevChatDayDir;
      else delete globalThis.__QQ_CHAT_DAY_DIR;
    }
    // 恢复进程级 fetch（见上面 fakeFetch 附近的说明）。
    if (globalThis.fetch !== realFetch) globalThis.fetch = realFetch;
    for (const timer of timers) clearTimeout(timer);
    // bridge.js 启动时会对 config.json 挂 fs.watchFile（生产里是守护进程的正常行为）。
    // fs.watchFile 的 StatWatcher 会一直占着事件循环：不 unwatch 的话，每个 harness 实例
    // 都漏一个，测试跑完进程不退出 → 被外层 timeout SIGTERM → 误报红。这里按各自的
    // temp/config.json 精确摘掉（各 harness 的临时目录不同，不会误伤别的实例）。
    try { fs.unwatchFile(path.join(temp, 'config.json')); } catch {}
    // unwatchFile 之后 StatWatcher 句柄不是立刻释放（watchFile 轮询间隔 1500ms），
    // 紧接着 rmSync 会偶发 EPERM（Windows）。给足重试窗口，别把临时目录残留当红。
    try {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    } catch (e) {
      if (e.code !== 'EPERM' && e.code !== 'EBUSY' && e.code !== 'ENOTEMPTY') throw e;
    }
  } };
  return attachLiveState(harnessApi);
}

// 2026-12-17：`state` 是 bridge.js 用 Object.defineProperties 挂在 S 上的 getter，展开成对象字面量时
// 会被求值成**当时的快照**；而 harness 把 `return {...}` 注入在 main 中段，那一刻 state 还没落到 S 上，
// 于是 h.state 整个键都缺（test-audit-bridge 一批用例红在 reading 'sessionPolicies'）。
// 用 defineProperty 保留活引用（saveState/reset 会替换 S.state 整个对象）。
function attachLiveState(api) {
  Object.defineProperty(api, 'state', { get: () => bridgeState.S.state, configurable: true });
  return api;
}

// ── 独立自检模式：node scripts/audit-bridge-harness.mjs ──────────────────
// 只做一件事：确认 bridge.js 的每个命名 import 都已注入 harness（assertBridgeImportsInjected）。
// 为什么要有这个独立入口：主回归里 G5/G5e 等组也会碰 harness，漏注入时它们会红，
// 但报出来的是「某测试退出码非 0」，定位要绕一圈才找得到根因；这里给出点名到具体符号的
// 直接信号。判据仍是同一份 assertBridgeImportsInjected —— 不另抄一份判据（抄两份必然漂移）。
const _isDirectRun = (() => {
  try { return Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url; }
  catch { return false; }
})();
if (_isDirectRun) {
  try {
    const h = await bridgeHarness({ config: {} });
    await h.close();
    console.log('✅ harness 注入清单与 bridge.js 一致（assertBridgeImportsInjected 通过）');
  } catch (e) {
    console.error('❌ harness 注入自检失败：\n' + String(e?.message || e));
    process.exit(1);
  }
}
