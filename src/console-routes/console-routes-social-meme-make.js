// 造表情（qq_make_meme）+ AI 收藏表情（qq_collect_sticker）：两条「往库里加东西」的写端点。
// （2026-12-14 从 bridge.js 搬出，第三十刀）
//
// 为什么是一族：都改表情库、都走限频/额度，但两者的「什么时候算成功」完全不同，搬出时必须分开保：
//   make-meme：
//     ① currentMode 必须**每次请求现取**，不能按值传——按值传会把模式钉成构造那一刻的快照，
//        模式切换后接口永远 403（v5.57 在限流时间戳上踩过同样的坑）；
//     ② 同一会话已有一张在画 → 返回 reused:true 而不是排队第二张（重复烧额度 + 群里连发两张）；
//     ③ 立刻返回 jobId，不等画图：这一轮还要继续接话；
//     ④ send:true 要先过群发送预算，画好了发不出去等于白画。
//   collect-sticker：
//     ⑤ 先预占收藏次数再调上游，失败回滚——否则并发调用能绕过限频；
//     ⑥ 限频窗口用「最近 1 分钟 / 1 小时」计数，不是滑动平均；
//     ⑦ 任何上游 throw 都 500 但必须把原因写进 log，收藏失败要能查。
import crypto from 'node:crypto';

export function createSocialMemeMakeRoutes(d) {
  const routes = {};

  // ── 自己造表情（qq_make_meme）────────────────────────────────────────
  // 生成 → 按审美加风格 → 存进库 →（可选）直接发出去。
  routes['POST /api/socialV2/make-meme'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (!/^(group|private):\d+$/.test(key)) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('makeMeme')) { d.sendJson({ ok: false, error: '工具未启用：qq_make_meme' }, 403); return; }
    const mode = d.getMode();
    if (mode !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${mode}。若是 DSH 刚重启，等十几秒再试一次即可）` }, 403); return; }
    if (!req.headers['x-agent-token']) { d.sendJson({ ok: false, error: 'reserved2 模式造表情必须携带 agent token' }, 403); return; }
    if (body.send) {
      const budgetDenied = d.groupBudgetSendError(key);
      if (budgetDenied) { d.sendJson({ ok: false, error: budgetDenied }, 403); return; }
    }
    const memePrompt = String(body.prompt ?? '').trim();
    // prompt 是唯一「模型当场就能改」的错，同步校验；限频/单日上限这类跑起来才知道的，
    // 交给后台任务把原因带回回执（异步后不能再靠 400 同步告知）。
    if (!memePrompt) { d.sendJson({ ok: false, error: 'prompt 不能为空：说清你想要什么画面' }, 400); return; }
    // 同一会话已有一张在画：复用，不再排第二张（避免重复烧额度、也在群里连发两张）。
    for (const running of d.memeJobs.values()) {
      if (running.key === key && running.status === 'running') {
        d.sendJson({ ok: true, key, queued: true, reused: true, jobId: running.jobId, message: '上一张还在后台画，等它画完再说；你先正常聊天。' });
        return;
      }
    }
    const memeJob = {
      jobId: 'mg-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
      key,
      prompt: memePrompt,
      status: 'running',
      memeId: null,
      label: '',
      error: null,
      sent: false,
      sendError: null,
      createdAt: Date.now(),
      finishedAt: null,
      noticePending: false,
      noticeShownAt: 0,
      send: body.send === true,
      replyToMessageId: body.replyToMessageId,
      options: {
        prompt: memePrompt,
        caption: body.caption,
        captionPosition: body.captionPosition,
        category: body.category,
        label: body.label,
        note: body.note,
        size: body.size,
        ratio: body.ratio,
        refMemeId: body.refMemeId,
        refMessageId: body.refMessageId,
        animated: body.animated === true
      }
    };
    d.memeJobs.set(memeJob.jobId, memeJob);
    d.pruneMemeJobs();
    d.saveMemeJobs();
    void d.runMemeJobV2(memeJob);
    // 立刻返回，不等画图：造表情期间这一轮还能继续接话（2026-11-15 老大要求）。
    d.sendJson({
      ok: true,
      key,
      queued: true,
      jobId: memeJob.jobId,
      message: `已经在后台开始造这张表情（${memePrompt.slice(0, 20)}）。画好会直接入库${memeJob.send ? '并发出' : ''}，完成我会再叫你一次；这段时间你正常聊天，不用等它、也不要重复调用。`
    });
  };

  routes['POST /api/socialV2/collect-sticker'] = async ({ req }) => {
    if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const messageRef = String(body.messageId ?? body.seq ?? '').trim();
    const remark = String(body.remark ?? '').trim();
    if (!key || !messageRef) { d.sendJson({ ok: false, error: 'key 和 messageId/seq 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('collectSticker')) { d.sendJson({ ok: false, error: '工具未启用：qq_collect_sticker' }, 403); return; }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    const st = d.getSocialV2State(key);
    const cfg = d.getCfg();
    const collectCfg = cfg.socialV2?.sticker?.collect ?? {};
    if (collectCfg.enabled === false) { d.sendJson({ ok: false, error: 'AI 收藏表情功能已关闭' }, 403); return; }
    const now = Date.now();
    const maxPerMinute = Math.max(0, Number(collectCfg.maxPerMinute) || 0);
    const maxPerHour = Math.max(0, Number(collectCfg.maxPerHour) || 0);
    const recentMinute = (st.stickerCollectTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.stickerCollectTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
      d.sendJson({ ok: false, error: '收藏表情太频繁了，请过一会儿再偷图' }, 429);
      return;
    }
    // 先预占收藏次数，避免并发调用绕过限频；失败时回滚。
    st.stickerCollectTimes = st.stickerCollectTimes || [];
    st.stickerCollectTimes.push(now);
    if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
    try {
      const result = await d.collectStickerV2(key, messageRef, remark);
      d.saveSocialV2State();
      d.log(`[sticker] AI 收藏表情 ${key}: ${result.emojiId}${result.remark ? '（备注：' + result.remark + '）' : ''}`);
      d.appendActivity(`${key} [sticker] AI 收藏表情：${result.remark || result.emojiId}`);
      d.sendJson({ ok: true, key, sticker: result.entry, emojiId: result.emojiId, remark: result.remark });
    } catch (error) {
      const idx = st.stickerCollectTimes.indexOf(now);
      if (idx >= 0) st.stickerCollectTimes.splice(idx, 1);
      if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
      d.saveSocialV2State();
      d.log(`[sticker] AI 收藏表情失败 ${key}: ${error?.message ?? error}`);
      d.sendJson({ ok: false, error: `收藏表情失败：${error?.message ?? error}` }, 500);
    }
  };

  return routes;
}