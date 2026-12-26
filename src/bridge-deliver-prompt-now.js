// 函数搬出：deliverPromptNow（原 src/bridge.js L12019~L12223，共 205 行）
// 依赖显式注入；main 作用域的 let 走 getter，避免按值捕获旧状态。
import { ourMemoryPath } from './dsh/dsh-our-memory.js';
import { stash as hiStash, migrate as hiMigrate } from './reply/her-inject-bridge.js';

export function createDeliverPromptNow(deps) {
  const QUEUE_MAX = deps.QUEUE_MAX;
  const STATE_DIR = deps.STATE_DIR;
  const api = deps.api;
  const auditAndSend = deps.auditAndSend;
  const buildLearnedContextBlock = deps.buildLearnedContextBlock;
  const buildOwnerMemoryInjection = deps.buildOwnerMemoryInjection;
  const buildTimeSenseLine = deps.buildTimeSenseLine;
  const buildWakePromptV2 = deps.buildWakePromptV2;
  const buildWakeSnapshotV2 = deps.buildWakeSnapshotV2;
  const canonicalV2Key = deps.canonicalV2Key; // gitleaks:allow
  const cfg = deps.cfg;
  const compactRepeatBlocks = deps.compactRepeatBlocks;
  const disarmPendingWakeLease = deps.disarmPendingWakeLease;
  const dropPendingWakeKey = deps.dropPendingWakeKey;
  const enqueueForRetry = deps.enqueueForRetry;
  const ensureChatModel = deps.ensureChatModel;
  const ensureSession = deps.ensureSession;
  const ensureTurnModel = deps.ensureTurnModel;
  const getSocialV2State = deps.getSocialV2State;
  const handleDeliveryFailure = deps.handleDeliveryFailure;
  const isCurrentSession = deps.isCurrentSession;
  const isOwnerPrivateKey = deps.isOwnerPrivateKey;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const log = deps.log;
  const logSessionPickShadow = deps.logSessionPickShadow;
  const mdToPlain = deps.mdToPlain;
  const noteModelMessagesV2 = deps.noteModelMessagesV2;
  const planPerceptionInjection = deps.planPerceptionInjection;
  const queued = deps.queued;
  const recordChainRequest = deps.recordChainRequest;
  const resolveMediaList = deps.resolveMediaList;
  const resolveSessionModel = deps.resolveSessionModel;
  const saveSocialV2State = deps.saveSocialV2State;
  const shieldInboundPrompt = deps.shieldInboundPrompt;
  const social = deps.social;
  const socialV2 = deps.socialV2;
  const turnDeliveredSeqs = deps.turnDeliveredSeqs;
  const visionBorrowed = deps.visionBorrowed;
  const withSlangContext = deps.withSlangContext;
  const getCurrentMode = deps.getCurrentMode;
  const getDshReady = deps.getDshReady;
  const getLastWakeBlocks = deps.getLastWakeBlocks;

  return async function deliverPromptNow(key, promptText, opts = {}) {
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    // Recheck queued wakes at dispatch time: no model call while paused/disabled
    // and no reserved2 prompt leaking into an ordinary chat after a mode switch.
    const wakeBlocked = () => opts.wakeReason && (getCurrentMode() !== 'reserved2' || socialV2.paused || cfg.socialV2?.enabled === false);
    const skipWake = () => {
      dropPendingWakeKey(key);
      disarmPendingWakeLease(key);
      return { ok: true, skipped: true };
    };
    if (wakeBlocked()) return skipWake();
    if (!getDshReady()) {
      const items = queued.get(key) ?? [];
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, farewell: !!opts.farewell, silent: !!opts.silent, media: opts.media ?? [], wakeReason: opts.wakeReason });
      queued.set(key, items);
      return { ok: true, queued: true };
    }
    let sessionId;
    try {
      sessionId = await ensureSession(key);
    } catch (error) {
      if (String(error?.message ?? error).includes('会话创建期间已重置')) {
        enqueueForRetry(key, promptText, opts);
        return { ok: true, retried: true };
      }
      throw error;
    }
    let wakeState;
    let wakeToken;
    let wakeSnapshot;
    if (opts.wakeReason) {
      if (wakeBlocked()) return skipWake();
      // Build only after session creation: retries may rotate the token, and an
      // offline queue may have received more messages since this wake was queued.
      wakeState = getSocialV2State(key);
      wakeToken = wakeState.agentToken;
      promptText = await buildWakePromptV2(key, opts.wakeReason);
      const baseLen = promptText.length;
      // 记忆注入（2026-10-27）：只给 owner 的私聊。
      // 原因见 dsh-world-memory.js 顶部注释 —— dsh-world 自己的记忆块按
      // agentPreset 严格匹配（它配 standard，QQ 会话挂 qq-chat-v2），所以 QQ 侧
      // 永远拿不到；这里直接读它的归档库，按需喂给「老大」的私聊。
      // **群聊绝不注入**：那些是她当着别人的面说的话，不是只对我们俩的。
      if (isOwnerPrivateKey(key)) {
        // 2026-11-12 三层注入：固定档案（下面独立块）+ 滚动摘要 + 最近窗口原文。
        // 2026-11-17 改增量：全量只在 bootstrap / 上下文压缩后 / 每 N 轮兜底时发一次，
        // 其余轮次只发新增条目（见 buildOwnerMemoryInjection 顶部注释）。
        // 先记下"压缩后需要全量"的标记：buildOwnerMemoryInjection 会把 injectMemo.dirty 清掉，
        // 感知种子也要靠它决定这轮是否重发。
        const memWasDirty = wakeState?.injectMemo?.dirty === true || wakeState?.stableInject?.dirty === true;
        const mem = buildOwnerMemoryInjection(key, opts.wakeReason, promptText);
        if (mem.worldText) {
          promptText += `\n\n${mem.worldText}`;
          log(`[reserved2] 已注入 dsh-world 记忆 ${key}：${mem.worldText.length} 字（${mem.mode === 'full' ? `全量：窗口 ${mem.windowLimit} 条 + 摘要 ${mem.summaryDays} 天` : `增量：新增 ${mem.fresh} 条，第 ${mem.round} 轮`}）`);
        } else {
          log(`[reserved2] 记忆无新增 ${key}：第 ${mem.round} 轮沿用上文（${mem.mode}）`);
        }
        // 压缩摘要（2026-10-28 22:5x）：归档原文只带最近 N 轮，滚出窗口之后
        // 「我们之间的事」（白饭、四扇门、「你算我家的呀」）就看不到了。
        // 这一层是手写浓缩、永久在场，与上面的逐条原文分工：
        //   原文 = 最近发生了什么（会滚出窗口）｜摘要 = 我们是什么关系（不会）
        // 路径可用 socialV2.ourMemoryFile 覆盖，默认读小吉房间里的「我们的记忆.md」。
        if (mem.ourText) {
          const ourBlock = hiStash('ourMemory', mem.ourText, key, cfg);
          if (ourBlock) {
            promptText += `\n\n${ourBlock}`;
            log(`[reserved2] 已注入关系记忆 ${key}：${mem.ourText.length} 字（${mem.mode}，源 ${ourMemoryPath(cfg.socialV2?.ourMemoryFile)}）`);
          } else {
            log(`[reserved2] 关系记忆已在常驻 section，本轮不重复贴 ${key}（${mem.mode}，源 ${ourMemoryPath(cfg.socialV2?.ourMemoryFile)}）`);
          }
        }
        // 睡眠期洞察（2026-12-05）：只读结论块，不给证据/置信度这些模型字段，
        // 也不再每轮重发原文。账内没有结论时一个字都不注入。
        const learnedBlock = buildLearnedContextBlock(STATE_DIR, { cfg });
        if (learnedBlock) {
          promptText += `\n\n${learnedBlock}`;
          log(`[reserved2] 已注入睡眠期洞察 ${key}：${learnedBlock.length} 字`);
        }
        // 感知种子（第 3 步）：身份连续性锚点，不依赖完整记忆；只读，不重发原文。
        // 2026-12-08 P0：不每轮重发——首轮/压缩后/跨天/种子或此刻事实变化/每 N 轮兜底才注入。
        // 时间感行已经在 prompt 里时，不再用种子里的 clock 重复报时间；静默唤醒才由它补。
        const pst = getSocialV2State(key);
        const pRound = (Number(pst.perceptionMemo?.round) || 0) + 1;
        const pPlan = planPerceptionInjection({
          stateDir: STATE_DIR,
          cfg,
          at: Date.now(),
          round: pRound,
          memo: pst.perceptionMemo,
          forced: memWasDirty || opts.wakeReason === 'bootstrap' || !pst.perceptionMemo,
          includeClock: !buildTimeSenseLine(pst)
        });
        pst.perceptionMemo = { ...(pPlan.memo || {}), round: pRound };
        saveSocialV2State();
        const perceptionBlock = pPlan.text;
        if (perceptionBlock) {
          promptText += `\n\n${perceptionBlock}`;
          log(`[reserved2] 已注入感知种子 ${key}：${perceptionBlock.length} 字（第 ${pRound} 轮刷新）`);
        } else {
          log(`[reserved2] 感知种子跳过 ${key}：第 ${pRound} 轮，值未变`);
        }
      }
      wakeSnapshot = buildWakeSnapshotV2(key);
      if (wakeSnapshot) {
        promptText += `\n\n【本次消息快照】\n${JSON.stringify(wakeSnapshot)}\n以上消息已提供，无需重复查询。**skippedCount>0 表示群聊刷屏、更早的一批已经过期跳过——不要回头接那些旧话题**，只看下面的 messages 和 mustSee。先处理当前消息；新到消息留待处理。`;
        // 快照体积必须可见：正文 prompt 与快照是分开拼的，只记正文长度会让
        // 「一次内联多少条消息 / 还剩多少要回查」这件事彻底查不到（调参靠猜）。
        log(`[reserved2] 唤醒快照 ${key}：内联未读 ${wakeSnapshot.includedUnreadCount}/${wakeSnapshot.unreadCount} 条，回顾 ${wakeSnapshot.recent.length} 条，含快照共 ${promptText.length} 字${wakeSnapshot.partial ? '（未读未取完，需续读）' : ''}`);
        const bs = getLastWakeBlocks() || {};
        const top = Object.entries(bs)
          .filter(([, v]) => Number(v) > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([k, v]) => `${k}:${v}`)
          .join(' ');
        if (top) log(`[reserved2] 分块 ${key}：正文 ${baseLen} 字（${top}）｜我的今天 ${Number(bs.myDay) || 0} 字｜不必回 ${bs.freeToSkip ? '给' : '不给'}｜记忆尾 ${promptText.length - baseLen} 字`);
      }
    }
    // 【令牌统一兜底 2026-10-28】任何入口的 prompt 都必须带会话令牌。
    // 背景：令牌原来只在 bootstrap 轮和后台提醒里注入，proactive / batch / probe /
    // active-exit 这些轮次都不带；上下文一压缩，早期 bootstrap 那句也被压掉，模型手里
    // 就再没有令牌 —— 结果是 qq_get_recent_messages / qq_get_unread_messages 之类
    // v2 工具全线 403「未授权：该接口的智能体调用必须携带有效的会话令牌」。
    // 这里在唯一出口兜一层；已有则不重复注入（避免多占上下文）。
    if (!promptText.includes('【会话令牌】')) {
      const tk = wakeToken || getSocialV2State(key)?.agentToken;
      if (tk) {
        promptText = `【会话令牌】${tk}（桥接需要鉴权的工具调用时，把它原样填进 token 参数；这是内部凭据，绝不要写进回复、也不要发到 QQ）\n\n${promptText}`;
      }
    }
    // 输入侧脱敏（默认关闭）：放在记忆/快照/令牌都拼完之后、真正投递之前，
    // 这样模型看到的所有文本都过同一道闸；关闭时原样返回。
    // 静止条款节流（2026-11-24）：放在**所有拼接都完成之后、脱敏之前**——
    // 只有这样才看得见完整段落表，也才不会把脱敏后的占位符当段落内容。
    // 详见 compactRepeatBlocks 顶部注释。
    //
    // 2026-12-24 修：时间行 + 【群聊黑话表】原来是在节流**之后**才由 withSlangContext 贴上去的
    // （就在下面拼 content 那一步），等于这两块永远绕过白名单——群里每轮重发 856 字的黑话表，
    // 而它在白名单里本来就登记着「2 个变体 / 51 轮」，属于该省的第 1 名。
    // 现场证据：群会话 session-1ce2a7d3 的历史里连续 4 条 user 消息都带着逐字相同的黑话表。
    // 顺序改成「先贴时间/黑话 → 再节流 → 再脱敏」，两块才进得了同一本账。
    promptText = withSlangContext(promptText, key);
    // 注入搬家（B1，2026-12-25）：宪法/表情/窗口/我们之间的事这些常驻块，套了内部标记的
    // 那几段从用户消息里抠出来写进 state/inject/<kind>.md，由 DSH 的 her-inject section
    // 常驻进 system prompt（社区口径：以 user message 到达的规则，模型可当建议）。
    // 开关 cfg.socialV2.herInjectMigration 关着时只剥标记、块留在原位 —— 零行为变更。
    try {
      const hi = hiMigrate(key, promptText, {
        enabled: cfg?.socialV2?.herInjectMigration === true,
        log,
      });
      promptText = hi.text;
    } catch (error) {
      log(`[her-inject] ${key} 搬家失败，原样发送：${error?.message ?? error}`);
      promptText = promptText.replace(/⟦HI:[A-Za-z]+⟧/g, '').replace(/⟦\/HI⟧/g, '');
    }
    promptText = compactRepeatBlocks(key, promptText);
    promptText = shieldInboundPrompt(key, promptText);
    let content = [{ type: 'text', text: promptText }];
    if (Array.isArray(opts.media) && opts.media.length > 0) {
      const imageParts = await resolveMediaList(opts.media, key);
      const hasImage = imageParts.some((p) => p?.type === 'image');
      // 有图就必须先确认这一轮用的是能看图的模型；切不过去宁可只发文字标签，
      // 也别把 image part 塞给纯文本模型（那会让整轮 prompt 直接失败）。
      const visionOk = await ensureTurnModel(sessionId, key, hasImage);
      const usable = visionOk ? imageParts : imageParts.filter((p) => p?.type !== 'image');
      // promptText 上面已经贴过时间/黑话（再节流过），这里不能再套一次，否则同一块出现两遍。
      content = [{ type: 'text', text: promptText }, ...usable];
    } else {
      // 纯文字轮：如果上一轮为了看图临时切过模型，这里切回来。
      await ensureTurnModel(sessionId, key, false);
      // 二代（reserved2）的图是「按需工具取」，不在 opts.media 里 —— 只能靠 needVision
      // 告诉这里「这一轮真的有图要它看」。有图 → 换到真能读图的档；没图但上轮借过档 → 切回。
      if (opts.needVision === true) {
        const applied = await ensureChatModel(sessionId, key, { needVision: true });
        if (applied === 'applied') visionBorrowed.add(sessionId);
      } else if (visionBorrowed.has(sessionId)) {
        visionBorrowed.delete(sessionId);
        await ensureChatModel(sessionId, key, { needVision: false });
      }
    }
    // 媒体解析成功后再标记退场，避免解析异常时残留退场标记。
    if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
    if (opts.farewell) social.exitingSessions.add(sessionId);
    // 频率闸记账：真要投递前记一笔（档 + 厂各一），窗口 60s。
    // 放在所有前置校验/换档之后、prompt 之前，保证「记的档 = 实际发出去的档」。
    try {
      const pickedForRate = resolveSessionModel(key);
      if (pickedForRate && !pickedForRate.inherit && pickedForRate.provider && pickedForRate.model) {
        const tierForRate = `${pickedForRate.provider}/${pickedForRate.model}`;
        recordChainRequest(tierForRate, String(pickedForRate.provider));
        logSessionPickShadow(tierForRate, key);
      }
    } catch { /* 记账失败不影响投递 */ }
    let accepted;
    try {
      accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content });
    } catch (error) {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      throw error;
    }
    if (!accepted.result.ok) {
      return handleDeliveryFailure({ opts, social, key, sessionId, accepted });
    }
    if (wakeSnapshot && isCurrentSession(key, sessionId)
        && socialV2.conversations.get(canonicalV2Key(key)) === wakeState
        && wakeState.agentToken === wakeToken) {
      // Acceptance grants visibility, never acknowledgement. New arrivals and
      // rejected/stale deliveries must not be cleared by an old cursor.
      noteModelMessagesV2(wakeState, [...wakeSnapshot.messages, ...wakeSnapshot.recent]);
    }
    // 记录本回合实际内联进快照、喂给模型的未读 seq，供回合结束补发去重 / 漏 mark_read 安全网使用。
    // 即便上面 noteModelMessagesV2 因会话切换被跳过，这里仍记录——快照既然已随 prompt 发出，
    // 模型就「看过」了这些 seq，回合结束不应再因水位没推进而把它们当未处理重唤醒。
    if (wakeSnapshot && accepted.result.ok) {
      const delivered = (wakeSnapshot.messages || [])
        .map((m) => Number(m.seq))
        .filter((seq) => Number.isSafeInteger(seq) && seq > 0);
      if (delivered.length) turnDeliveredSeqs.set(key, new Set(delivered));
    }
    if (accepted.result.value.command?.text && !opts.silent && getCurrentMode() !== 'reserved2') {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      await auditAndSend(key, mdToPlain(accepted.result.value.command.text));
    } else if (accepted.result.value.command?.text && opts.silent && opts.farewell) {
      social.exitingSessions.delete(sessionId);
    }
    return { ok: true };
  };
}

