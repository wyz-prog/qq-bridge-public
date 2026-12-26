import * as stageNS06b from './bridge-stage-06b.js';
import * as stageNS06c from './bridge-stage-06c.js';
import { createProbeDshPort } from './bridge-probe-dsh-port.js';
import { default as http } from 'node:http';
import { log } from './bridge-log.js';
import { spawn, execFile } from 'node:child_process';
import { default as path } from 'node:path';
import { createCheckDshOnce } from './dsh/dsh-health-check.js';
import { recordDshUnavailable } from './dsh/dsh-snapshot.js';
import { faults } from './faults.js';
import { createSnowlumaHealthSnapshot } from './bridge-snowluma-health-snapshot.js';
import { createReportSnowlumaHealth } from './bridge-report-snowluma-health.js';
import { createPollSnowlumaStatus } from './bridge-poll-snowluma-status.js';
import { createStartTraeKeepalive } from './bridge-start-trae-keepalive.js';
import { createStartDiaryInbox } from './bridge-start-diary-inbox.js';
import { diaryInboxDir, appendSceneDiary, todaySH as diaryTodaySH, readSceneDay } from './scene-diary.js';
import { default as fs } from 'node:fs';
import { createBuildDiaryNightPrompt } from './bridge-build-diary-night-prompt.js';
import { buildDayMaterial } from './bridge-islands-peel-1.js';
import { createScheduleDiaryAudit } from './bridge-schedule-diary-audit.js';
import { buildDiaryAuditPrompt } from './bridge-pure-utils.js';
import { collectDiaryQuotes } from './bridge-islands-peel-2.js';
import { createStartDiaryNightWake } from './bridge-diary-wake.js';
import { readDay as readChatDay } from './chat-day-archive.js';
import { createStartLifeConsolidation } from './bridge-start-life-consolidation.js';
import { rebuildLife, resolveLifeConfig } from './life/life-line-lib.js';
// 阶段函数：runStage06（原 D:/qq-bridge-split/src/bridge.js L6952~L8451，共 1500 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage06(scope) {
let dshStallAlerted = false;

  /** 端口活性探测：只用一次 HTTP 请求区分「没进程 / 僵死 / 服务层错」。永不抛，永不超 DSH_PORT_PROBE_MS。 */
  const probeDshPort = createProbeDshPort({ DSH_PORT_PROBE_MS: scope.DSH_PORT_PROBE_MS, api: scope.api, http: http });

  /** 僵死告警：每次事故只报一次，并落到桥接控制台（人统一在那儿看）。 */
  const alertDshStall = (detail) => {
    if (dshStallAlerted) return;
    dshStallAlerted = true;
    const mins = Math.max(1, Math.round((Date.now() - scope.dshFailSince) / 60000));
    log(`🚨 DSH 僵死：端口在听但服务不应答（${detail}），已持续约 ${mins} 分钟。唤醒继续入队，不会丢。`);
    try {
      const g = spawn(process.execPath, [
        path.join(scope.ROOT, 'scripts', 'owner-todo.mjs'), 'add',
        `DSH 僵死（端口在听不应答，约 ${mins} 分钟）`,
        '--why',
        `桥接每 5 秒探 settings.describe，已连续 ${scope.dshFailStreak} 次失败；端口活性探测结论：${detail}。` +
        '这个形态 dsh-guard 不会处理（进程还在、端口还在听），只能人工重启 DSH 桌面。' +
        '桥接侧行为正确：新唤醒全部入队，不会丢；恢复后本告警自动解除。',
        '--option', 'A: 人工重启 DSH 桌面｜B: 先观察 10 分钟，不恢复再动',
        '--priority', 'high',
      ], { cwd: scope.ROOT, detached: true, stdio: 'ignore', windowsHide: true });
      g.unref();
    } catch (error) { log('僵死告警写控制台失败:', error?.message ?? error); }
  };

  // 装配器推迟到首次调用：这一段在 socialV2 初始化之前就跑了，立即传参会踩 TDZ。
  let checkDshOnceImpl = null;
  const checkDshOnce = (...args) => {
    if (!checkDshOnceImpl) checkDshOnceImpl = createCheckDshOnce({ slangWindows: scope.slangWindows, getSocialV2: () => scope.socialV2, getCurrentMode: () => scope.currentMode, getDshPresetIds: () => scope.dshPresetIds, getDshFailStreak: () => scope.dshFailStreak, setDshFailStreak: (v) => { scope.dshFailStreak = v; }, getDshStallAlerted: () => dshStallAlerted, setDshStallAlerted: (v) => { dshStallAlerted = v; }, getDshReady: () => scope.dshReady, setDshReady: (v) => { scope.dshReady = v; }, getLastMode: () => scope.lastMode, setLastMode: (v) => { scope.lastMode = v; }, getWakeRecoverySpawned: () => scope.wakeRecoverySpawned, setWakeRecoverySpawned: (v) => { scope.wakeRecoverySpawned = v; }, getDshFailSince: () => scope.dshFailSince, setDshFailSince: (v) => { scope.dshFailSince = v; }, DSH_PROBE_TIMEOUT_MS: scope.DSH_PROBE_TIMEOUT_MS, DSH_STALL_AFTER: scope.DSH_STALL_AFTER, ROOT: scope.ROOT, STATE_DIR: scope.STATE_DIR, alertDshStall, api: scope.api, cfg: scope.cfg, cleanupSocialForModeChange: scope.cleanupSocialForModeChange, clearAllSocialV2Timers: scope.clearAllSocialV2Timers, currentMode: scope.currentMode, drainAllPromptQueues: scope.drainAllPromptQueues, dshFailSince: scope.dshFailSince, dshFailStreak: scope.dshFailStreak, dshPresetIds: () => scope.dshPresetIds, dshReady: scope.dshReady, dshStallAlerted, flushQueue: scope.flushQueue, intelligentIntegration: scope.intelligentIntegration, lastMode: scope.lastMode, log: log, maybeQueueSlangExtraction: scope.maybeQueueSlangExtraction, path: path, pickVisionTier: scope.pickVisionTier, probeDshPort, reconcileSessionPolicies: scope.reconcileSessionPolicies, recordDshUnavailable: recordDshUnavailable, refreshMode: scope.refreshMode, refreshPresetList: scope.refreshPresetList, scheduleProactiveCheckV2: scope.scheduleProactiveCheckV2, setupSleepTimerV2: scope.setupSleepTimerV2, socialV2: scope.socialV2, spawn: spawn, wakeRecoverySpawned: scope.wakeRecoverySpawned });
    return checkDshOnceImpl(...args);
  };

  // ② 重叠保护：上一轮没回来就跳过本轮，否则卡住时会堆出几十个并发。
  const checkDsh = async () => {
    if (scope.dshProbeInFlight) return;
    scope.dshProbeInFlight = true;
    try {
      // 自愈灯：DSH 探测失败点灯、下次成功自动清灯；错误仍由外层 catch 处理，语义不变。
      await faults.track('dshProbe', 'DSH 探测', checkDshOnce);
    } catch (error) {
      log('DSH 探测异常:', error?.message ?? error);
    } finally {
      scope.dshProbeInFlight = false;
    }
  };
  function startDshWatch() {
    if (scope.dshCheckStarted) return;
    scope.dshCheckStarted = true;
    checkDsh();
    setInterval(checkDsh, 5000);
  }
  scope.startDshWatch = startDshWatch;

  // ── SnowLuma 上游健康：**连上了 ≠ 收得到** ──────────────────────────────────
  //
  // 为什么必须有这一段（这是一个真实存在的、被误诊过的失败形态）：
  // SnowLuma 用原生组件（`native/snowluma-win32-x64.{dll,node}`）挂进 QQ 客户端进程
  // 才能拿到消息，它自己的日志里管这层叫 `[Hook]`。这层会退化：
  //     WARN [Hook] receive path stale: ... silentFor=136193ms; reporting good=false
  // 而 **SnowLuma 进程与它的 OneBot WebSocket 都还活着**。于是桥接这边一切正常：
  // WebSocket 是通的、`bot.on('open')` 打过「SnowLuma 已连接」，控制台没有任何异常，
  // 但群里一条消息都不来 —— 运维看到的现象是「接了但没反应」，而**没有任何证据指向
  // SnowLuma 的 hook**，于是被报成「qq-bridge 注入失败」。
  //
  // 桥接本身**不可能**造成这种失败：它没有任何原生/注入面（依赖全纯 JS，源码里
  // 没有 .dll/.node/FFI/进程注入），也不启动、不控制 SnowLuma 与 QQ。它能做、也应该做的
  // 是**把这个失败变得可诊断**。
  //
  // 信号从哪来（**两处都实测核对过 SnowLuma 1.14.9 的运行时源码，别凭直觉改**）：
  //
  //   ① **心跳载荷里的 `status.good`** —— 权威信号，且是免费的。
  //      SnowLuma 每 30s 由**自己的定时器无条件**发一个 heartbeat
  //      （`index.mjs` 的 `HEARTBEAT_INTERVAL = 3e4` / `startHeartbeat()`），
  //      载荷里带 `status: { online, good: online && bridge.receiveHealthy }`。
  //      `receiveHealthy` 是它**对「QQ → hook → 我」这条接收链路**的自评，
  //      静默约 105s 就翻 false。所以：读心跳里的 good 就等于拿到了 hook 的健康度。
  //      ⚠️ 注意它**不经过** QQ 事件流水线 —— 心跳是本地生成的，所以"没有事件包"
  //      **不能**用来判断 hook 死活（见下方 ② 的措辞）。
  //
  //   ② `get_status` 的 `good`/`online` —— 与 ① 同源，用于①长期收不到时的兜底轮询。
  //      ⚠️ **不要用 `get_login_info` 取 good**：它只返回 `{ user_id, nickname }`。
  //      取错字段不会报错（SDK 只校验 status/retcode 信封，不校验 data 载荷），
  //      good 会永远停在 null —— 本文件第一版就是这么写的，等于权威信号整条是死代码。
  //      `src/mcp/mcp-snowluma-safe.js` 的 snowluma_status 工具是对的取法（get_login_info
  //      拿昵称 + get_status 拿 online/good），可对照。
  //
  //   ③ `bot_status`（账号会话上下线）—— SnowLuma 1.14.17 起才有，老运行时永不触发，
  //      所以只是加分项，不能作为唯一依据。
  //
  //   ④ 「距最近一个事件包的时长」—— 只能证明**SnowLuma 进程与 WS 链路还活着**，
  //      **不能**证明 hook 收得到 QQ 数据（心跳会一直来）。所以它只作为兜底提示，
  //      阈值取很宽，措辞必须留余地。
  scope.SNOWLUMA_STATUS_POLL_MS = 60_000;
  const SNOWLUMA_SILENCE_WARN_MS = Math.max(60_000, Number(scope.cfg.snowluma?.silenceWarnMs) || 10 * 60_000);
  scope.snowlumaHealth = scope.APP_STATE.model.snowlumaHealth = {
    lastPacketAt: 0,      // 最近一个来自 SnowLuma 的事件包（含 meta/心跳）
    lastPacketKind: '',
    accountOnline: null,  // bot_status 的 online/offline（需要较新的 SnowLuma 运行时）
    good: null,           // 接收链路健康度：来自心跳 status.good / get_status.good
    goodSource: '',       // 'heartbeat' | 'get_status' —— 便于诊断"这条判断从哪来"
    goodError: '',
    goodCheckedAt: 0,
    degraded: false,      // 当前是否处于"已告警"状态（边沿触发，避免刷屏）
    reason: '',
    tokenMismatchLogged: false, // 401（token 与服务端不一致）提示只打一次，恢复后自动复位
  };

  /** 记录一次"上游还活着"的证据。任何来自 SnowLuma 的事件包都算（含心跳）。 */
  function noteUpstreamPacket(kind) {
    scope.snowlumaHealth.lastPacketAt = Date.now();
    scope.snowlumaHealth.lastPacketKind = String(kind ?? '');
  }
  scope.noteUpstreamPacket = noteUpstreamPacket;

  /** 记下一次接收链路健康度。@param good - boolean；非布尔值忽略。 */
  function noteReceiveHealth(good, source) {
    if (typeof good !== 'boolean') return;
    scope.snowlumaHealth.good = good;
    scope.snowlumaHealth.goodSource = source;
    scope.snowlumaHealth.goodError = '';
    scope.snowlumaHealth.goodCheckedAt = Date.now();
  }
  scope.noteReceiveHealth = noteReceiveHealth;

  /** 供 /api/status 与控制台使用的只读快照。 */
  // 函数体已搬到 src/bridge-snowluma-health-snapshot.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let snowlumaHealthSnapshotImpl = null;
  function snowlumaHealthSnapshot(...args) {
    if (!snowlumaHealthSnapshotImpl) snowlumaHealthSnapshotImpl = createSnowlumaHealthSnapshot({ snowlumaHealth: scope.snowlumaHealth, SNOWLUMA_SILENCE_WARN_MS });
    return snowlumaHealthSnapshotImpl(...args);
  }

  /** 边沿触发地告警/恢复，避免每轮探测都刷一行日志。 */
  // 函数体已搬到 src/bridge-report-snowluma-health.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let reportSnowlumaHealthImpl = null;
  function reportSnowlumaHealth(...args) {
    if (!reportSnowlumaHealthImpl) reportSnowlumaHealthImpl = createReportSnowlumaHealth({ log: log, snowlumaHealthSnapshot, snowlumaHealth: scope.snowlumaHealth });
    return reportSnowlumaHealthImpl(...args);
  }
  scope.reportSnowlumaHealth = reportSnowlumaHealth;

  /**
   * 问一次 SnowLuma 的 `get_status`：账号在不在线、它自评的接收链路是否健康。
   *
   * ⚠️ 必须用 `get_status` —— `get_login_info` 只返回 `{ user_id, nickname }`，
   *    从它身上取 good 会永远拿到 undefined（而且不会报错，见上方长注释）。
   *    这里只是**兜底轮询**：主路径是每 30 秒一次的心跳（免费，见 onEvent）。
   */
  // 函数体已搬到 src/bridge-poll-snowluma-status.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let pollSnowlumaStatusImpl = null;
  async function pollSnowlumaStatus(...args) {
    if (!pollSnowlumaStatusImpl) pollSnowlumaStatusImpl = createPollSnowlumaStatus({ noteReceiveHealth: scope.noteReceiveHealth, reportSnowlumaHealth: scope.reportSnowlumaHealth, cfg: scope.cfg, snowlumaHealth: scope.snowlumaHealth, catchUpLostHistory: scope.catchUpLostHistory, getHistoryCatchupBootDone: () => scope.historyCatchupBootDone, setHistoryCatchupBootDone: (v) => { scope.historyCatchupBootDone = v; } });
    return pollSnowlumaStatusImpl(...args);
  }
  scope.pollSnowlumaStatus = pollSnowlumaStatus;

  // 函数体已搬到 src/bridge-start-snowluma-watch.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.startSnowlumaWatchImpl = null;
  // startSnowlumaWatch 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── Trae 网页型账号保活（2026-11-25）：每 4 小时用 cookie 换一次 token，顺带回写 Set-Cookie。
  //    cookie 真死了就落 inbox/need-login.json，控制台卡片会显示「需重登」，不必等到签到失败才发现。
  let traeKeepaliveTimer = null;
  // 函数体已搬到 src/bridge-start-trae-keepalive.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startTraeKeepaliveImpl = null;
  function startTraeKeepalive(...args) {
    if (!startTraeKeepaliveImpl) startTraeKeepaliveImpl = createStartTraeKeepalive({ execFile: execFile, log: log, traeKeepaliveTimer, getTraeKeepaliveTimer: () => traeKeepaliveTimer, setTraeKeepaliveTimer: (v) => { traeKeepaliveTimer = v; }});
    return startTraeKeepaliveImpl(...args);
  }
  scope.startTraeKeepalive = startTraeKeepalive;

  // ── 本地控制台（独立 Web 面板，不依赖 DSH WebUI） ───────────────────────────
  // 模式/角色/静默状态都存 state/*.json，桥接即时感知；此服务只读写这些文件。
  function v2ToolEnabled(flag) {
    return scope.cfg.socialV2?.tools?.[flag] !== false;
  }
  scope.v2ToolEnabled = v2ToolEnabled;

  /**
   * 「回合收尾用哪个工具」的唯一措辞来源（2026-10-28）。
   *
   * 起因：`socialV2.tools.setWakeConfig` 可以在 config.json 里关掉（现在就是关的），
   * 但唤醒提示、睡前闸门、未收尾提醒里到处硬写着「用 qq_set_wake_config 收尾」。
   * 工具一关，她照着调只会拿到 `unknown tool "mcp__snowluma__qq_set_wake_config"`，
   * 白烧一次工具调用，还要自己临时换个方式兜底——这类「提示语和真实工具集不一致」
   * 的错位，每次唤醒都要付一次调用成本。
   *
   * 这里把措辞收敛成一个来源：开着就照旧两个都提；关掉就只提 mark_read，
   * 并明说下一次唤醒由桥接按默认配置自动安排（`confirmedBy === 'default'` 的会话
   * 会被 refreshDefaultWakeConfigV2 刷新，见 11393），免得她以为不主动设置就会「永眠」。
   *
   * @param {'short'|'withConfig'|'silentOnly'} style
   */
  // 函数体已搬到 src/bridge-closing-tools.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.closingToolsImpl = null;
  // closingTools 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 日记兜底投递箱（2026-11-27） ────────────────────────────────────────────
  // 闹钟会话跑在 workspace-write 沙箱里，写不进 ~/.dsh；shared/journal 已有写 ACE + Low，
  // 所以闹钟先投 JSON 到 shared/journal/diary-inbox，这里（桥接不受沙箱限制）取走写进对应的本子。
  // 函数体已搬到 src/bridge-start-diary-inbox.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startDiaryInboxImpl = null;
  function startDiaryInbox(...args) {
    if (!startDiaryInboxImpl) startDiaryInboxImpl = createStartDiaryInbox({ diaryInboxDir: diaryInboxDir, fs: fs, log: log, path: path, appendSceneDiary: appendSceneDiary, cfg: scope.cfg });
    return startDiaryInboxImpl(...args);
  }
  scope.startDiaryInbox = startDiaryInbox;

  // ── 睡前写当天日记（2026-12-01 改：只有一本，由总的她来写）─────────────────
  // 11-27 曾按场景分三本（家/私聊/群聊），结果同一天被切成三段各记一份账，
  // 翻的时候还得自己对时。12-01 老大定调「日记只写一份，这一份要总的她来写」——
  // 无论哪个会话，都是同一个小吉。现在：素材由桥接全天落档里摘好塞进提示词，
  // 挑一个窗口叫醒她一次，只写一本。
  // 2026-12-06 边界优化：旧版每会话全局均匀抽 8 条，253 条私聊里 18:44 的关键句被跳过。
  // 改成时段分层 + 我方短句优先 + 高信号句/日记引用句定向补齐，证据句不因采样缺席。


  // 函数体已搬到 src/bridge-build-diary-night-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let buildDiaryNightPromptImpl = null;
  function buildDiaryNightPrompt(...args) {
    if (!buildDiaryNightPromptImpl) buildDiaryNightPromptImpl = createBuildDiaryNightPrompt({ diaryTodaySH: diaryTodaySH, buildDayMaterial: buildDayMaterial, redactKnownTokensOnly: scope.redactKnownTokensOnly });
    return buildDiaryNightPromptImpl(...args);
  }

  // ── 写完再审一遍（2026-12-01）────────────────────────────────────────────
  // 社区做法里我们唯一缺的一环是「审」：dsh-companion-memory 写完会派一个没参与聊天的代理，
  // 专查「有没有把她猜的写成对方说的」。我们照这个做，但成本压到最小：
  // 不新开会话，改用今天另一个够分量的窗口（没写这页日记、上下文独立）当审稿人，
  // 把「日记全文 + 桥接摘的当天实况」都塞给它，只许追加更正行，不许重写原文。
  const DIARY_AUDIT_AFTER_MS = Math.max(60_000, Number(scope.cfg.socialV2?.diaryNight?.auditAfterMs) || 4 * 60_000);

  /** 从这页日记抽出所有被核对过的引用/转述，作为审计素材的定向补齐句（边界优化 2026-12-06）。 */



  /** 日记写完后隔几分钟派一次核对；只在「这一页真的变长了」时才派，跳过的不审。 */
  // 函数体已搬到 src/bridge-schedule-diary-audit.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let scheduleDiaryAuditImpl = null;
  function scheduleDiaryAudit(...args) {
    if (!scheduleDiaryAuditImpl) scheduleDiaryAuditImpl = createScheduleDiaryAudit({ readSceneDay: readSceneDay, log: log, buildDiaryAuditPrompt: buildDiaryAuditPrompt, buildDayMaterial: buildDayMaterial, collectDiaryQuotes: collectDiaryQuotes, deliverPrompt: scope.deliverPrompt, cfg: scope.cfg, DIARY_AUDIT_AFTER_MS });
    return scheduleDiaryAuditImpl(...args);
  }

  // 函数体已搬到 src/bridge-diary-wake.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startDiaryNightWakeImpl = null;
  function startDiaryNightWake(...args) {
    if (!startDiaryNightWakeImpl) startDiaryNightWakeImpl = createStartDiaryNightWake({ diaryTodaySH: diaryTodaySH, log: log, readChatDay: readChatDay, readSceneDay: readSceneDay, isSessionAllowedInCurrentMode: scope.isSessionAllowedInCurrentMode, deliverPrompt: scope.deliverPrompt, buildDiaryNightPrompt, scheduleDiaryAudit, cfg: scope.cfg, dshReady: scope.dshReady, socialV2: scope.socialV2, currentMode: scope.currentMode });
    return startDiaryNightWakeImpl(...args);
  }
  scope.startDiaryNightWake = startDiaryNightWake;

  // ── 夜间整固：日记写完把人生线从原件重建（2026-11-29）────────────────────
  // 社区做法（Letta 的 sleep-time / Generative Agents 的 reflection）：白天只落原始经历，
  // 夜里再整理成「事件/章节」。这里用现成的 rebuildLife：纯本地解析、幂等，实测 60ms。
  // 放在日记之后（默认 23:50），今天的日记刚写完就能进线；写晚了第二天也会从原件补上。
  // 函数体已搬到 src/bridge-start-life-consolidation.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  let startLifeConsolidationImpl = null;
  function startLifeConsolidation(...args) {
    if (!startLifeConsolidationImpl) startLifeConsolidationImpl = createStartLifeConsolidation({ diaryTodaySH: diaryTodaySH, rebuildLife: rebuildLife, resolveLifeConfig: resolveLifeConfig, log: log, cfg: scope.cfg , STATE_DIR: scope.STATE_DIR});
    return startLifeConsolidationImpl(...args);
  }
  scope.startLifeConsolidation = startLifeConsolidation;

// 上提：这些名字原来在切块里声明，块外还要用，改由阶段函数回填
let startConsoleServer;
// 活视图：给 bridge-stage-06c.js 用的 main 作用域
let runStage06cView = null;
const getRunStage06cView = () => {
  if (!runStage06cView) {
    runStage06cView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
  snowlumaHealthSnapshot, get startConsoleServer() { return startConsoleServer; }, set startConsoleServer(v) { startConsoleServer = v; },
    }));
  }
  return runStage06cView;
};
if (await stageNS06c.runStage06c({ scope: getRunStage06cView() })) return;
  scope.startConsoleServer = startConsoleServer;

  // 会话代际：reset/清空工作区时递增，防止在途 ensureSession 把旧会话"复活"
  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升
// 活视图：给 bridge-stage-06b.js 用的 main 作用域
let runStage06bView = null;
const getRunStage06bView = () => {
  if (!runStage06bView) {
    runStage06bView = Object.defineProperties(scope, Object.getOwnPropertyDescriptors({
    }));
  }
  return runStage06bView;
};
if (await stageNS06b.runStage06b({ scope: getRunStage06bView() })) return;

  return false;
}
