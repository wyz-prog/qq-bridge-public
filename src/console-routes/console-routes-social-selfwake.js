// createSocialSelfwakeRoutes：由 AST 切段器从 bridge.js 搬出的端点族（/api/socialV2/activity / /api/socialV2/activity / /api/socialV2/reset / /api/socialV2/retire / /api/socialV2/wake-self）
// 依赖全部走 d.*（按引用注入）；返回 { 'METHOD /path': handler }，命中即已处理。

export function createSocialSelfwakeRoutes(d) {
  // 2026-12-14 修：同 slang —— 工厂接 deps、handler 包成 ctx 单参，对齐 bridge 挂载侧的
  // `route({ req, url })`。此前双参裸函数在线上 ctx=undefined，五个端点访问即 500。
  return {
    'GET /api/socialV2/activity': (ctx) => H0(d, ctx),
    'POST /api/socialV2/activity': (ctx) => H1(d, ctx),
    'POST /api/socialV2/reset': (ctx) => H2(d, ctx),
    'POST /api/socialV2/retire': (ctx) => H3(d, ctx),
    'POST /api/socialV2/wake-self': (ctx) => H4(d, ctx),
  };
}

const H0 = async (d, ctx) => {
  const { req } = ctx;
  if (req.method !== 'GET') return false;
  d.sendJson({ ok: true, paused: d.socialV2.paused });
  return;
};

const H1 = async (d, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return false;
  const body = await d.readBody();
  const paused = body.paused === true;
  d.socialV2.paused = paused;
  if (paused) {
    d.clearAllSocialV2Timers();
    d.log('控制台：二代 AI 已暂停（唤醒/等待任务已停止）');
  } else {
    d.log('控制台：二代 AI 已恢复');
    for (const key of d.socialV2.conversations.keys()) {
      d.setupSleepTimerV2(key);
      d.scheduleProactiveCheckV2(key);
    }
  }
  d.saveSocialV2State();
  d.sendJson({ ok: true, paused: d.socialV2.paused });
  return;
};

const H2 = async (d, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return false;
  d.sessionEpoch++;
  d.sessionPromises.clear();
  d.clearAllSocialV2Timers();
  d.drainAllPromptQueues('二代状态已重置');
  for (const key of [...d.socialV2.conversations.keys()]) {
    // owner 私聊是记忆载体：整表重置也要放它一马（与 /api/session/reset 同一口径，
    // 否则一次「重置全部」就把老大的私聊记忆连根拔掉，见 2026-10-27 三次事故）。
    if (d.isOwnerPrivateKey(key)) {
      d.log(`跳过重置 owner 私聊 ${key}：该会话是记忆载体，整表重置不删它`);
      continue;
    }
    const sid = d.state.sessions[key];
    if (sid) {
      delete d.state.sessions[key];
      // 与 retireSession / session-reset / workspace-reset 一致：先让 DSH 停下这个会话的活。
      // 少了这一步，DSH 会继续跑完在途/排队的 turn（token 照烧、副作用照做），
      // 而桥接这边已经把所有映射删掉 —— 输出被静默丢弃，agentToken 也已轮换（它的 MCP 发送全部 403）。
      d.stopRetiredSessionWork(sid, key);
      d.sessionModels.delete(sid);
      d.modelAppliedSessions.delete(sid);
      d.reverse.delete(sid);
      d.collectors.delete(sid);
      d.v2TurnStartAt.delete(sid);
      d.turnLeaseNoted.delete(sid);
      d.toolCallNames.delete(sid);
      d.pendingSendToolCalls.delete(sid);
      d.sendToolSucceededSessions.delete(sid);
      // 订阅也要退掉，否则它会在每次重连时被重新 follow 并重发整份快照。
      d.api.events.forget?.(sid);
    }
    delete d.state.sessionPolicies[key];
    d.forgetAgentToken(key);
    d.socialV2.conversations.delete(key);
    d.seenForwardIds.delete(key);
  }
  d.saveState();
  d.pendingWakeKeys.clear();
  d.pendingWakeSince.clear();
  d.clearAllPendingWakeLeases();
  d.wakeConfigUpdatedKeys.clear();
  d.markReadCalledKeys.clear();
  d.wakeConfigMissCount.clear();
  d.socialV2.paused = false;
  try { d.atomicWriteJson(d.SOCIAL_V2_FILE, { conversations: {} }); } catch (error) { d.log('重置二代状态：写空状态文件失败:', error?.message ?? error); }
  d.log('控制台：二代 AI 状态已重置（会话、定时器、唤醒配置已清空，工具日志保留）');
  d.sendJson({ ok: true });
  return;
};

const H3 = async (d, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return false;
  const body = await d.readBody();
  const key = String(body.key ?? '').trim();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !d.modeAllowed(key, kind, id, d.cfg, d.currentMode)) {
    d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return;
  }
  const before = d.state.sessions[key] || null;
  // 忙的时候退役会让在途回合的输出去向不明（token 已轮换、映射已删），先拒掉，
  // 让调用方等回合结束再试 —— 比默默丢一条回复好。
  if (before && d.isConversationBusyV2(key, d.getSocialV2State(key))) {
    d.sendJson({ ok: false, error: '会话正在回合中，等这次回合结束后再重建', busy: true, sessionId: before }, 409);
    return;
  }
  d.retireSession(key);
  d.log(`控制台：强制重建会话 ${key}（原 ${before ?? '无映射'}）`);
  d.sendJson({ ok: true, key, retired: before, next: '下一条消息/下一次唤醒会新建会话（bootstrap 重新引导）' });
  return;
};

const H4 = async (d, ctx) => {
  const { req } = ctx;
  if (req.method !== 'POST') return false;
  const body = await d.readBody();
  const key = String(body.key ?? '').trim();
  const token = String(req.headers['x-agent-token'] ?? body.token ?? '').trim();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (!token || !d.tokenCanReadSession(key, token)) { d.sendJson({ ok: false, error: 'agent token 无效，或目标不在白名单/当前模式允许范围内' }, 403); return; }
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !d.modeAllowed(key, kind, id, d.cfg, d.currentMode)) {
    d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return;
  }
  const st = d.getSocialV2State(key);
  if (st.pendingWakeTimer) {
    clearTimeout(st.pendingWakeTimer);
    st.pendingWakeTimer = null;
  }
  const firstWake = !st.bootstrapSent;
  if (firstWake) st.bootstrapSent = true;
  const effectiveReason = firstWake ? 'bootstrap' : 'selfWake';
  d.saveSocialV2State();
  void d.sendWakePromptV2(key, effectiveReason).catch((error) => d.log(`[reserved2] 主动唤醒异常 ${key}:`, error?.message ?? error));
  d.log(`[reserved2] 主动唤醒 ${key}（selfWake${firstWake ? '，首次升级为 bootstrap' : ''}）`);
  d.sendJson({ ok: true, key, reason: effectiveReason, self: true, firstWake });
  return;
};

export const __deps = ["SOCIAL_V2_FILE","api","atomicWriteJson","cfg","clearAllPendingWakeLeases","clearAllSocialV2Timers","collectors","currentMode","drainAllPromptQueues","forgetAgentToken","getSocialV2State","isConversationBusyV2","isOwnerPrivateKey","log","markReadCalledKeys","modeAllowed","modelAppliedSessions","pendingSendToolCalls","pendingWakeKeys","pendingWakeSince","readBody","retireSession","reverse","saveSocialV2State","saveState","scheduleProactiveCheckV2","seenForwardIds","sendJson","sendToolSucceededSessions","sendWakePromptV2","sessionEpoch","sessionModels","sessionPromises","setupSleepTimerV2","socialV2","state","stopRetiredSessionWork","tokenCanReadSession","toolCallNames","turnLeaseNoted","v2TurnStartAt","wakeConfigMissCount","wakeConfigUpdatedKeys"];
