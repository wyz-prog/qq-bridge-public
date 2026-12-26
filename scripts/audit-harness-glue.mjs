// 白盒 harness 的「拆分后补装配」胶水层（2026-12-16 从 audit-bridge-harness.mjs 抽出）。
//
// 为什么单独一个文件：stage-01（网关那段）在白盒里被桩成 no-op，但它内部用真模块装配的东西
// （freshAngle / deliverWake / compactRepeatBlocks / evaluateWakeTriggerV2）是唤醒投递链的依赖。
// 这些补装配纯属 harness 脚手架，不该把 harness 本体顶过 1200 行上限。
//
// 只做三件事：
//   1) 真 NodeApiClient 的 workspace/sessions 走真 HTTP（打不到本进程的 calls，且 fakeFetch 没有
//      headers，token exchange 会在 res.headers.get 上崩）→ 用 vm 里的桩面整面覆盖；
//   2) stage-01 建的纯函数/纯数据按同样依赖现场装配；
//   3) 缺就补，已有就不动（同一进程内多次建 harness 时不覆盖前一次的装配）。
import * as trackTurnEventMod from '../src/bridge-track-turn-event.js';
import * as dshClientMod from '../src/dsh/dsh-client.js';
import * as bridgeStateMod from '../src/bridge-state.js';

export async function glueSplitAssembly({ S, apiStub, botStub, safeFetchBufferStub }) {
  if (!S) throw new Error('glueSplitAssembly: 缺 S');

  // ① 调用面
  if (S.api) Object.assign(S.api, apiStub);

  // ①b bot：生产里由 stage-01b（网关那段）用 createOneBotClient 建，白盒把 stage-01b 桩掉了，
  // 于是 S.bot 一直是 undefined —— 表情同步 syncStickerLibrary 里 `bot.request(...)` 直接炸，
  // 一路退到找不到表情。这里把 FakeBot 桩挂上去，只补「没有」的情况。
  if (botStub && !S.bot) S.bot = botStub;

  // ①c 表情下载：拆分前 sendStickerV2 在 main 闭包里用同一作用域的 safeFetchBuffer，测试用
  // globals.safeFetchBuffer 就能接管下载；拆进 stage-15 后它捕获的是模块 import 的真实现，
  // 于是测试会真的去解析 public.invalid。globals 里给了桩就按同一份依赖重装 impl。
  if (botStub && typeof S.sendStickerV2 === 'function' && !S.sendStickerV2Impl && safeFetchBufferStub) {
    const { createSendStickerV2 } = await import('../src/bridge-sticker-send.js');
    const { findSticker, markStickerUsed } = await import('../src/sticker-lib.js');
    const { randInt } = await import('../src/bridge-pure-utils-misc.js');
    S.sendStickerV2Impl = createSendStickerV2({
      findSticker,
      safeFetchBuffer: safeFetchBufferStub,
      randInt,
      markStickerUsed,
      captureSendGuard: S.captureSendGuard,
      syncStickerLibrary: S.syncStickerLibrary,
      assertGroupSpeakable: S.assertGroupSpeakable,
      saveStickerStoreSafe: S.saveStickerStoreSafe,
      MAX_MEDIA_BYTES: S.MAX_MEDIA_BYTES,
      cfg: S.cfg,
      getStickerEntries: () => S.stickerEntries,
      setStickerEntries: (v) => { S.stickerEntries = v; },
      getSendChain: () => S.sendChain,
      setSendChain: (v) => { S.sendChain = v; },
      sleep: S.sleep,
    });
  }

  // ①d 收尾提醒：buildWakeReminderPromptV2 生产由 stage-01（白盒被桩）懒装配，S 上没有。
  // 回归用例 #29 要验「收尾提醒也带身份段」→ 按 stage-01 同一份依赖现场装配（缺才补，失败留给用例判）。
  if (typeof S.buildWakeReminderPromptV2 !== 'function') {
    try {
      const { createBuildWakeReminderPromptV2 } = await import('../src/bridge-build-wake-reminder-prompt-v2.js');
      const { TOOL_REAL_NAME_LINE } = await import('../src/prompt-templates.js');
      const impl = createBuildWakeReminderPromptV2({
        TOOL_REAL_NAME_LINE,
        selfIdentityTextV2: S.selfIdentityTextV2,
        sessionKeyTokenLinesV2: S.sessionKeyTokenLinesV2,
        preSleepWaitMsV2: S.preSleepWaitMsV2,
        v2ToolEnabled: S.v2ToolEnabled,
        readRoleState: S.readRoleState,
      });
      S.buildWakeReminderPromptV2 = (...a) => impl(...a);
    } catch { /* 依赖缺失不在这里炸，用例会明确报缺 */ }
  }

  // ② freshAngle.build：bridge-wake-prompt L931 每次唤醒都要调
  if (!S.freshAngle || typeof S.freshAngle.build !== 'function') {
    S.freshAngle = { build: () => '' };
  }

  // ③ deliverWake：bridge-wake-delivery.js（8 个依赖都在 S 上）
  if (typeof S.deliverWake !== 'function') {
    const { createWakeDelivery } = await import('../src/bridge-wake-delivery.js');
    S.deliverWake = createWakeDelivery({
      addPendingWakeKey: (...a) => S.addPendingWakeKey?.(...a),
      armPendingWakeLease: (...a) => S.armPendingWakeLease?.(...a),
      dropPendingWakeKey: (...a) => S.dropPendingWakeKey?.(...a),
      disarmPendingWakeLease: (...a) => S.disarmPendingWakeLease?.(...a),
      deliverPrompt: (...a) => S.deliverPrompt(...a),
      saveSocialV2State: () => S.saveSocialV2State?.(),
      setupSleepTimerV2: (k) => S.setupSleepTimerV2?.(k),
      log: () => {},
    });
  }

  // ④ compactRepeatBlocks / evaluateWakeTriggerV2：deliverPromptNow L184 会调
  if (typeof S.compactRepeatBlocks !== 'function') {
    const { createRepeatWake } = await import('../src/bridge-repeat-wake.js');
    const repeatWake = createRepeatWake({
      cfg: S.cfg,
      REPEAT_BLOCK_PATTERNS: S.REPEAT_BLOCK_PATTERNS,
      REPEAT_TAIL_PATTERNS: S.REPEAT_TAIL_PATTERNS,
      readRoleInjectLedger: S.readRoleInjectLedger,
      ROLE_FULL_REFRESH_ROUNDS_DEFAULT: S.ROLE_FULL_REFRESH_ROUNDS_DEFAULT,
      saveRoleInjectLedger: S.saveRoleInjectLedger,
      refreshGroupMuteV2: S.refreshGroupMuteV2,
      groupBudgetOf: S.groupBudgetOf,
      decideWakeV2: S.decideWakeV2,
      fatigueTierV2: S.fatigueTierV2,
      peopleEmotion: S.peopleEmotion,
      selfNickname: S.selfNickname,
      getState: () => S.state,
      setState: (v) => { S.state = v; },
    });
    S.compactRepeatBlocks = repeatWake.compactRepeatBlocks;
    if (typeof S.evaluateWakeTriggerV2 !== 'function') S.evaluateWakeTriggerV2 = repeatWake.evaluateWakeTriggerV2;
  }
}

// ── R5：trackTurnEvent 现场装配（2026-12-17 从 harness 搬出，给 harness 腾行数）────────────
// 它只在 stage-01b（白盒被桩）的作用域里建，S 上没有；用真模块 + 真状态 Map 现场装配，
// 只把「副作用」依赖（换本子/退役）桩成 no-op —— 断言要看的 collector 生命周期仍是真逻辑。
// 按 S 缓存（WeakMap）：原实现在 bridgeHarness 的闭包里缓存，一个 harness 一份；
// 改成模块级单例会跨 harness 串 collector 状态，所以键必须是 S。
const trackTurnEventCache = new WeakMap();
export function makeTrackTurnEvent(S) {
  const hit = trackTurnEventCache.get(S);
  if (hit) return hit;
  const { createTrackTurnEvent } = trackTurnEventMod;
  const noop = () => {};
  const fn = createTrackTurnEvent({
    pendingRotateOnTurnStart: bridgeStateMod.pendingRotateOnTurnStart,
    collectors: bridgeStateMod.collectors,
    createTurnCollector: dshClientMod.createTurnCollector,
    currentContextTokens: () => 0,
    compactionTriggerTokens: () => 0,
    compactionGuardCfg: () => ({ ratio: 0.95 }),
    scheduleSessionRotateBeforeCompaction: noop,
    runPendingRetire: noop,
    maybeRotateBeforeCompaction: noop,
    turnLastEventAt: S.turnLastEventAt ?? new Map(),
    reverse: S.reverse ?? new Map(),
    turnWaitCounts: S.turnWaitCounts ?? new Map(),
    v2TurnStartAt: S.v2TurnStartAt ?? new Map(),
    turnLeaseNoted: S.turnLeaseNoted ?? new Map(),
    canonicalV2Key: S.canonicalV2Key ?? ((k) => k), // gitleaks:allow —— 会话 key 归一化函数，不是凭据
  });
  trackTurnEventCache.set(S, fn);
  return fn;
}