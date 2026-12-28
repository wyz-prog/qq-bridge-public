// 管理员斜杠命令分派器：`/` 开头的消息在桥接内部直接执行，不经过模型。
//
// 2026-12-15 第 69 刀从 handleIncoming 整段搬出（205 行），逻辑零改动。
// 返回 true = 已处理（调用方 return），false = 不归我管（非 / 命令，或 / 但没匹配上，
// 交由下游原样发给 DSH —— DSH 自己的斜杠命令如 /model 要能透过去）。
//
// 命令分派顺序即优先级，不能重排：
//   门禁（非 owner 一律拒） → /help → /reset → /status → /role → /silent → /active
//   → /饭盆 → /投喂 → /待定 → /定
//
// 两条命令为什么必须只有人能发（它们都在门禁之后）：
//   /投喂 是钱的闸门，模型能给自己加预算等于预算形同虚设；
//   /定   是决断执行端，模型自己拍自己的板就没有「人拍板」这回事了。
//
// `/reset` 那段是本文件最危险的地方：它要清空 30 多个 Map / Set，漏一个就是慢性内存泄漏 +
// 旧会话串味。清单一字未改，加新结构时记得同步到这里（与 retireSession 保持一致）。

import fs from 'node:fs';
import path from 'node:path';

export function createOwnerCommands({
  sendToQQ,
  log,
  state,
  modelAppliedSessions,
  reverse,
  collectors,
  sendToolSucceededSessions,
  pendingSendToolCalls,
  v2TurnStartAt,
  turnLeaseNoted,
  toolCallNames,
  social,
  pending,
  cancelPendingEntry,
  queued,
  queuedHintAt,
  sessionPromises,
  drainPromptQueue,
  messageMediaStore,
  slangWindows,
  slangExtractionCooldowns,
  slangSubmitTimes,
  cancelSocialTimers,
  clearSocialV2Timers,
  dropPendingWakeKey,
  wakeConfigUpdatedKeys,
  markReadCalledKeys,
  wakeConfigMissCount,
  forgetAgentToken,
  socialV2,
  seenForwardIds,
  saveSocialV2State,
  saveState,
  withTimeout,
  api,
  DSH_CONTROL_TIMEOUT_MS,
  canArchiveSession,
  allowed,
  readRoleState,
  writeRoleState,
  sanitizeRoleName,
  roleState,
  ROOT,
  groupBudgetOf,
  todayFeed,
  getSocialV2State,
  begCooldownRemainOf,
  countBegsToday,
  FOOD_CFG,
  describeCooldown,
  parseFeedCommand,
  recordFeed,
  ownerTodoView,
  markOwnerTodoDone,
  bumpSessionEpoch
}) {
  return async function handleOwnerCommand({ key, kind, id, plainContent, isOwner, cfg }) {
    if (!plainContent.startsWith('/')) return false;

    if (!isOwner) {
      await sendToQQ(key, '管理命令仅管理员可用。');
      return true;
    }

    // ── /help ──────────────────────────────────────────────────────────
    if (plainContent === '/help' || plainContent === '/帮助') {
      await sendToQQ(key, [
        '【管理命令】（仅管理员可用，桥接直接执行，不经过模型）',
        '/reset 或 /new —— 重置当前会话，下条消息开新上下文',
        '/status —— 查看会话 / 白名单 / 角色 / 模式',
        '/role <名字> —— 切换角色（roles/ 目录下的 .md）；/role off 清除角色',
        '/silent 或 /quiet —— 静默模式：群友消息不再回复',
        '/active 或 /speak —— 退出静默，恢复正常回复',
        '/饭盆 —— 查看今日群聊额度构成、投喂总额、讨饭冷却',
        '/投喂 1.5 备注 —— 给今天的群聊额度加钱（单笔上限 ¥5，每日封顶见配置）',
        '/定 <关键词或序号> <你的决定> —— 对「要你定的事」拍板，例：/定 seedance 选A',
        '/待定 —— 列出还没拍板的高价值决断（带序号，可直接 /定 序号）',
        '/help —— 显示本帮助',
      ].join('\n'));
      return true;
    }

    // ── /reset ─────────────────────────────────────────────────────────
    if (plainContent === '/reset' || plainContent === '/new') {
      const old = state.sessions[key];
      if (old) {
        bumpSessionEpoch();
        delete state.sessions[key];
        modelAppliedSessions.delete(old);
        delete state.sessionPolicies[key];
        reverse.delete(old);
        collectors.delete(old);
        sendToolSucceededSessions.delete(old);
        pendingSendToolCalls.delete(old);
        v2TurnStartAt.delete(old);
        turnLeaseNoted.delete(old);
        toolCallNames.delete(old);
        social.silentTurns.delete(old);
        social.exitingSessions.delete(old);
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
        // 与 retireSession 一致：先终止 DSH 侧排队的工作，再归档（归档只隐藏会话）。
        try { await withTimeout(api.stopSessionWork(old), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
        catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
        // 归档守卫：私聊只重置上下文，不归档（2026-10-27 事故修复）。
        if (canArchiveSession(key)) {
          try { await withTimeout(api.workspace.archiveSession({ sessionId: old }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
        } else {
          log(`跳过归档 ${key} / ${old}：私聊会话不归档（守卫生效）`);
        }
        await sendToQQ(key, '已重置会话，下次消息将开新上下文');
      }
      return true;
    }

    // ── /status ────────────────────────────────────────────────────────
    if (plainContent === '/status') {
      const rs = readRoleState();
      await sendToQQ(key, `会话 ${state.sessions[key] ?? '未创建'}；白名单 ${allowed(kind, id, cfg) ? '通过' : '拦截'}；角色 ${rs.role ?? '无'}；模式 ${rs.mode}`);
      return true;
    }

    // ── /role ──────────────────────────────────────────────────────────
    if (plainContent === '/role' || plainContent.startsWith('/role ')) {
      const name = sanitizeRoleName(plainContent.slice(5).trim());
      if (!name || name === 'off' || name === 'clear') {
        writeRoleState(null, roleState.mode);
        await sendToQQ(key, '已清除角色，恢复正常人格。');
      } else {
        const roleFile = path.join(ROOT, 'roles', name + '.md');
        if (!fs.existsSync(roleFile)) {
          await sendToQQ(key, `角色「${name}」不存在。角色文件放 qq-bridge/roles/ 目录。`);
        } else {
          writeRoleState(name, roleState.mode);
          await sendToQQ(key, `已切换角色：${name}。`);
        }
      }
      return true;
    }

    // ── /silent ────────────────────────────────────────────────────────
    if (plainContent === '/silent' || plainContent === '/quiet') {
      writeRoleState(roleState.role, 'silent');
      await sendToQQ(key, '已进入静默模式：群友消息不再回复，仅管理员可对话。');
      return true;
    }

    // ── /active ────────────────────────────────────────────────────────
    if (plainContent === '/active' || plainContent === '/speak') {
      writeRoleState(roleState.role, 'active');
      await sendToQQ(key, '已退出静默模式，恢复正常回复。');
      return true;
    }

    // ── /饭盆 ──────────────────────────────────────────────────────────
    // 查看今日额度构成 / 讨饭冷却；/投喂 给额度加钱（只给 owner，见上方命令门）。
    // 为什么投喂必须是人手动执行：额度是钱的闸门，模型能给自己加预算 = 预算形同虚设。
    if (plainContent === '/饭盆' || plainContent === '/food') {
      const b = groupBudgetOf(key);
      const fed = todayFeed();
      const fst = getSocialV2State(key);
      const remain = begCooldownRemainOf(fst);
      const begTimes = (Array.isArray(fst.begTimes) ? fst.begTimes : []).map((t) => Number(t)).filter(Boolean);
      const begCount = countBegsToday({ entries: begTimes.map((at) => ({ at, source: 'beg' })), now: Date.now() });
      await sendToQQ(key, [
        b
          ? `今日群聊：已花 ¥${b.spentYuan.toFixed(2)} / ¥${b.dailyYuan.toFixed(2)}（基础 ¥${Number(b.baseDailyYuan ?? 0).toFixed(2)} + 讨饭 ¥${Number(b.fedYuan ?? 0).toFixed(2)}），档位 ${b.tier}`
          : '这里是私聊，不占群聊额度（饭盆只在群聊里生效）',
        `今日投喂：${fed.count} 笔，共 ¥${fed.rawYuan.toFixed(2)}${fed.capped ? `（已封顶 ¥${FOOD_CFG.dailyCapYuan.toFixed(2)}）` : ''}`,
        `讨饭：${begCount} / ${FOOD_CFG.begMaxPerDay} 次，冷却${remain > 0 ? `还需 ${describeCooldown(remain)}` : '已就绪'}`,
        '投喂：/投喂 1.5 加个鸡腿'
      ].join('\n'));
      return true;
    }

    // ── /投喂 ──────────────────────────────────────────────────────────
    if (/^[/／]投喂/.test(plainContent)) {
      const parsed = parseFeedCommand(plainContent);
      if (!parsed || parsed.invalid || parsed.amount == null) {
        await sendToQQ(key, '用法：/投喂 1.5 加个鸡腿 —— 给今天的群聊额度加钱，单笔上限 5 元。');
        return true;
      }
      if (parsed.amount > 5) {
        await sendToQQ(key, `单笔最多投喂 ¥5.00（收到 ¥${parsed.amount.toFixed(2)}）。额度太大就失去"省着花"的意义了。`);
        return true;
      }
      const before = todayFeed();
      recordFeed({ yuan: parsed.amount, by: 'owner', source: 'manual', note: parsed.note });
      const after = todayFeed();
      const addYuan = Math.max(0, after.yuan - before.yuan);
      const b = groupBudgetOf(key);
      await sendToQQ(key, addYuan > 0
        ? `已投喂 ¥${addYuan.toFixed(2)}（今日累计 ¥${after.yuan.toFixed(2)} / 上限 ¥${FOOD_CFG.dailyCapYuan.toFixed(2)}）。${b ? `当前额度 ¥${b.spentYuan.toFixed(2)} / ¥${b.dailyYuan.toFixed(2)}，档位 ${b.tier}。` : ''}`
        : `今日投喂已达上限 ¥${FOOD_CFG.dailyCapYuan.toFixed(2)}，这笔没加上去（明天零点重置）。`);
      return true;
    }

    // ── 决断拍板闭环（2026-12-08）──────────────────────────────────────
    // 主动提醒把决断推到 QQ，老大直接回 /定 就能拍，桥接就地执行（记账本），
    // 不经过模型、不等他开控制台。这是提醒链路的「执行端」，缺了它推送就是空响。
    if (plainContent === '/待定') {
      let main = [];
      try { main = ownerTodoView().main; } catch { /* 读不出来就当空 */ }
      if (!main.length) { await sendToQQ(key, '眼下没有要你定的事，清爽着呢。'); return true; }
      const lines = main.slice(0, 8).map((x, i) =>
        `${i + 1}. ${String(x.title || '').slice(0, 40)}`);
      await sendToQQ(key, '还没拍板的：\n' + lines.join('\n') + '\n回 /定 序号 你的决定，我就照办。');
      return true;
    }

    if (plainContent.startsWith('/定 ')) {
      const rest = plainContent.slice(3).trim();
      // 拆「目标」和「决定」：支持 /定 2 选A、/定 seedance 选A、/定 2（决定留空则记"QQ 拍板"）
      const m = rest.match(/^(\S+)\s+([\s\S]+)$/);
      const target = m ? m[1] : rest;
      const decision = m ? m[2].trim() : 'QQ 拍板（具体决定见后续）';
      if (!target) { await sendToQQ(key, '格式：/定 序号 你的决定（例：/定 2 选A）'); return true; }
      let main = [];
      try { main = ownerTodoView().main; } catch { /* 空 */ }
      let picked = /^\d+$/.test(target) ? main[Number(target) - 1] : null;
      if (!picked) {
        picked = main.find((x) => String(x.title || '').includes(target));
      }
      if (!picked) {
        await sendToQQ(key, `没找到「${target}」这条待定的事。回 /待定 看序号。`);
        return true;
      }
      try {
        const done = markOwnerTodoDone(picked.id, `QQ 拍板：${decision}（${new Date().toLocaleString('zh-CN')}）`);
        log(`[owner-remind] QQ 拍板 → ${String(done.title).slice(0, 40)}：${decision}`);
        // 落「待执行单」：桥只记账，真正写码/改配置的是住在电脑里的 AI 会话，
        // 它每次开工先读这张单接住拍板（事件驱动，不靠定时器）。
        let enqueued = false;
        let creditLine = '';
        try {
          const ex = await import('../scripts/lib-pending-exec.mjs');
          const credit = ex.creditSnapshot();
          ex.enqueueExec({ todoId: picked.id, title: picked.title, decision, source: 'QQ', credit });
          enqueued = true;
          // 没积分也要落单（persistence），但说清楚：执行得等余额回来，不静默卡住。
          if (credit.ok && !credit.hasCredit) {
            creditLine = `\n不过我看了眼余额，眼下没积分了——单子我记着，等积分恢复立刻办。`;
          }
        } catch (e) { log(`[owner-remind] 落待执行单失败：${String(e?.message || e).slice(0, 100)}`); }
        await sendToQQ(key, enqueued
          ? `好，记下了：${String(done.title).slice(0, 40)}——${decision}。已经排上队，我这就去办，办完回你。${creditLine}`
          : `好，记下了：${String(done.title).slice(0, 40)}——${decision}。`);
      } catch (e) {
        await sendToQQ(key, `拍板没记上（${String(e?.message || e).slice(0, 60)}），控制台再点一次也行。`);
      }
      return true;
    }

    // 其余 / 开头内容照常发给 DSH（DSH 的斜杠命令原样执行，如 /model）
    return false;
  };
}