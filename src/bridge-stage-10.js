import { default as path } from 'node:path';
import { log } from './bridge-log.js';
import { default as fs } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { spawnButlerAuto } from './butler-trigger.js';
import { loadSlang } from './slang/slang-learner.js';
import { backfillSlangSeed } from './slang/slang-seed.js';
import { loadStickerStore } from './sticker-lib.js';
import { ensureFaceTable } from './qq-face-lib.js';
import { setFaceTable } from './message-segments.js';
import { ROAST_TARGET_WORDS as RL_ROAST_TARGET_WORDS, ROAST_TARGET_RE as RL_ROAST_TARGET_RE } from './roast-lib.js';
import { createAffinityStore } from './affinity/affinity-lib.js';
import { recordAffinityChange } from './bridge-islands-peel-2.js';
import { createAffinityShadow } from './affinity/affinity-shadow.js';
import { createAxisSelfEval } from './affinity/affinity-axis-selfeval.js';
import { createAxesStore } from './affinity/affinity-axes.js';
import { createTierStore } from './relation-tiers.js';
import { createBondStageStore } from './bond-stage-lib.js';
import { createTierVerifier } from './tier/tier-verifier.js';
import { createEmotionDb as createLegacyEmotionDb } from './emotion/emotion-db.js';
import { createEmotionStore, resolveEmotionConfig } from './emotion/emotion-lib.js';
import { createMindStore } from './mind/mind-lib.js';
import { createPeopleEmotion } from './emotion/emotion-people.js';
import { createEmotionShadow } from './emotion/emotion-semantic.js';
import { createPeerEmotionState, resolvePeerStateConfig } from './peer-emotion-state-lib.js';
import { createTasteStore } from './taste/taste-lib.js';
// 阶段函数：runStage10（原 D:/qq-bridge-split/src/bridge.js L3800~L4600，共 801 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage10(scope) {
try {
    scope.deliveryQueue.openQueue(path.join(scope.STATE_DIR, 'delivery-queue.sqlite'));
    const recovered = scope.deliveryQueue.recover();
    if (recovered > 0) log(`[投递队列] 崩溃恢复 ${recovered} 条无主消息标记为 uncertain`);
  } catch (error) { log('[投递队列] 启动失败（不影响主链）:', error?.message ?? error); }

  // ── config.json 热重载（2026-10-30 治本）──────────────────────────────────
  // 根因：此前直接改 config.json 文件，桥接只在 main() 启动时把配置读进内存一次，
  // 入站全程用这份内存 cfg，导致文件改动对运行实例无效（白名单这类只能走控制台
  // API 才能刷内存）。这里监听文件变更，自动把内存 cfg 原地刷新为磁盘值，
  // 以后直接改文件也能即时生效，无需重启、也无需走 API。
  // 函数体已搬到 src/bridge-config-reload.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.reloadConfigIntoMemoryImpl = null;
  // reloadConfigIntoMemory 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  try {
    const cfgFilePath = path.join(scope.ROOT, 'config.json');
    let cfgWatchTimer = null;
    // fs.watchFile 用轮询，Windows 上比 fs.watch 可靠；atomicWriteJson 用 rename，
    // 单次写只触发一次，这里再 300ms 去抖兜底。
    fs.watchFile(cfgFilePath, { interval: 1500 }, () => {
      if (cfgWatchTimer) clearTimeout(cfgWatchTimer);
      cfgWatchTimer = setTimeout(() => {
        cfgWatchTimer = null;
        try { scope.reloadConfigIntoMemory(); } catch (e) {
          log('⚠️ 配置热重载失败：' + (e?.message ?? e));
        }
      }, 300);
    });
    log('✓ 已启用 config.json 热重载监听');
  } catch (e) {
    log('⚠️ 无法启用配置热重载：' + (e?.message ?? e));
  }

  fs.mkdirSync(scope.STATE_DIR, { recursive: true });
  scope.hardenStateDirAcl();
  scope.acquireLock();
  scope.loadState();

  // ── 启动补检（2026-11-04 替代 4 个 WorkBuddy 定时任务）──────────────────
  // 定时任务要「WorkBuddy 客户端开着 + 电脑开机」才跑，电脑没开就整段跳过；
  // 可真正该补检的时刻恰恰是「电脑刚开机、桥刚起来」——那时没有任何历史简报可看。
  // 改成事件驱动：桥每次启动（含 /api/restart）异步跑一次 doctor.mjs --brief，
  // 结论追写 state/doctor.log 并打进桥日志；不阻塞启动，失败也绝不影响主流程。
  // 想看全量简报：node scripts/doctor.mjs（只读）。
  try {
    const doctorScript = path.join(scope.ROOT, 'scripts', 'doctor.mjs');
    if (fs.existsSync(doctorScript)) {
      execFile(process.execPath, [doctorScript, '--brief'],
        { timeout: 40_000, windowsHide: true, cwd: scope.ROOT },
        (err, stdout) => {
          const line = String(stdout || '').trim().split(/\r?\n/)[0]
            || (err ? `体检失败：${String(err?.message ?? err).slice(0, 120)}` : '无输出');
          log(`[doctor] 启动补检 → ${line}`);
          try {
            fs.appendFileSync(path.join(scope.STATE_DIR, 'doctor.log'),
              `${new Date().toISOString()} ${line}\n`, 'utf8');
          } catch { /* 日志写不进去也不影响桥 */ }
        });
    }
  } catch (e) {
    log('⚠️ 启动补检未能启动：' + (e?.message ?? e));
  }

  // ── 每日链轮换（2026-12-02）────────────────────────────────────────────
  // 同一套事件驱动：桥每次启动（含 /api/restart）异步跑一次 chain-rotation --auto，
  // 读当日余额快照按「每日刷新优先 / 余额 / 消耗」重排四链。脚本自带日期戳，
  // 当天已轮换就跳过，不会重复重启；失败只留一行日志，绝不阻塞启动。
  // 想看建议不生效：node scripts/chain-rotation.mjs（只读报告）。
  try {
    const rotScript = path.join(scope.ROOT, 'scripts', 'chain-rotation.mjs');
    if (fs.existsSync(rotScript)) {
      execFile(process.execPath, [rotScript, '--auto'],
        { timeout: 30_000, windowsHide: true, cwd: scope.ROOT },
        (err, stdout) => {
          const line = String(stdout || '').trim().split(/\r?\n/).pop()
            || (err ? `轮换失败：${String(err?.message ?? err).slice(0, 120)}` : '无输出');
          log(`[chain-rotation] 启动轮换 → ${line}`);
          try {
            fs.appendFileSync(path.join(scope.STATE_DIR, 'chain-rotation.log'),
              `${new Date().toISOString()} ${line}\n`, 'utf8');
          } catch { /* 日志写不进去也不影响桥 */ }
        });
    }
  } catch (e) {
    log('⚠️ 启动轮换未能启动：' + (e?.message ?? e));
  }

  // ── 有价值决断主动提醒（2026-12-08）──────────────────────────────────
  // 事件驱动、零定时器（老大 PC 不常开、明令禁止定时任务）：桥每次启动异步跑一次
  // owner-remind-dispatch：扫主区→判据（只推高价值决断）→Bark直推+写队列→账本去重；
  // 再 --flush 消费队列用 QQ 私聊兜底（Bark 没配 key 也照样弹到手机）。
  // 脚本吞异常、退出码恒 0，失败只留一行日志，绝不阻塞启动。
  try {
    const remindScript = path.join(scope.ROOT, 'scripts', 'owner-remind-dispatch.mjs');
    if (fs.existsSync(remindScript)) {
      execFile(process.execPath, [remindScript],
        { timeout: 30_000, windowsHide: true, cwd: scope.ROOT },
        (err, stdout) => {
          const line = String(stdout || '').trim().split(/\r?\n/).pop()
            || (err ? `提醒派发失败：${String(err?.message ?? err).slice(0, 120)}` : '无输出');
          log(`[owner-remind] 启动派发 → ${line}`);
          // 派发完立刻消费队列：把刚写入的决断用 QQ 私聊送到手机
          execFile(process.execPath, [remindScript, '--flush'],
            { timeout: 30_000, windowsHide: true, cwd: scope.ROOT },
            (err2, stdout2) => {
              const line2 = String(stdout2 || '').trim().split(/\r?\n/).pop()
                || (err2 ? `队列消费失败：${String(err2?.message ?? err2).slice(0, 120)}` : '无输出');
              log(`[owner-remind] 启动补推 → ${line2}`);
            });
        });
    }
  } catch (e) {
    log('⚠️ 启动提醒派发未能启动：' + (e?.message ?? e));
  }

  // ── loomy 账号池余额驱动（2026-12-02）────────────────────────────────
  // 走 DSH 官方 /router/api/suppliers/loomy/pool/order：按登记余额/命中分布
  // 重排账号顺序（余额多的优先、用得少的优先、local-session 沉底）。只改配置
  // 不改 DSH 代码 → 写内存 + 落盘 supplier-config.json，升级天然不覆盖。
  // 脚本自带日期戳，当天已驱动就跳过；失败只记日志，不阻塞启动。
  try {
    const driveScript = path.join(scope.ROOT, 'scripts', 'loomy-balance-drive.mjs');
    if (fs.existsSync(driveScript)) {
      execFile(process.execPath, [driveScript, '--auto'],
        { timeout: 20_000, windowsHide: true, cwd: scope.ROOT },
        (err, stdout) => {
          const line = String(stdout || '').trim().split(/\r?\n/).pop()
            || (err ? `驱动失败：${String(err?.message ?? err).slice(0, 120)}` : '无输出');
          log(`[loomy-balance-drive] 启动驱动 → ${line}`);
          try {
            fs.appendFileSync(path.join(scope.STATE_DIR, 'loomy-balance-drive.log'),
              `${new Date().toISOString()} ${line}\n`, 'utf8');
          } catch { /* 日志写不进去也不影响桥 */ }
        });
    }
  } catch (e) {
    log('⚠️ loomy 账号池驱动未能启动：' + (e?.message ?? e));
  }

  // ── 杂项管家（2026-11-11）──────────────────────────────────────────────
  // 与上面 doctor 同一套事件驱动思路：桥每次启动异步跑一次轻量巡检，不建定时任务、
  // 不常驻、不阻塞启动；失败也只留一行日志。想看全量巡检用控制台「管家」卡片或
  // `node scripts/butler.mjs`。管家刻意不重启桥、不重建 kb 索引、不删 tmp。
  // 触发逻辑统一收口到 src/butler-trigger.js（启动 / DSH 端口对齐共用一份 spawn + 节流）。
  try {
    spawnButlerAuto({
      root: scope.ROOT,
      reason: '启动巡检',
      trigger: 'startup',
      enabled: scope.cfg?.butler?.enabled !== false,
      log: log,
      onDone: () => void scope.flushButlerNotification(),
    });
  } catch (e) {
    log('⚠️ 管家启动巡检未能启动：' + (e?.message ?? e));
  }

  // 同一启动时机顺手重打 dsh-world 的「QQ 私聊进家」补丁。
  // 为什么要常驻这道：node_modules 里的插件包会被 DSH 升级整份覆盖，覆盖后的表现是
  // 「家又不知道 QQ 上说了啥」而且不报错（静默失败）。补丁脚本幂等：已打过只打印一行，
  // 并且只改文件、不动正在跑的 DSH —— 下次 DSH 启动才生效，但至少文件始终是打好的。
  // 与 restart-dsh-when-idle.mjs 里的那次形成双保险：那条管「我们要重启 DSH」，
  // 这条管「别人（快捷方式 / dsh-guard）重启 DSH」。
  try {
    const worldPatchScript = path.join(scope.ROOT, 'scripts', 'patch-dsh-world-qq.mjs');
    // 2026-12-20：同样的「脚本一定在 ROOT/scripts 下」假设——测试沙箱/干净检出里没有它，
    // 别起子进程撞 MODULE_NOT_FOUND（那会被当成补丁失败，噪声里混着真问题一起被忽略）。
    // 下面 3 行只在「ROOT/scripts 下没有这个脚本」时走：测试沙箱、裸检出走这条，而 CI 的检出
    // 里脚本存在、恒走 else，所以 CI 里这一支物理上永远覆盖不到。按 Node 官方 test runner 的
    // 排除语法标注（`node:coverage ignore next N`，见 nodejs.org/api/test.html），
    // 让覆盖率不把「本机才有 / CI 必然没有」的分支算进分母。
    /* node:coverage ignore next 3 */
    if (!fs.existsSync(worldPatchScript)) {
      log('world 补丁：跳过（ROOT 下没有 scripts/patch-dsh-world-qq.mjs，属测试沙箱/干净检出）');
    } else {
    execFile(process.execPath, [worldPatchScript], {
      cwd: scope.ROOT, timeout: 30000, windowsHide: true,
    }, (err, stdout) => {
      const out = String(stdout || '').trim();
      if (err) {
        log(`world 补丁重打失败：${String(err?.message || err).slice(0, 160)}`);
        return;
      }
      log(`world 补丁：${out.split('\n').join(' ｜ ').slice(0, 300)}`);
      // 只有这次真的补了文件（而不是「已打过」）才说明正在跑的 DSH 用的是旧代码。
      // 这时挂一个「空闲即重启」：不打断正在进行的回合，等 3 分钟没人说话再换新代码 ——
      // 这样 DSH 升级后即使第一次启动绕过了补丁守卫，也能自己补上并生效，不用人盯着。
      if (!out.includes('已打补丁')) return;
      try {
        // 子进程的输出必须留痕，否则「挂了没有」只能靠猜（第一次试就遇到子进程静默消失）。
        const logFd = fs.openSync(path.join(scope.ROOT, 'state', 'restart-dsh.log'), 'a');
        const child = spawn(process.execPath, [
          path.join(scope.ROOT, 'scripts', 'restart-dsh-when-idle.mjs'),
          '--idle-minutes', '3', '--timeout-minutes', '120',
        ], { cwd: scope.ROOT, detached: true, stdio: ['ignore', logFd, logFd], windowsHide: true });
        child.unref();
        log(`world 补丁刚更新 → 已挂空闲重启 DSH（pid ${child.pid}，3 分钟无对话即换新代码；日志 state/restart-dsh.log）`);
      } catch (e) {
        log('⚠️ 空闲重启没能挂上：' + (e?.message ?? e));
      }
    });
    }
  } catch (e) {
    log('⚠️ world 补丁未能触发：' + (e?.message ?? e));
  }

  /**
   * QQ P0 兜底（默认关）：管家 CLI 只写 state/butler/notify-pending.json，不直接碰 QQ；
   * 由桥在线时统一发送，这样「桥挂了」的那次也不会把消息发丢。
   * 文案固定以 ⚠️【管家】开头：出站净化实测放行，且已加入历史回填的系统话排除名单，
   * 不会被小吉当成「自己说过的话」而滚出自激循环。
   */
  // 函数体已搬到 src/bridge-flush-butler-notification.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.flushButlerNotificationImpl = null;
  // flushButlerNotification 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 2026-12-07：他被白名单拦下时，主动私聊老大说一声——不弹控制台，走 QQ。
   * 调度器只写 state/permission-notify.json；桥接在这里统一发，避免两个进程抢着发。
   */
  // 函数体已搬到 src/bridge-flush-permission-notifications.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.flushPermissionNotificationsImpl = null;
  // flushPermissionNotifications 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 投递失败落盘，给「杂项管家」看（2026-11-16 老大要求：报错要在管家看到，不是发到聊天里）。
   * 背景：以前失败原文直接 `sendToQQ`，好友私聊里出现过一整段
   * `⚠️ 消息未被接受：gateway/internal: resume failed … ctx.agents.roots is not a function`。
   * 现在第三方会话一律静默，只记这一份台账；管家巡检项 delivery 会读它并报「有几条没送到」。
   */
  // 2026-11-19 根修「同一条报错刷好几遍」：gateway resume 失败时提示会连续重试，
  // 每条都往老大私聊发一次「⚠️ 消息未被接受」，实测同文 4 条。
  // 同一会话 + 同一文本在 5 分钟内只提示一次；台账照记，不丢证据。
  scope.deliveryNoticeSeen = scope.APP_STATE.delivery.noticeSeen;
  // 函数体已搬到 src/bridge-should-notice-delivery.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.shouldNoticeDeliveryImpl = null;
  // shouldNoticeDelivery 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  scope.DELIVERY_FAIL_FILE = path.join(scope.STATE_DIR, 'butler', 'delivery-failures.json');
  // 函数体已搬到 src/bridge-record-delivery-failure.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.recordDeliveryFailureImpl = null;
  // recordDeliveryFailure 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 实验性智能会话管理（默认关闭）：显式打开才加载，失败也只走一条日志，绝不阻塞启动。
  await scope.loadIntelligentIntegration(scope.cfg).catch(() => {});

  // 能力自述（2026-10-31 新增）：告诉外部 dsh-port-watchdog「本进程能自己跟上
  // DSH 端口变化」，它就不用再 taskkill 桥接 —— 硬杀会让 turn 起始时间、pendingWake、
  // 长轮询租约随进程一起消失，那正是「回合被掐断 → 判忙 → 失声」的源头。
  // 旧版本桥接不写这个文件，watchdog 会自动退回原来的「改配置 + 重启」策略。
  try {
    scope.atomicWriteJson(path.join(scope.STATE_DIR, 'bridge-capabilities.json'), {
      pid: process.pid,
      since: new Date().toISOString(),
      dshPortAutoSync: true,
    });
  } catch { /* 写不了就算了，只是外部守护的优化提示 */ }

  // ── 群聊黑话/网络用语学习（slang） ──────────────────────────────────────
  scope.slangEntries = [];
  // 读失败时（被占用 / 权限 / JSON 损坏）必须**暂停写入**：否则内存里的空数组
  // 会在下一次 saveSlangStore() 时覆盖掉磁盘上那份数据，学到的词条全丢。
  scope.slangStoreWritable = true;
  try {
    scope.slangEntries = loadSlang(scope.SLANG_FILE, { onCorrupt: (message) => log(`⚠️ ${message}`) });
  } catch (error) {
    scope.slangStoreWritable = false;
    log(`⚠️ 黑话库加载失败，已暂停写入以免覆盖磁盘数据（修好后重启即可恢复）：${error?.message ?? error}`);
  }
  // 本地种子字典回填：给「只有词、没有释义」的候选补释义（离线、零 token、幂等）。
  // 只补 meaning，不动 status —— 确认仍走人工，免得把机器释义当成群里的共识直接注入聊天。
  if (scope.slangStoreWritable && scope.slangEntries.length) {
    try {
      const seed = backfillSlangSeed(scope.slangEntries);
      if (seed.filled > 0) {
        scope.saveSlangStore();
        log(`[slang] 本地种子字典补全释义 ${seed.filled} 条（仍为候选，待人工确认）`);
      }
    } catch (error) {
      log('⚠️ 黑话种子字典回填失败（不影响启动）:', error?.message ?? error);
    }
  }
  scope.slangWindows = scope.APP_STATE.slang.windows;       // key -> [{sender,text,time}]：待学习消息窗口
  scope.slangPendingSeen = scope.APP_STATE.slang.pendingSeen;   // content -> 次数：还没到准入阈值的提取词（只计数不入库）
  scope.slangExtractionCooldowns = scope.APP_STATE.slang.extractionCooldowns; // key -> timestamp
  scope.slangSubmitTimes = scope.APP_STATE.slang.submitTimes;   // key -> [timestamp]：AI 提交黑话候选限频（内存态）
  scope.feedbackTimes = scope.APP_STATE.slang.feedbackTimes;      // key -> [timestamp]：AI 反馈限频（内存态）
  scope.slangResearchingIds = scope.APP_STATE.slang.researchingIds; // 正在研究中的候选 id，防止重复排队
  scope.learnerSessions = scope.APP_STATE.learner.sessions;    // sessionId -> 学习会话（不映射 QQ，不发送）
  scope.learnerCollectors = scope.APP_STATE.learner.collectors;  // sessionId -> turn collector
  scope.learnerWaiters = scope.APP_STATE.learner.waiters;     // sessionId -> [{resolve,reject,timer}]
  scope.slangLearnerSessionId = null;
  scope.slangTaskChain = Promise.resolve();

  // ── 表情包体系（二代仿真）本地知识库 ────────────────────────────────────
  // 库文件损坏/读不动时**不能当成空库继续**：下面任何一次 saveStickerStoreSafe 都会把
  // 「空库」写回去，把 AI 学到的 localNote/tags/usage 永久清零。读失败就显式降级为
  // 「只读不写」，并留下醒目日志（与 loadSlang 的 slangStoreWritable 同一套路）。
  scope.stickerEntries = [];
  scope.stickerStoreWritable = true;
  try {
    scope.stickerEntries = loadStickerStore(scope.STICKER_FILE);
  } catch (error) {
    scope.stickerStoreWritable = false;
    log(`⚠️ 表情库读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
  }
  scope.stickerSyncedAt = 0; // 上次从 SnowLuma 拉取收藏表情的时间戳（毫秒）
  scope.lastForcedAgentStickerSync = 0; // AI 强制刷新表情库的最小间隔保护

  // stickerEnabled 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── QQ 自带系统表情表（小黄脸 / 超级表情 / QQ 黄脸 …）───────────────────
  // 两个用途：
  //   ① 入站：别人发来的 face 段以前被压成 `[表情14]` 这种纯数字，模型压根不知道那是
  //      「微笑」还是「撇嘴」；现在翻译成 `[QQ表情:微笑]`。
  //   ② 出站：模型在回复里写 `[[face:微笑]]`，这里翻译成真正的 `{type:'face'}` 消息段 ——
  //      以前 onebotSend 只构造 text 段，AI 在 QQ 上永远发不出原生表情。
  // 表从 SnowLuma 的 fetch_sys_faces 拉（QQ 官方数据，不硬编码），落盘缓存；
  // 拉不到就沿用旧缓存，再不行退成空表（入站退回 [QQ表情#14]、出站保留原文），
  // **绝不能因为表情表没就绪就阻塞桥接启动**。
  // （faceTable 现在住在 message-segments.js，只通过 get/setFaceTable 访问；
  scope.FACE_TABLE_FILE = path.join(scope.STATE_DIR, 'qq-faces.json');
  scope.faceCfg = scope.cfg.socialV2?.faceEmoji ?? {};
  scope.FACE_MAX_PER_MSG = Math.max(0, Math.min(20, Number(scope.faceCfg.maxPerMessage ?? 5) || 0));
  // 超级表情出站模式：resultId（默认，带 resultId+large）/ large / idOnly（对照）。
  // 验收后若网关认别的字段，改 config.json 的 socialV2.faceEmoji.superMode 即可，不用动代码。
  scope.FACE_SUPER_MODE = ['resultId', 'large', 'idOnly'].includes(scope.faceCfg.superMode) ? scope.faceCfg.superMode : 'resultId';
  ensureFaceTable({
    file: scope.FACE_TABLE_FILE,
    httpUrl: scope.cfg.snowluma?.httpUrl,
    accessToken: scope.cfg.snowluma?.accessToken
  }).then(({ table, refreshed, error }) => {
    if (!table || !table.faces?.length) return;
    setFaceTable( table);
    log(`[face] QQ 系统表情表就绪 ${table.faces.length} 条${refreshed ? '（本次拉取）' : '（读缓存）'}${error ? `：${error}` : ''}`);
  }).catch((error) => log(`⚠️ QQ 系统表情表初始化异常：${error?.message ?? error}`));

  // 每轮注入的 QQ 表情「临场提示」。
  //
  // 与 meme nudge 同一套教训：完整用法说明只在 bootstrap 发一次，正在跑的会话（bootstrap
  // 发生在改动之前）永远看不到，实测表现为「改完一小时、82 轮、一次都没用」。
  // 所以这里每轮补一行，并像 meme nudge 那样轮换名字——相邻两轮不重复，免得她连着
  // 几轮都塞同一个表情。刻意压到一行：每轮都发，多一个字都是长期成本。
  scope.faceNudgeCursor = 0;
  // 函数体已搬到 src/bridge-build-face-nudge.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildFaceNudgeImpl = null;
  // buildFaceNudge 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ══════════════════════════════════════════════════════════════════════
  // 本地表情库（assets/memes，AstrBot Meme Pack 目录规范）
  //
  // 与上面的 QQ 收藏表情是**两套独立资源**，不要混：
  //   · 收藏表情：账号级、上限有限、要 add_custom_face 一条条入库、受 SnowLuma 同步链路影响
  //   · 本地表情库：文件即资源、直接读字节发出去、不占收藏夹、不消耗生图额度
  // 索引由 scripts/build-meme-index.mjs 生成，这里只读；按 mtime 懒加载，
  // 新装包后重跑生成器即可生效，不必重启桥接。
  // ══════════════════════════════════════════════════════════════════════
  scope.memeIndexCache = null;
  scope.memeIndexMtime = 0;
  scope.memeRootReal = null;

  // memeEnabled 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // getMemeRootReal 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-load-meme-index.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.loadMemeIndexImpl = null;
  // loadMemeIndex 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 路径安全：索引里存的是生成的绝对路径，但发图前必须再确认解析后仍落在 MEME_ROOT 内。
  // 否则索引被篡改（或 root 被软链接换掉）就成了「任意文件外发器」。
  // 函数体已搬到 src/bridge-resolve-meme-file.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveMemeFileImpl = null;
  // resolveMemeFile 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-meme-public-view.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.memePublicViewImpl = null;
  // memePublicView 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 中文口语 → 情绪分类的口语别名表。
  //
  // 为什么需要：表情包文件名是作者起的（「小丑」「摘掉墨镜」「垃圾桶」），
  // 而 AI 想表达的是「无语」「嫌弃」这类情绪词，纯字符串匹配命中率极低
  // （实测「无语」直接 0 命中）。LLM 自己的语义理解能兜住大部分，
  // 但常见口语词给一条确定性捷径，比每次靠模型猜分类更稳、也不花 token。
  // 命中别名的 query 会**扩展到对应分类的全部分类**，而不是继续要求文件名匹配。

  // 函数体已搬到 src/bridge-alias-categories-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.aliasCategoriesForImpl = null;
  // aliasCategoriesFor 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 最近发过的表情，用于「同分类随机挑」时避开重复。只在内存里，重启即清。
  scope.memeRecentIds = scope.APP_STATE.meme.recentIds;
  // rememberMemeUsed 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 检索：category 精确过滤 + query 在 label/分类说明里做不区分大小写的包含匹配。
  // query 命中口语别名时会扩展到对应分类（不再要求文件名匹配）。
  // 不返回绝对路径，避免本地路径进模型上下文。
  // 函数体已搬到 src/bridge-search-memes.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.searchMemesImpl = null;
  // searchMemes 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 从候选里挑一张：优先可发（未超限）的，避开最近 40 次发过的，其余随机。
  // 用随机而不是永远取第一条，否则同一分类永远只发最小的那张，很快被对方看穿。
  // pickMeme 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 分类摘要（进提示词用）：只要分类名 + 用途 + 数量，不列具体图片，控制上下文成本。
  // 函数体已搬到 src/bridge-meme-context.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildMemeContextImpl = null;
  // buildMemeContext 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 每轮注入的表情「临场提示」。
  //
  // 为什么不能只靠 ruleBlock：stickerLine / memeLine 都属于固定规则段，只在 bootstrap
  // 注入一次。2026-10-25 21:28 改写文案 + 加 12 张具体清单之后，正在跑的两个会话压根
  // 没看到——它们的 bootstrap 发生在改动之前，上下文里仍是旧版「约 3~5 轮一张」那套
  // 配额口吻。实测结果：改完一小时、82 轮消息、只有 1 张表情。
  //
  // 为什么给「分类」而不是「具体文件名」：试过列 memeId（如「六七(呆)」「Raid 1」
  // 「到达(拿勺子)」），那些是素材作者起的名字，她根本判断不出该在什么场合用，等于给了
  // 六张看不懂的牌。而每个分类自带一句中文用途（"小丑、自嘲、装酷"），传 category 时
  // 系统会随机挑一张——她只要判断"我现在想翻白眼"，剩下的事不该她操心。
  // 副作用是体积从 287 token 降到约 150，群聊那 1 元预算也少掉一分压力。
  //
  // 轮换游标每次推进一批：相邻两轮看到的分类不重叠，她才不会连着几轮老用同一类。
  scope.memeNudgeCursor = 0;
  // 函数体已搬到 src/bridge-build-meme-nudge.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildMemeNudgeImpl = null;
  // buildMemeNudge 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 空间说说提醒（2026-10-27）───────────────────────────────────────────
  //
  // 症状：qq_post_qzone 上线以来只在 10-24 下午被调过 5 次（都是"换头像"那会儿），
  // 10-25 之后一次都没有。工具是无条件注册的、角色卡第 95 行也写了"一两天一条"，
  // 但角色卡整段塞在长上下文里会被稀释，跟表情包当初的坑一模一样——
  // 不是没能力，是每轮醒来时没人提醒"你还有个空间"。
  //
  // 唯一提到说说的软提示是 morningRitual（早安心跳），而它每天最多触发一次，
  // 今天 14:05 触发过、她照样没发。所以做成每轮可见的状态式提醒：
  // 今天还没写过就提示，写完了自然消失——不留配额感，也不占多余的 token。
  // qzoneEnabled 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 上次发说说是什么时候。读工具日志反查（490KB、capped 2000 行），带 5 分钟缓存，
  // 避免每轮唤醒都全量读一遍磁盘。
  scope.qzoneLastPostCache = { checkedAt: 0, ts: 0 };
  // 函数体已搬到 src/bridge-last-qzone-post-at.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.lastQzonePostAtImpl = null;
  // lastQzonePostAt 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-build-qzone-nudge.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildQzoneNudgeImpl = null;
  // buildQzoneNudge 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // ── 被骂之后的还嘴提示（2026-10-25）──────────────────────────────────────
  //
  // 与 buildMemeNudge 同一个理由：角色卡里那句「被怼先还一句」只在 bootstrap 进过一次
  // 上下文，长会话里早被稀释，实测还嘴全是「才不胖」这种零信息量否认。所以每轮按需补。
  //
  // 「按需」很重要：不命中攻击词就返回空串，一分 token 都不花。命中了也只给 3~5 条角度。
  //
  // 指向词门槛：2026-11-26 提到 roast-lib.js 共享（好感度重算脚本要用同一套口径），
  // 免得「记账」与「还嘴」两处门槛漂移。
  scope.ROAST_TARGET_WORDS = RL_ROAST_TARGET_WORDS;
  scope.ROAST_TARGET_RE = RL_ROAST_TARGET_RE;
  // 函数体已搬到 src/bridge-build-roast-nudge-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildRoastNudgeLineImpl = null;
  // buildRoastNudgeLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 好感度账本（2026-10-26）──────────────────────────────────────────────
  //
  // 挂在 appendRecentMessage（唯一入站消息入口）上：每条入站消息过一遍
  // classifyMessage——攻击掉好感、哄回好感（攻击优先，阴阳怪气的"真厉害哦"
  // 被攻击分支挡在哄前面）。记账零 token；效果体现在两处：
  //   ① buildRoastNudge 的 tierFloor：警惕的人提前上强度，敌对的人一句攻击直接火力全开；
  //   ② buildAffinityNudgeLine：低好感的人今天正常说话，她也记得自己不喜欢他。
  // 好感变化流水（2026-11-17）：target=被夸/被骂改目标，display=平滑推进。
  // 与 intimacy-history 同一写法：上限 500 条，异常吞掉不连累消息流。

  scope.affinityStore = scope.APP_STATE.affect.affinityStore = createAffinityStore(scope.AFFINITY_FILE, { log: log, onChange: recordAffinityChange });
  // 影子判定器（2026-11-26）：账本仍由词表决定；这里只把语义判定结果落到影子流水。
  scope.affinityShadow = scope.APP_STATE.affect.affinityShadow = createAffinityShadow({ root: scope.ROOT, config: scope.cfg, log: log });
  // 五轴自评影子（2026-11-26）：模型对五轴的提案只落影子流水，证据必须能核才作数。
  scope.axisSelfEval = scope.APP_STATE.affect.axisSelfEval = createAxisSelfEval({ root: scope.ROOT, config: scope.cfg, log: log });
  // 多轴账本（2026-11-26）：与原单轴账本并行，各记各的；阶段闸先只读展示，不改行为。
  scope.axesStore = scope.APP_STATE.affect.axesStore = createAxesStore(path.join(scope.STATE_DIR, 'affinity-axes.json'), path.join(scope.STATE_DIR, 'affinity-axes-history.jsonl'), { log: log, config: scope.cfg });
  // 关系身份阶梯（2026-11-26）：身份可以挣出来，但要有门槛、冷却与跳级验证。
  scope.tierStore = scope.APP_STATE.affect.tierStore = createTierStore(path.join(scope.STATE_DIR, 'relation-tiers.json'), { log: log, config: scope.cfg });
  // 相处基调阶段账本（2026-12-05）：owner 基调从写死的「暧昧拉扯」改为随关系阶段推进。
  scope.bondStageStore = scope.APP_STATE.affect.bondStageStore = createBondStageStore(path.join(scope.STATE_DIR, 'bond-stage.json'), { log: log, config: scope.cfg });
  // 跳级验证器（2026-11-26）：阶梯模块说「要验证」时，由它真的去问模型一次。
  scope.tierVerifier = scope.APP_STATE.affect.tierVerifier = createTierVerifier({ root: scope.ROOT, config: scope.cfg, log: log, tierStore: scope.tierStore });
  // 关系统筹出口（2026-11-26）：态度分 = 记仇分与多轴综合合成，**记仇优先**。
  // 关系姿态行、情绪温度调制、挽留策略、亲密度曲线四处都读它，避免各算各的。
  // 函数体已搬到 src/bridge-relationship-for.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.relationshipForImpl = null;
  // relationshipFor 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 接线自检行：启动就写一条，排查时能一眼分清「没接线」和「没流量」。
  log(`[影子] 接线就绪：enabled=${scope.affinityShadow.config.enabled}，日预算 ${scope.affinityShadow.config.dailyBudget} 条，并发 ${scope.affinityShadow.config.maxConcurrent}，只记录不改账`);

  // ── 情绪状态（2026-10-30）────────────────────────────────────────────────
  //
  // 与 affinity/taste 的分工：
  //   · affinity 记「谁对我好不好」；taste 记「我喜欢什么」；
  //   · emotion 记「我此刻是什么状态」——会衰减，也会被当下发生的事改变。
  // 记账挂在 appendRecentMessage（唯一入站入口），提示词只读，异常不连累消息流。
  // 旧账本迁 SQLite（2026-11-23）：emotion.json 的按会话账 + 被冷落闸门状态，
  // 整份迁进 emotion.db 的 emotion_legacy 表。emotionStore 的 20+ 处调用一行不改，
  // 只把 load/save 后端换掉；emotion.json 改名留档，不再被运行链路读写。
  scope.legacyDb = scope.APP_STATE.affect.legacyDb = createLegacyEmotionDb(path.join(scope.STATE_DIR, 'emotion.db'), { log: log });
  const legacyBackend = scope.APP_STATE.affect.legacyBackend = {
    loadAll() {
      const out = {};
      for (const k of scope.legacyDb.allLegacyKeys()) {
        const rec = scope.legacyDb.loadLegacy(k);
        if (rec) out[k] = rec;
      }
      return out;
    },
    load: (k) => scope.legacyDb.loadLegacy(k),
    save: (k, rec) => scope.legacyDb.saveLegacy(k, rec)
  };
  scope.legacyBackendReady = scope.legacyDb.available;
  (function migrateEmotionJsonToDb() {
    if (!scope.legacyBackendReady) { log('[情绪迁移] emotion.db 不可用，旧账本仍走 JSON 文件（降级）'); return; }
    try {
      if (!fs.existsSync(scope.EMOTION_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(scope.EMOTION_FILE, 'utf8'));
      const convs = raw?.conversations && typeof raw.conversations === 'object' ? raw.conversations : null;
      if (!convs || !Object.keys(convs).length) return;
      // 幂等：目标表已有数据就不再覆盖（避免重启后把新账写回旧值）。
      if (scope.legacyDb.allLegacyKeys().length) return;
      let n = 0;
      for (const [k, rec] of Object.entries(convs)) if (scope.legacyDb.saveLegacy(k, rec)) n++;
      log(`[情绪迁移] 已把 ${n} 份按会话情绪+闸门迁入 emotion.db/emotion_legacy`);
      // 改名留档，不删：回滚只需改回文件名。
      try { fs.renameSync(scope.EMOTION_FILE, `${scope.EMOTION_FILE}.bak-ledgermig-${Date.now()}`); } catch (e) {
        log(`[情绪迁移] 旧文件改名失败（不影响新账本）：${e?.message ?? e}`);
      }
    } catch (error) {
      log(`[情绪迁移] 迁移失败，旧账本继续用 JSON：${error?.message ?? error}`);
    }
  })();
  scope.emotionStore = scope.APP_STATE.affect.emotionStore = createEmotionStore(scope.EMOTION_FILE, { log: log, backend: scope.legacyBackendReady ? legacyBackend : null });
  // 心念层（2026-11-09）：独立 store + 独立开关（config.socialV2.mind.enabled）。
  // 与 emotion 一样挂在入站入口记账、在唤醒提示词里只读；异常一律降级为空。
  scope.mindStore = scope.APP_STATE.affect.mindStore = createMindStore(scope.MIND_FILE, { log: log });

  // ── 一个自我，一份情绪（2026-10-30）──────────────────────────────────────
  //
  // 先说清账本关系，免得后来人误改：
  //   · 提示词的主线情绪走 peopleEmotion（按 QQ 号 + 一行全局心情），这一本**天生跨场景**：
  //     同一个人在群聊和私聊读的是同一条，被骂之后的火气走到哪个窗口都在。
  //   · emotionStore 是按会话存的旧账，只在「拿不到发言人 QQ」时兜底，
  //     但那也正是「群里一套心情、私聊另一套」的漏洞口。
  //   · 所以这里把旧账也并成一份：shared 不为 false 时，所有 key 都映射到 'self'。
  //     想退回「每个场景各自一份」，把 config 的 socialV2.emotion.shared 设成 false 即可。
  scope.SHARED_EMOTION_KEY = 'self';
  // emotionKeyOf 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 语音情绪路由（2026-11-03）：「这句话该用什么语气说」。
   *
   * 优先级：说话的人（AI）显式指定 > 当下情绪状态 > 基础参考。
   *
   * 为什么以显式指定为主：情绪状态是**跨句子的慢变量**（我现在有点累），
   * 而一句话该用什么语气是**逐句的快变量**（这句撒娇、下句哄人、再下句认真交代事）。
   * 只看状态，永远学不会"什么话该用什么情感"——同一份心情下也能说五种语气。
   * 状态只作兜底：AI 没说的时候，按她此刻最占上风的情绪自动配一个。
   */
  // 函数体已搬到 src/bridge-resolve-speak-emotion.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.resolveSpeakEmotionImpl = null;
  // resolveSpeakEmotion 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数
  // 启动时迁移一次：把 history 里已有的按会话记录并进 'self'，并留一份原文件备份。
  (function migrateSharedEmotionLegacyAccounts() {
    if (scope.cfg.socialV2?.emotion?.shared === false) return;
    try {
      const raw = scope.emotionStore.raw();
      const keys = Object.keys(raw?.conversations ?? {});
      if (!keys.length) return;
      if (keys.length === 1 && keys[0] === scope.SHARED_EMOTION_KEY) return;
      try {
        fs.copyFileSync(scope.EMOTION_FILE, `${scope.EMOTION_FILE}.bak-shared-${Date.now()}`);
      } catch (error) {
        log(`[情绪] 共享前备份失败（继续执行）：${error?.message ?? error}`);
      }
      const result = scope.emotionStore.mergeInto(scope.SHARED_EMOTION_KEY, keys);
      log(`[情绪] 已把 ${result.merged} 份按会话情绪并成一份（key=${scope.SHARED_EMOTION_KEY}，当前 ${result.label || '无标签'}）`);
    } catch (error) {
      log(`[情绪] 共享迁移失败（不影响启动）：${error?.message ?? error}`);
    }
  })();

  // ── 按人情绪 + 整体心情（2026-10-30）────────────────────────────────────
  //
  // 上面那个 emotionStore **按会话**存的：群聊里十个人共用一份档案，张三骂她、
  // 李四哄她，改的是同一个数字 —— 「她对张三是生气的」这句话根本不成立。
  // peopleEmotion 改成按 QQ 记账，并额外维护一份「整体心情」：被一个人搅坏的
  // 一天，见到别人也带着火（这就是「波及」）。
  //
  // 过渡期两本账并行：控制台 GET /api/socialV2/emotion 还读旧的那本，
  // 提示词侧已经切到 peopleEmotion。等控制台也切过去再删旧的。
  scope.peopleEmotion = scope.APP_STATE.affect.peopleEmotion = createPeopleEmotion({
    dbPath: path.join(scope.STATE_DIR, 'emotion.db'),
    getConfig: () => scope.cfg,
    log: log
  });

  // 情绪事件语义影子（2026-11-27）：只记录、不改账。
  // 事故背景：词表把「算了，还是点个外卖吧…12月1咱就回家了」判成不要你了，
  // 又把对嘱咐回的「好」判成敷衍。词表继续管召回，语义复核只留证据。
  scope.emotionShadow = scope.APP_STATE.affect.emotionShadow = createEmotionShadow({
    stateDir: scope.STATE_DIR,
    getConfig: () => scope.cfg,
    log: log,
    // 否决权（2026-11-28）：语义判定说「这话没这回事」时，撤销词表那笔**扣分**。
    // 只撤扣分（VETOABLE_EVENTS）、不撤加分；原记录不删，只减数值并落一条 revoke 流水。
    onVeto: (v) => {
      try {
        const types = new Set(v.drop || []);
        if (!types.size) return;
        const ctx = v.ctx || {};
        const ecfgNow = resolveEmotionConfig(scope.cfg);
        const reason = `语义否决：${v.reason}`;
        const gItems = (ctx.globalApplied || []).filter((a) => types.has(String(a.event)));
        const gRev = gItems.length
          ? scope.emotionStore.revokeApplied(scope.emotionKeyOf(v.key), gItems, ecfgNow, { reason, now: v.at })
          : { revoked: [] };
        const pItems = (ctx.personApplied || []).filter((a) => types.has(String(a.type)));
        const pRev = pItems.length
          ? scope.peopleEmotion.revokeInbound({
            qq: ctx.qq || v.qq || '',
            conv: v.key,
            applied: pItems,
            types: [...types],
            reason,
            at: v.at
          })
          : { revoked: [] };
        const done = [...(gRev.revoked || []), ...(pRev.revoked || [])].map((r) => r.type);
        if (done.length) {
          log(`[情绪·订正] ${v.key} 「${v.sender}」撤销 ${[...new Set(done)].join('/')}（${v.reason}）｜原话：${String(v.text || '').slice(0, 40)}`);
        }
      } catch (error) {
        log(`[情绪·订正] 撤销失败（不影响消息流）：${error?.message ?? error}`);
      }
    }
  });

  // 对方情绪余温账（2026-11-19）：独立文件，不塞 social-v2.json（那是字段白名单会抹掉新字段）。
  // 让对方的情绪像真人一样有惯性——上一句发火这句平静，也不该瞬间归零。
  scope.peerEmotionState = scope.APP_STATE.affect.peerEmotionState = createPeerEmotionState(scope.STATE_DIR, resolvePeerStateConfig(scope.cfg));

  // ── 好恶账本（2026-10-27）──────────────────────────────────────────────────
  //
  // 与 affinity 的分工：affinity 是「谁对我好不好」自动记账（零 token、纯词表），
  // taste 是「我对什么东西什么态度」——这个猜不出来，只能由她自己写（qq_taste）。
  //
  // 注入策略分两层（照抄 affinity 的成本模型）：
  //   · 完整清单只在 bootstrap 注入（buildTasteContext）；
  //   · 每轮唤醒只在该条消息真的提到账本里的东西时才注入一句（buildTasteNudge），
  //     没提到就是空串 —— 群里 90% 的闲聊与她记过的口味无关，不该为它们付费。
  scope.tasteStore = scope.APP_STATE.affect.tasteStore = createTasteStore(scope.TASTE_FILE, { log: log });

  // 函数体已搬到 src/bridge-taste-cfg.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tasteCfgImpl = null;
  // tasteCfg 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // tasteEnabled 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 当前口味的只读快照，供提示词使用：喜欢/讨厌各取 top N，外加表情审美。
  // 函数体已搬到 src/bridge-taste-snapshot-for-prompt.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.tasteSnapshotForPromptImpl = null;
  // tasteSnapshotForPrompt 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-build-taste-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildTasteLineImpl = null;
  // buildTasteLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 每轮一行口味（几十字，长期成本极低）：保证"她有立场"这件事不会被长会话稀释。
  // buildTasteOneLinerLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 临场提示：最近一条非自己消息提到了她记过的好恶才注入。
  // 函数体已搬到 src/bridge-build-taste-nudge-line.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildTasteNudgeLineImpl = null;
  // buildTasteNudgeLine 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // ── 桌面简报（2026-12-14）───────────────────────────────────────────────
  // 每轮唤醒读一次 state/resource.json（几百字节）与车道文件，翻成一两句人话。
  // 为什么不用定时器：唤醒本来就稀疏，读三个小 JSON ≈ 0.2ms，比养一个定时器便宜；
  // 为什么带 30 秒缓存：一次唤醒里提示词可能被拼两次（bootstrap 探测 + 正式），不必读两遍。
  // 采样侧（scripts/autonomous-resource.mjs）没跑时这里拿到 null，函数自己返回空串，一字不占。
  scope.deskBriefCache = { at: 0, line: '', offerLine: '' };

  // 函数体已搬到 src/bridge-build-desk-brief-lines.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.buildDeskBriefLinesImpl = null;
  // buildDeskBriefLines 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 表情审美的统计画像（纯本地，零 token）。造图与提示词共用。
  // currentMemeTaste 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数


  // 函数体已搬到 src/bridge-affinity-update.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.updateAffinityForMessageImpl = null;
  // updateAffinityForMessage 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  return false;
}
