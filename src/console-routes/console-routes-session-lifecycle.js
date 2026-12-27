// 会话生命周期端点：清除单个会话上下文 / 清空整个 QQ 工作区。
// 从 bridge.js startConsoleServer 的内联 if 链整段搬出（2026-12-15 第七刀）。
//
// 为什么搬：这两条是整个控制台最长、最容易改错的两块（153 行 / 49 个依赖），
// 也是历史事故高发区 —— 2026-10-27 私聊被误清两次，表现都是「私聊少了昨天的记忆」。
// 搬出来最大的好处是它们第一次有了自己的测试；行为逐字保持原样，没有顺手改任何逻辑。
//
// 两点必须知道：
// 1) sessionEpoch 是 bridge.js main 里的 let 基本值。ESM 的 import 绑定只读，
//    模块里写 sessionEpoch++ 会直接 TypeError。所以走 bumpSessionEpoch 回调，
//    写操作留在 bridge.js，模块只负责调用。这是所有 let 状态的通用搬法。
// 2) 归档守卫（canArchiveSession）是 2026-10-27 事故后的补丁：私聊会话只清上下文、
//    不归档。这条守卫在本模块里有两处，都不要动。
//
// ⚠️ 这两个 import 是踩出来的：搬过来的代码用 path.resolve 判 cwd、用 fs 清活动日志，
// 第一版漏了 import，运行时 ReferenceError 被外层 catch{} 吞掉 —— 接口照样 200，
// 只有「工作区没真清」。测试里那条「私聊只停不归档」就是因此红了。
import path from 'node:path';
import fs from 'node:fs';

export const REQUIRED_DEPS = [
  "readBody",
  "sendJson",
  "isOwnerPrivateKey",
  "markRetiredSessionTitle",
  "cancelPendingEntry",
  "drainPromptQueue",
  "cancelSocialTimers",
  "clearSocialV2Timers",
  "dropPendingWakeKey",
  "saveSocialV2State",
  "drainAllPromptQueues",
  "cancelAllSocialTimers",
  "clearAllSocialV2Timers",
  "log",
  "forgetAgentToken",
  "saveState",
  "withTimeout",
  "canArchiveSession",
  "unwrap",
  "reverse",
  "sendToolSucceededSessions",
  "pendingSendToolCalls",
  "v2TurnStartAt",
  "turnLeaseNoted",
  "toolCallNames",
  "pending",
  "queued",
  "queuedHintAt",
  "sessionPromises",
  "slangWindows",
  "slangExtractionCooldowns",
  "slangSubmitTimes",
  "wakeConfigUpdatedKeys",
  "markReadCalledKeys",
  "wakeConfigMissCount",
  "modelAppliedSessions",
  "collectors",
  "messageMediaStore",
  "seenForwardIds",
  "CONVERSATION_TOKENS",
  "KNOWN_AGENT_TOKENS",
  "state",
  "social",
  "socialV2",
  "api",
  "DSH_CONTROL_TIMEOUT_MS",
  "STATE_DIR",
  "ACTIVITY_LOG",
  "bumpSessionEpoch"
];

/**
 * @param {object} deps 见 REQUIRED_DEPS
 * @returns {(ctx: {req: import('node:http').IncomingMessage, url: URL}) => Promise<boolean>} 命中返回 true
 */
export function createSessionLifecycleRoutes(deps) {
  const { readBody, sendJson, isOwnerPrivateKey, markRetiredSessionTitle, cancelPendingEntry, drainPromptQueue, cancelSocialTimers, clearSocialV2Timers, dropPendingWakeKey, saveSocialV2State, drainAllPromptQueues, cancelAllSocialTimers, clearAllSocialV2Timers, log, forgetAgentToken, saveState, withTimeout, canArchiveSession, unwrap, reverse, sendToolSucceededSessions, pendingSendToolCalls, v2TurnStartAt, turnLeaseNoted, toolCallNames, pending, queued, queuedHintAt, sessionPromises, slangWindows, slangExtractionCooldowns, slangSubmitTimes, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, modelAppliedSessions, collectors, messageMediaStore, seenForwardIds, CONVERSATION_TOKENS, KNOWN_AGENT_TOKENS, state, social, socialV2, api, DSH_CONTROL_TIMEOUT_MS, STATE_DIR, ACTIVITY_LOG, bumpSessionEpoch } = deps;
  return async function handleSessionLifecycle({ req, url }) {
    if (req.method === 'POST' && url.pathname === '/api/session/reset') {
      const body = await readBody();
      const key = String(body.key ?? '');
      if (!key || !state.sessions[key]) { sendJson({ ok: false, error: '会话不存在' }, 404); return true; }
      // owner 私聊是「记忆载体」：一次 reset = 映射被删 = 桥接下次唤醒新建白板会话，
      // 整段记忆中断（2026-10-27 被并行会话/控制台误调用过三次，每次都表现为
      // 「私聊少了昨天的记忆」）。默认拒绝，需要显式 force=true 才执行。
      if (isOwnerPrivateKey(key) && body.force !== true && body.force !== '1' && body.force !== 'true') {
        log(`拒绝清除 owner 私聊上下文 ${key}：该会话是记忆载体，需显式 force=true`);
        sendJson({ ok: false, error: 'owner 私聊受保护：请传 force=true 才允许清除', key }, 403);
        return true;
      }
      if (isOwnerPrivateKey(key)) log(`⚠️ owner 私聊 ${key} 被强制清除上下文（force=true）`);
      bumpSessionEpoch();
      const oldSessionId = state.sessions[key];
      // 和 retireSession 同一口径：被清掉的会话先挂「（旧）」，免得它躺到归档前
      // 和刚建好的新会话同名（老大 02:03 看到「两个梧桐片月」就是这么来的）。
      if (oldSessionId) void markRetiredSessionTitle(oldSessionId, key);
      delete state.sessions[key];
      modelAppliedSessions.delete(oldSessionId);
      // 权限元数据必须与映射一起删除，否则会永久残留在 sessions.json 里。
      delete state.sessionPolicies[key];
      reverse.delete(oldSessionId);
      collectors.delete(oldSessionId);
      sendToolSucceededSessions.delete(oldSessionId);
      pendingSendToolCalls.delete(oldSessionId);
      v2TurnStartAt.delete(oldSessionId);
      turnLeaseNoted.delete(oldSessionId);
      toolCallNames.delete(oldSessionId);
      const pe = pending.get(key);
      if (pe) {
        clearTimeout(pe.timer);
        cancelPendingEntry(pe).catch(() => {});
      }
      pending.delete(key);
      queued.delete(key);
      queuedHintAt.delete(key);
      sessionPromises.delete(key);
      drainPromptQueue(key, '会话已重置');
      social.recentMessages.delete(key);
      messageMediaStore.delete(key);
      social.pendingSummaries.delete(key);
      social.states.delete(key);
      social.silentContext.delete(key);
      social.silentTurns.delete(oldSessionId);
      social.exitingSessions.delete(oldSessionId);
      slangWindows.delete(key);
      slangExtractionCooldowns.delete(key);
      slangSubmitTimes.delete(key);
      cancelSocialTimers(key);
      clearSocialV2Timers(key);
      dropPendingWakeKey(key);
      wakeConfigUpdatedKeys.delete(key);
      markReadCalledKeys.delete(key);
      wakeConfigMissCount.delete(key);
      forgetAgentToken(key);
      socialV2.conversations.delete(key);
      seenForwardIds.delete(key);
      saveSocialV2State();
      saveState();
      // 归档只隐藏会话，不终止 DSH 侧排队的工作；先清队列并取消当前回合。
      try { await withTimeout(api.stopSessionWork(oldSessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
      catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
      // 归档受守卫：私聊只清上下文，不归档（2026-10-27 事故修复）。
      const archivedId = canArchiveSession(key) ? oldSessionId : '';
      if (archivedId) {
        try { await withTimeout(api.workspace.archiveSession({ sessionId: archivedId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
      } else {
        log(`跳过归档 ${key} / ${oldSessionId}：私聊会话不归档（守卫生效）`);
      }
      log(`控制台：已清除会话上下文 ${key}（旧会话 ${oldSessionId} 已停止${archivedId ? '并归档' : '，未归档'}）`);
      sendJson({ ok: true, key, archived: archivedId || '' });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/workspace/reset') {
      bumpSessionEpoch();
      let archivedCount = 0;
      let stoppedCount = 0;
      try {
        // 新版 DSH 不再提供 workspace.list；改为扫描本桥接创建的会话目录并归档。
        // 只处理 cwd 位于 qq-bridge state/ 下的根会话；子代理会话由父会话管理，不能误归档。
        const list = unwrap(await withTimeout(api.sessions.list({}), DSH_CONTROL_TIMEOUT_MS, 'sessions.list'), 'session.list');
        const stateDir = path.resolve(STATE_DIR);
        const statePrefix = path.normalize(stateDir + path.sep);
        const normPath = (p) => path.normalize(String(p ?? '').replace(/\//g, path.sep));
        const isUnderState = (cwd) => process.platform === 'win32'
          ? cwd.toLowerCase().startsWith(statePrefix.toLowerCase())
          : cwd.startsWith(statePrefix);
        // 归档守卫（2026-10-27）：建立 sessionId → key 的反向索引，
        // 只有当前映射里属于 `group:` 的会话才允许归档。私聊（private:）一律保留 ——
        // 工作区清空不等于主人授权销毁自己的历史。
        const ownerKeyOf = new Map();
        for (const [k, sid] of Object.entries(state.sessions || {})) {
          if (sid && !ownerKeyOf.has(sid)) ownerKeyOf.set(sid, k);
        }
        for (const item of list.items ?? []) {
          if (item.origin === 'subagent' || item.parentSessionId) continue;
          const cwd = normPath(item.cwd);
          if (isUnderState(cwd)) {
            const ownerKey = ownerKeyOf.get(item.sessionId) || '';
            const archivable = canArchiveSession(ownerKey);
            // 归档只隐藏会话；必须先把 DSH 侧排队的工作清掉并取消当前回合。
            try { await withTimeout(api.stopSessionWork(item.sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); stoppedCount += 1; }
            catch (error) { log(`⚠️ 停止旧会话失败 ${item.sessionId}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
            if (archivable) {
              try { await withTimeout(api.workspace.archiveSession({ sessionId: item.sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); archivedCount += 1; } catch {}
            } else {
              log(`跳过归档 ${ownerKey || '(未映射)'} / ${item.sessionId}：非群聊会话不归档（守卫生效）`);
            }
          }
        }
      } catch {}
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        cancelPendingEntry(entry).catch(() => {});
      }
      pending.clear();
      queued.clear();
      queuedHintAt.clear();
      sessionPromises.clear();
      drainAllPromptQueues('工作区已清空');
      social.states.clear();
      social.recentMessages.clear();
      messageMediaStore.clear();
      seenForwardIds.clear();
      social.pendingSummaries.clear();
      social.silentContext.clear();
      social.silentTurns.clear();
      social.exitingSessions.clear();
      slangWindows.clear();
      slangExtractionCooldowns.clear();
      slangSubmitTimes.clear();
      cancelAllSocialTimers();
      clearAllSocialV2Timers();
      // 清空工作区 = 所有会话连同 token 一起作废，两张表整体清掉（比逐会话摘除更不容易漏）。
      socialV2.conversations.clear();
      CONVERSATION_TOKENS.clear();
      KNOWN_AGENT_TOKENS.clear();
      saveSocialV2State();
      state.sessions = {};
      state.sessionPolicies = {};
      reverse.clear();
      collectors.clear();
      sendToolSucceededSessions.clear();
      pendingSendToolCalls.clear();
      v2TurnStartAt.clear();
      toolCallNames.clear();
      saveState();
      try { fs.writeFileSync(ACTIVITY_LOG, ''); } catch {}
      log(`控制台：已清空 QQ 聊天工作区（停止 ${stoppedCount} 个、归档 ${archivedCount} 个会话，映射与活动日志已清空）`);
      sendJson({ ok: true, archivedCount, stoppedCount });
      return true;
    }
    return false;
  };
}
