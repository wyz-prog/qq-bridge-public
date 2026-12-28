// 整段搬出：checkDshOnce（原 src/bridge.js L7147~L7288，共 142 行）
// 箭头闭包逐字保留；闭包外依赖全部显式注入。
// 2026-12-16 合并移植：baseline 的 5683314 在探活里接入了断档落账（noteDshDown/noteDshUp），
// 那段代码原本写在 bridge.js 单体里，拆分后这里才是探活的真位置——不移植，合并上线就丢断档事实。
import fs from 'node:fs';
import { noteDshDown, noteDshUp, noteDshSeen, recoverOutageFromLastSeen, LAST_SEEN_FILE } from './dsh-outage.mjs';
import { classifyProbeFailure } from './probe-failure-classify.mjs';

// 每个进程只做一次「用落盘 lastSeen 补记断档」的检查（2026-12-27）。
// 为什么不能每次都做：探活 5s 一轮，若每轮都补，会把同一段断档按不同 from 重放成几十条。
// 也不能只靠内存 downAt：进程一重启（电脑休眠必重启），它就从 0 起，长断档全丢。
let lastSeenRecoveryDone = false;
export function createCheckDshOnce(deps) {
  const getDshPresetIds = deps.getDshPresetIds;
  const getCurrentMode = deps.getCurrentMode;
  const slangWindows = deps.slangWindows;
  const getDshFailStreak = deps.getDshFailStreak;
  const setDshFailStreak = deps.setDshFailStreak;
  const setDshStallAlerted = deps.setDshStallAlerted;
  const getDshReady = deps.getDshReady;
  const setDshReady = deps.setDshReady;
  const getLastMode = deps.getLastMode;
  const setLastMode = deps.setLastMode;
  const getWakeRecoverySpawned = deps.getWakeRecoverySpawned;
  const setWakeRecoverySpawned = deps.setWakeRecoverySpawned;
  const getDshFailSince = deps.getDshFailSince;
  const setDshFailSince = deps.setDshFailSince;
  const DSH_PROBE_TIMEOUT_MS = deps.DSH_PROBE_TIMEOUT_MS;
  const DSH_STALL_AFTER = deps.DSH_STALL_AFTER;
  const ROOT = deps.ROOT;
  const STATE_DIR = deps.STATE_DIR;
  const alertDshStall = deps.alertDshStall;
  const api = deps.api;
  const cfg = deps.cfg;
  const cleanupSocialForModeChange = deps.cleanupSocialForModeChange;
  const clearAllSocialV2Timers = deps.clearAllSocialV2Timers;
  const drainAllPromptQueues = deps.drainAllPromptQueues;
  const flushQueue = deps.flushQueue;
  const intelligentIntegration = deps.intelligentIntegration;
  const log = deps.log;
  const maybeQueueSlangExtraction = deps.maybeQueueSlangExtraction;
  const path = deps.path;
  const pickVisionTier = deps.pickVisionTier;
  const probeDshPort = deps.probeDshPort;
  const reconcileSessionPolicies = deps.reconcileSessionPolicies;
  const recordDshUnavailable = deps.recordDshUnavailable;
  const refreshMode = deps.refreshMode;
  const refreshPresetList = deps.refreshPresetList;
  const scheduleProactiveCheckV2 = deps.scheduleProactiveCheckV2;
  const setupSleepTimerV2 = deps.setupSleepTimerV2;
  const getSocialV2 = deps.getSocialV2;
  const spawn = deps.spawn;

  return async () => {
    let ok = false;
    let errMsg = '';
    // ① 自带超时：绝不让一次卡死拖住整个 5 秒轮询。
    //
    // 为什么不能只靠 Promise.race：race 只让「等待方」脱身，底层那个 HTTP 请求还挂在
    // 僵死的服务上跑满客户端的 30s 超时。轮询 5s 一轮 ⇒ 稳态下有 30/6 ≈ 5 个请求同时
    // 对着一个不答复的端口挂着（2026-11-23 夹具实测并发峰值 5）。所以这里挂一个
    // AbortController，超时当场把请求掐掉。settings.describe 的第二个参数会一路透传
    // 到基类 `AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])`（dsh-host-apiproxy
    // client.js:305 → postJson），abort 真的能中断 fetch，不是只丢个结果。
    const ctrl = new AbortController();
    const call = api.settings.describe({}, ctrl.signal);
    let timer;
    try {
      await Promise.race([
        call,
        new Promise((_, rej) => {
          timer = setTimeout(() => rej(new Error(`超过自身上限 ${DSH_PROBE_TIMEOUT_MS}ms 无响应`)), DSH_PROBE_TIMEOUT_MS);
        }),
      ]);
      ok = true;
    } catch (e) {
      errMsg = String(e?.message || e);
    } finally {
      clearTimeout(timer);
      if (!ok) {
        // 超时/失败：立刻掐掉还在飞的请求，别让它留到 30s 后自己超时。
        try { ctrl.abort(); } catch { /* 中止已超时的请求，失败不影响本次判定 */ }
      }
      // 对方可能永远不 resolve：这个 promise 的拒绝必须当场吃掉，
      // 否则延迟到超时之后会变成 unhandledRejection，把桥接自己掀翻。
      if (typeof call?.catch === 'function') call.catch(() => {});
    }
    if (ok) {
      const lastSeenFile = path.join(STATE_DIR, LAST_SEEN_FILE);
      // 跨进程 / 跨休眠补记（2026-12-27）：本进程第一次探活成功时，先看磁盘上
      // 上一次「还在」是什么时候。够长就补一笔 outage —— 这是内存 downAt 永远
      // 抓不到的那类断档（电脑睡了 9 小时、桥接重启、DSH 被 guard 杀过）。
      if (!lastSeenRecoveryDone) {
        lastSeenRecoveryDone = true;
        try {
          const rec = recoverOutageFromLastSeen(Date.now(), {
            lastSeenFile,
            reason: '桥接或电脑断开后重新连上（跨进程补记）'
          });
          if (rec.ok && rec.ms) {
            log(`[outage] 补记跨进程断档 ${(rec.ms / 60000).toFixed(1)} 分钟（${new Date(rec.from).toLocaleString('zh-CN')} → ${new Date(rec.to).toLocaleString('zh-CN')}）`);
          } else if (rec.reason && rec.reason !== 'too-short' && rec.reason !== 'no-last-seen') {
            log(`[outage] 跨进程补记未落账：${rec.reason}`);
          }
        } catch { /* 补记失败不影响探活 */ }
      }
      try { noteDshSeen(Date.now(), { lastSeenFile }); } catch { /* 落盘失败不影响探活 */ }
      if (getDshFailStreak() > 0) {
        const secs = Math.round((Date.now() - getDshFailSince()) / 1000);
        log(`DSH 恢复：此前连续失败 ${getDshFailStreak()} 次 / 约 ${secs}s`);
        // 断档落账（2026-12-16 合并移植）：这次她真的"不在"过，把起止写进事件真相源，
        // 让她醒来时能说出「我刚回来，之前不在多久」——不写，恢复后就当没发生。
        try {
          const o = noteDshUp(Date.now(), { reason: 'DSH 探测连续失败后恢复' });
          if (o.ok && o.ms) log(`[outage] 已记断档 ${(o.ms / 60000).toFixed(1)} 分钟（${Math.round(o.from / 1000)} → ${Math.round(o.to / 1000)}）`);
        } catch { /* 落账失败不影响恢复 */ }
        setDshFailStreak(0);
        setDshStallAlerted(false);
      }
      await refreshMode();
      // DSH 起来后拉一次 preset 清单；DSH 重启（getDshReady() 由 false 变 true）时再拉一次。
      if (!getDshReady() || getDshPresetIds().length === 0) {
        try { await refreshPresetList(); } catch (e) { log(`DSH 恢复后拉 preset 清单失败，留给下一轮探测：${e?.message || e}`); }
      }
      reconcileSessionPolicies();
      if (!getDshReady()) {
        setDshReady(true);
        setLastMode(getCurrentMode());
        log(`DSH 已就绪（模式: ${getCurrentMode()}）`);
        // 「看图档自检」（2026-11-17）：把私聊/群聊两个探针 key 的选档结果打出来。
        // 为什么要有：换档逻辑只在「真有人发图」那一刻才会跑，一旦选错，日志里只看到
        // 小吉说"看不见"，看不出它当时停在哪个档上。自检把答案提前到启动那一秒，
        // 且延迟 2s（避开 TDZ：窗口表/上下文缓存这些 const 在本行之后才初始化）。
        setTimeout(() => {
          for (const probe of ['private:__probe__', 'group:__probe__']) {
            try {
              const vt = pickVisionTier(probe);
              log(vt
                ? `[vision] 看图档自检 ${probe.split(':')[0]} → ${vt.provider}/${vt.model}${vt.via === 'direct' ? '（直读）' : `（${vt.via}）`}`
                : `[vision] 看图档自检 ${probe.split(':')[0]} → 无可用识图档（这一轮有图也只能当看不见）`);
            } catch (error) {
              log(`[vision] 看图档自检失败（${probe}）：${error?.message ?? error}`);
            }
          }
        }, 2000);

        // 启动智能会话管理（如果启用）
        if (intelligentIntegration && cfg.socialV2?.intelligentSession?.enabled) {
          try {
            intelligentIntegration.startIntelligentManagement();
            log('✅ 智能会话管理已启动');
          } catch (e) {
            log('⚠️ 智能会话管理启动失败: ' + e.message);
          }
        }

        if (getCurrentMode() === 'reserved2') {
          // 首次确定模式为 reserved2 后再恢复持久化的有限睡眠定时器，
          // 避免在 initial chat 模式下设置定时器导致 timeout 唤醒被模式守卫吞掉。
          for (const key of getSocialV2().conversations.keys()) {
            setupSleepTimerV2(key);
            scheduleProactiveCheckV2(key);
          }
          log('桥接模式已确定为 reserved2，恢复有限睡眠定时器');
        }
        try { await flushQueue(); } catch (error) { log('补投队列异常:', error?.message ?? error); }
        // 重启后补投「丢失的唤醒」：唤醒计划是内存 setTimeout，进程一换就没了，
        // 消息会停在未读。这里以隐藏子进程跑一次补偿检查（不建控制台窗口），
        // 不依赖任何外部常驻守护，也不受宿主进程树回收影响。
        if (!getWakeRecoverySpawned()) {
          setWakeRecoverySpawned(true);
          try {
            const wakeGuard = path.join(ROOT, 'scripts', 'wake-guard.mjs');
            if (!fs.existsSync(wakeGuard)) throw new Error('ROOT 下没有 scripts/wake-guard.mjs（干净检出/测试沙箱）');
            const g = spawn(process.execPath, [wakeGuard, '--once', '--delay', '35'],
              { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
            g.unref();
            log('已安排重启补投检查（wake-guard --once，35s 后执行）');
          } catch (error) { log('补投检查启动失败:', error?.message ?? error); }
        }
        // DSH 恢复后，把离线期间攒下的黑话学习窗口补触发
        for (const key of [...slangWindows.keys()]) maybeQueueSlangExtraction(key);
      } else if (getCurrentMode() !== getLastMode()) {
        if (getLastMode() === 'reserved' && getCurrentMode() !== 'reserved') {
          cleanupSocialForModeChange();
          log('桥接模式已离开一代仿真模式，清理社交状态');
        }
        if (getLastMode() === 'reserved2' && getCurrentMode() !== 'reserved2') {
          clearAllSocialV2Timers();
          drainAllPromptQueues('模式切换，已取消排队中的投递');
          log('桥接模式已离开二代仿真模式，清理 reserved2 定时器与排队投递');
        }
        if (getCurrentMode() === 'reserved2' && getLastMode() !== 'reserved2') {
          for (const key of getSocialV2().conversations.keys()) {
            setupSleepTimerV2(key);
            scheduleProactiveCheckV2(key);
          }
          log('桥接模式已进入二代仿真模式，重建有限睡眠定时器');
        }
        log(`桥接模式已切换为: ${getCurrentMode()}`);
        setLastMode(getCurrentMode());
      }
    } else {
      // ③ 失败先分类：端口探测区分「进程不在 / 端口在听但 RPC 瞬断 / 临界卡死」。
      // 只有确定掉线（offline）或临界（silent）才按不可用处理；alive（端口应答、404/5xx/鉴权）
      // 是服务层在的瞬断，不再误记断档、不翻可用标志。
      const p = await probeDshPort();
      const cls = classifyProbeFailure(p.kind, errMsg);
      const recordOutage = cls.recordOutage;
      setDshFailStreak(getDshFailStreak() + 1);
      if (getDshFailStreak() === 1) {
        setDshFailSince(Date.now());
        // 断档起点：仅确定掉线/临界才记；alive 瞬断不落起点，避免单轮抖动拉长断档。
        if (recordOutage) {
          try { noteDshDown(getDshFailSince()); } catch { /* 记账失败不影响探活 */ }
        }
      }
      if (getDshReady() && recordOutage) {
        setDshReady(false);
        log(`⚠️ DSH 不可用（重启中？），QQ 消息将入队等待${errMsg ? `：${errMsg}` : ''}｜${cls.reason}`);
        try { await recordDshUnavailable({ stateDir: STATE_DIR, errMsg, failStreak: getDshFailStreak(), probe: probeDshPort, apiBase: api.baseUrl, convs: getSocialV2()?.conversations?.size }); } catch { /* B2 现场快照，细节见 src/dsh-snapshot.js；失败不影响主探测 */ }
      } else if (!recordOutage) {
        log(`[探活] ${cls.category}：${cls.reason} —— 服务层在，本轮不记断档、不翻可用标志`);
      }
      if (getDshFailStreak() === DSH_STALL_AFTER) {
        if (p.kind === 'silent') {
          alertDshStall(p.detail);
        } else {
          log(`DSH 连续 ${getDshFailStreak()} 次探测失败，端口=${p.kind}（${p.detail}）`
            + (p.kind === 'closed' ? '：进程不在，交给 dsh-guard 拉起' : '：服务层仍应答复但 RPC 失败，可能是鉴权/初始化'));
        }
      }
    }
  };
}
