// 运行时状态与模式切换端点：GET /api/status、POST /api/mode。
// 从 bridge.js startConsoleServer 的内联 if 链整段搬出（2026-12-15 第八刀）。
// 行为逐字保持，没有顺手改任何逻辑；改造只有一类：三个 let 变量换成 getter/setter 回调。
//
// 为什么必须这么改：currentMode / lastMode / closedAgentPreset 都是 bridge.js main 里的
// let 基本值，ESM 的 import 绑定只读，模块里赋值会直接 TypeError。所以读走 getXxx()、
// 写走 setXxx()，实际写操作留在 bridge.js。这与第七刀的 bumpSessionEpoch 是同一个解法。
//
// /api/status 里有一段不能动的安全边界（2026-11 的事）：带 x-agent-token 或 x-agent-call
// 的调用来自 QQ 群里的 AI，只能拿到「它自己该知道的」运行状态。ownerQQ、白名单、activity
// 是跨群管理信息，一旦漏给会话级主体，A 群的 AI 就能读到 B 群的内容。所以第一个分支必须
// 原样保留在完整对象之前，且只返回五个字段。
import path from 'node:path';

export const REQUIRED_DEPS = [
  "readRoleState",
  "readActivityTail",
  "normalizeModeInput",
  "VALID_MODES",
  "readJsonSafe",
  "atomicWriteJson",
  "STATE_DIR",
  "unwrap",
  "log",
  "sendJson",
  "readBody",
  "cfg",
  "socialV2",
  "snowlumaHealthSnapshot",
  "v2TurnStartAt",
  "oldestPendingWakeAtV2",
  "pendingWakeMaxWaitMs",
  "busyReasonV2",
  "hasRealInflightV2",
  "pendingWakeStats",
  "steerStats",
  "api",
  "cleanupSocialForModeChange",
  "clearAllSocialV2Timers",
  "drainAllPromptQueues",
  "reconcileSessionPolicies",
  "setupSleepTimerV2",
  "scheduleProactiveCheckV2",
  "getCurrentMode",
  "getClosedAgentPreset",
  "getDshReady",
  "setCurrentMode",
  "setClosedAgentPreset",
  "setLastMode"
];

/**
 * @param {object} deps 见 REQUIRED_DEPS
 * @returns {(ctx: {req: import('node:http').IncomingMessage, url: URL}) => Promise<boolean>} 命中返回 true
 */
export function createRuntimeStateRoutes(deps) {
  const { readRoleState, readActivityTail, normalizeModeInput, VALID_MODES, readJsonSafe, atomicWriteJson, STATE_DIR, unwrap, log, sendJson, readBody, cfg, socialV2, snowlumaHealthSnapshot, v2TurnStartAt, oldestPendingWakeAtV2, pendingWakeMaxWaitMs, busyReasonV2, hasRealInflightV2, pendingWakeStats, steerStats, api, cleanupSocialForModeChange, clearAllSocialV2Timers, drainAllPromptQueues, reconcileSessionPolicies, setupSleepTimerV2, scheduleProactiveCheckV2, getCurrentMode, getClosedAgentPreset, getDshReady, setCurrentMode, setClosedAgentPreset, setLastMode } = deps;
  return async function handleRuntimeState({ req, url }) {
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const rs = readRoleState();
      // 带 agent token 的调用来自 QQ 群里的 AI：只能拿到它自己该知道的运行状态。
      // activity 是**全局**收发摘要（含其它群的发言片段与告警），ownerQQ/白名单属于管理信息，
      // 都不能给到会话级主体，否则 A 群的 AI 能读到 B 群的内容。
      // 判定「是不是智能体调用」必须同时看 x-agent-call：无令牌的智能体调用
      // （旧只读工具的模式探测）不带 x-agent-token，但它同样**绝不能**拿到管理端字段
      // —— ownerQQ / 白名单 / activity（含其它群的发言片段）是跨群管理信息。
      // 只认 token 会让这类请求落到下面的完整对象上，等于把 A 群的 AI 变成管理端。
      if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({
          mode: getCurrentMode(),
          role: rs.role ?? null,
          roleMode: rs.mode ?? 'active',
          dshReady: getDshReady(),
          socialV2Paused: socialV2.paused,
        });
        return true;
      }
      sendJson({
        mode: getCurrentMode(),
        closedAgentPreset: getClosedAgentPreset(),
        // 2026-11-15：报自己的 pid。「重启前守卫」原来只能读 state/bridge.lock 判断
        // 「换没换上新实例」，多一处文件竞态；直接给 pid 就有了唯一可信来源。
        pid: process.pid,
        role: rs.role ?? null,
        roleMode: rs.mode ?? 'active',
        dshReady: getDshReady(),
        ownerQQ: cfg.ownerQQ ?? null,
        allowGroups: cfg.allow?.groups ?? [],
        allowPrivate: cfg.allow?.private ?? [],
        socialV2Paused: socialV2.paused,
        // 上游健康只给操作者看：它包含网关诊断信息（good/hint），
        // 属于管理侧观测，不该进 QQ 会话里那个受限的智能体视图。
        snowluma: snowlumaHealthSnapshot(),
        // 2026-11-15：给「重启前守卫」用。正在跑的回合一旦被重启掐断，DSH 侧工具会
        // 打到已关闭的连接（现场：`Error: 发送失败: fetch failed`），回复静默丢失。
        // 只报**租约内**的回合：v2TurnStartAt 里可能残留超期条目（3 分钟租约兜底），
        // 把过期项也报成 busy 会让守卫永远不敢重启。
        busyTurns: (() => {
          const now = Date.now();
          const out = [];
          for (const [sid, at] of v2TurnStartAt) {
            const since = Number(at);
            if (Number.isFinite(since) && now - since < 180000) {
              out.push({ sessionId: sid, since, runningMs: now - since });
            }
          }
          return out;
        })(),
        // 2026-11-30 C 方案：把「发了消息在等待」变成可观测信号。
        // 只列有积压的会话；oldestWaitMs 用不可刷新的 firstAt 算，
        // 这样界面上看到的等待时长与排队让位定时器用的是同一口径。
        pendingWakes: (() => {
          const now = Date.now();
          const out = [];
          for (const [key, st] of socialV2.conversations) {
            const q = Array.isArray(st?.pendingWakeReasons) ? st.pendingWakeReasons : [];
            if (!q.length) continue;
            const oldest = oldestPendingWakeAtV2(st);
            const unread = Array.isArray(st?.unread) ? st.unread : [];
            let oldestUnreadAt = 0;
            for (const m of unread) {
              const t = Number(m?.time) || 0;
              if (t > 0 && (!oldestUnreadAt || t < oldestUnreadAt)) oldestUnreadAt = t;
            }
            out.push({
              key,
              queued: q.length,
              reasons: q.map((r) => (r?.merged === true
                ? `merged(${(Array.isArray(r.reasons) ? r.reasons : [r.reason]).join('+')})`
                : String(r?.reason ?? ''))),
              oldestWaitMs: oldest ? now - oldest : 0,
              maxWaitMs: pendingWakeMaxWaitMs(),
              busyReason: busyReasonV2(key, st),
              realInflight: hasRealInflightV2(key),
              // 2026-12-09 D 方案：每会话最老未读年龄，一眼看出「她是真在忙还是这条压了很久」。
              unreadCount: unread.length,
              oldestUnreadAgeMs: oldestUnreadAt ? now - oldestUnreadAt : 0
            });
          }
          return out.sort((a, b) => b.oldestWaitMs - a.oldestWaitMs);
        })(),
        // 2026-12-09 D 方案：暂存/合并/丢弃/让位/看门狗的累计计数 + 全局最长等待。
        pendingWakeStats: { ...pendingWakeStats },
        // 2026-12-09：回合内中途插话（steer）累计观测。captured=触发次数，messages=累计条数。
        steer: { ...steerStats },
        pendingWakeLongestWaitMs: (() => {
          const now = Date.now();
          let longest = 0;
          for (const [, st] of socialV2.conversations) {
            const oldest = oldestPendingWakeAtV2(st);
            if (oldest) longest = Math.max(longest, now - oldest);
          }
          return longest;
        })(),
        activity: readActivityTail(100)
      });
      return true;
    }
    // /api/presets 已搬出：src/console-routes-role-preset.js（第 47 刀，2026-12-14）
    if (req.method === 'POST' && url.pathname === '/api/mode') {
      const body = await readBody();
      // 规范名与历史名都接受，落盘的始终是内部拼写（见 MODE_INPUT_ALIASES）。
      const requestedMode = normalizeModeInput(body.mode);
      if (!requestedMode) {
        sendJson({ ok: false, error: `mode 必须是 ${VALID_MODES.join(' / ')}（simulation 为 reserved2 的规范名）` }, 400);
        return true;
      }
      const existing = readJsonSafe(path.join(STATE_DIR, 'mode.json'), {});
      const next = {
        mode: requestedMode,
        // 未显式传 preset 时保留原值；原值也没有就留空（= 用 DSH 默认 preset）。
        ...(body.closedAgentPreset !== undefined
          ? { closedAgentPreset: String(body.closedAgentPreset ?? '') }
          : { closedAgentPreset: String(existing.closedAgentPreset ?? '') })
      };
      atomicWriteJson(path.join(STATE_DIR, 'mode.json'), next);
      // 用字符串判断而非真值判断：空串是「显式清空 preset」，也要生效。
      setClosedAgentPreset(next.closedAgentPreset);
      // 写穿到 DSH 设置。refreshMode() 每 5 秒跑一次且以 DSH 的值为准（插件的 base 保证
      // 该命名空间永远有值），所以只写本地 state/mode.json 会在下一次轮询时被静默回滚。
      // 写穿的是**内部拼写**（`simulation` 会写成 `reserved2`）：DSH 里那份值会被 refreshMode
      // 读回来当 `getCurrentMode()` 用，存规范名会让下游那些 `=== 'reserved2'` 判断失效。
      let dshSynced = false;
      try {
        // unwrap() 在 result.ok 为 false 时直接抛错，所以能执行到下一行即代表写穿已成功
        // （不要在这里再判断 updated?.ok —— 解包后的值恒为真，那样的分支是死代码）。
        unwrap(await api.settings.update({ ns: 'qq-mode', patch: { mode: requestedMode } }), 'settings.update');
        dshSynced = true;
      } catch (error) {
        log(`控制台：模式写穿 DSH 设置失败（${error?.message ?? error}）；本次仅写本地，下次 DSH 轮询会覆盖回滚`);
      }
      // 下面这两个判断比较的是「模式真的变了吗」。必须用归一后的值：拿 `body.mode` 比，
      // 把 `simulation` 与 `reserved2` 当成两种模式，会在模式其实没变时清掉二代定时器与排队投递。
      if (getCurrentMode() === 'reserved' && requestedMode !== 'reserved') {
        cleanupSocialForModeChange();
        log('控制台：模式离开一代仿真模式，清理社交状态');
      }
      if (getCurrentMode() === 'reserved2' && requestedMode !== 'reserved2') {
        clearAllSocialV2Timers();
        drainAllPromptQueues('模式切换，已取消排队中的投递');
        log('控制台：模式离开二代仿真模式，清理 reserved2 定时器与排队投递');
      }
      setCurrentMode(requestedMode);
      setLastMode(requestedMode);
      reconcileSessionPolicies();
      if (requestedMode === 'reserved2') {
        for (const key of socialV2.conversations.keys()) {
          setupSleepTimerV2(key);
          scheduleProactiveCheckV2(key);
        }
        log('控制台：模式进入二代仿真模式，重建有限睡眠定时器');
      }
      log(`控制台：模式已设置为 ${requestedMode}${next.closedAgentPreset ? `（closed-agent preset: ${next.closedAgentPreset}）` : ''}${dshSynced ? '' : ' [仅本地，DSH 未同步]'}`);
      sendJson({ ok: true, mode: requestedMode, closedAgentPreset: next.closedAgentPreset, dshSynced });
      return true;
    }
    return false;
  };
}
