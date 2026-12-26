// 段落再搬出：createMuxTurnEndCompleted（原 src/mux-handle-turn-end.js L661~L965，共 305 行）
// 行为不变：deps 只放工厂期常量/依赖，运行期局部变量一律走每次调用传参。
import { readThroughSeqV2 } from '../bridge-pure-utils.js';
export function createMuxTurnEndCompleted(deps) {
  const SILENT_MARKER = deps.SILENT_MARKER;
  const describeHits = deps.describeHits;
  const SENSITIVE_RE = deps.SENSITIVE_RE;
  const acknowledgeMessagesV2 = deps.acknowledgeMessagesV2;
  const allFailStreak = deps.allFailStreak;
  const appendActivity = deps.appendActivity;
  const cfg = deps.cfg;
  const clampKindCeiling = deps.clampKindCeiling;
  const clearThrottleStreak = deps.clearThrottleStreak;
  const currentContextTokens = deps.currentContextTokens;
  const currentMode = deps.currentMode;
  const emptyTurnStreak = deps.emptyTurnStreak;
  const ensureChatModel = deps.ensureChatModel;
  const getModelSelectionEpoch = deps.getModelSelectionEpoch;
  const getSocialV2State = deps.getSocialV2State;
  const handleModelFailure = deps.handleModelFailure;
  const intelligentIntegration = deps.intelligentIntegration;
  const isAccountGatedTier = deps.isAccountGatedTier;
  const isCapacityErrorMsg = deps.isCapacityErrorMsg;
  const isModelRouteErrorMsg = deps.isModelRouteErrorMsg;
  const isNetworkErrorMsg = deps.isNetworkErrorMsg;
  const isPromptOverflowError = deps.isPromptOverflowError;
  const isSilentMarker = deps.isSilentMarker;
  const isSocialEnabled = deps.isSocialEnabled;
  const isUpstreamConnFailure = deps.isUpstreamConnFailure;
  const isUpstreamSoftFailMsg = deps.isUpstreamSoftFailMsg;
  const lastSendSucceeded = deps.lastSendSucceeded;
  const log = deps.log;
  const logThrottled = deps.logThrottled;
  const maybeRestoreModelChain = deps.maybeRestoreModelChain;
  const mdToPlain = deps.mdToPlain;
  const modelChainCapFails = deps.modelChainCapFails;
  const modelChainCursor = deps.modelChainCursor;
  const modelChainDemotedAt = deps.modelChainDemotedAt;
  const notifyOwnerOutboundBlocked = deps.notifyOwnerOutboundBlocked;
  const outboundOptions = deps.outboundOptions;
  const overflowAftershock = deps.overflowAftershock;
  const pickBiggerWindowTier = deps.pickBiggerWindowTier;
  const planSocialTimeline = deps.planSocialTimeline;
  const preprocessPaths = deps.preprocessPaths;
  const promptOverflowAscendAt = deps.promptOverflowAscendAt;
  const promptOverflowStreak = deps.promptOverflowStreak;
  const recoverPromptOverflow = deps.recoverPromptOverflow;
  const recoverSwitchCompactionFailure = deps.recoverSwitchCompactionFailure;
  const resolveSessionModel = deps.resolveSessionModel;
  const rollbackReadStateIfNoReplyV2 = deps.rollbackReadStateIfNoReplyV2;
  const sanitizeOutbound = deps.sanitizeOutbound;
  const saveModelChainState = deps.saveModelChainState;
  const saveSocialV2State = deps.saveSocialV2State;
  const scheduleCapacityRetry = deps.scheduleCapacityRetry;
  const sendBurstToQQ = deps.sendBurstToQQ;
  const sendToQQ = deps.sendToQQ;
  const setModelSelectionEpoch = deps.setModelSelectionEpoch;
  const shouldAuditKey = deps.shouldAuditKey;
  const shouldBlockSilentReply = deps.shouldBlockSilentReply;
  const socialState = deps.socialState;
  const tierQuotaStrikes = deps.tierQuotaStrikes;
  const turnDeliveredSeqs = deps.turnDeliveredSeqs;

  return async function muxTurnEndCompleted({ MODEL_SWITCH_COMPACTION_FAILED, compaction, content, ended, frame, i, is, isFarewell, key, no, not, range, rescuedSend, safe, sendToolSucceeded, shadowed, smaller, summary, than, the, turnVoided }) {
    if (ended.reason.kind === 'completed' && ended.text.trim()) {
      // 路径预处理：在Markdown转换前处理路径，避免路径逃脱检测
      const preprocessed = preprocessPaths(ended.text);
      const plain = mdToPlain(preprocessed);
      // 纯 Markdown/空白输出按“无文本”处理，避免后续 planSocialTimeline 拿空串崩溃。
      if (!plain.trim()) {
        log(`agent 回复为空（仅格式/空白）(${key})`);
        if (isFarewell) {
          const st = socialState(key);
          if (st.phase === 'exiting') {
            st.phase = 'idle';
            st.activeDeadlineAt = 0;
            st.activeExitAt = 0;
            log(`社交模式：${key} 空退场回合，回到观望`);
          }
        }
        return;
      }
      // 社交模式静默标记：AI 主动选择“潜水/不接话”，不发送到 QQ
      if (isSilentMarker(plain)) {
        log(`社交模式：AI 选择静默（${SILENT_MARKER}）(${key})`);
        if (isFarewell) {
          const st = socialState(key);
          if (st.phase === 'exiting') {
            st.phase = 'idle';
            st.activeDeadlineAt = 0;
            st.activeExitAt = 0;
            log(`社交模式：${key} 退场选择静默，回到观望`);
          }
        }
        return;
      }
      // 本回合已经通过 MCP 发送工具成功发出消息：跳过自动转发，避免重复发送。
      // （rescuedSend = 上面「正文兜底转发」已经把这句发出去了，同样不能再发一遍）
      if (sendToolSucceeded || rescuedSend) {
        log(`${rescuedSend ? '正文已兜底转发' : '工具已发送消息'}，跳过自动转发 (${key})`);
        // 2026-12-21 修（现场：私聊连续被判「没回」→ 反复补唤醒 → 观感像连续判旧）：
        // 原来这里直接 return，桥自己不记账 —— lastAiReplyAt 不推进、本轮投递的 seq 不确认已读。
        // 后果链：看门狗 newstCurrent > lastReply 且忙标记僵尸 → 判定"本轮零发送"反复重投；
        // staleUnread 巡检看到静置 5 分钟 → 补一次 staleUnread 唤醒；醒来又拿到同一批未读，
        // 加上「旧事素材」注入（日志里的"复读风险已触发"），她就会一遍遍重提旧事。
        // 工具确实发出去了，这里按自动转发路径同样的口径补账（幂等：只是推进水位和时间戳）。
        try {
          const stTool = getSocialV2State(key);
          const dset = turnDeliveredSeqs.get(key);
          let maxSeq = dset && dset.size ? Math.max(...dset) : 0;
          // 2026-12-21 修（审查器指出）：原来没有 turnDeliveredSeqs 时，用"当前未读里最大的 seq"确认已读。
          // 但 unread 里可能混着快照生成之后才到达、模型从未看过的消息 —— 会被一起标已读清掉，静默吞消息。
          // 2026-12-22 复发兜底：qq_say 等工具直发（插件直打 OneBot）回合不写投递账本，dset 为空；
          // 若一直不确认已读，陈旧未读残留 → 看门狗反复 staleUnread 补唤醒 → 换本子注入旧事（观感=判旧）。
          // dset 缺失时改取 readThroughSeqV2 连续已展示水位：只认模型已展示（modelSeenSeqs）或已被
          // 缓冲淘汰的 seq，不会把快照后才到达、模型没看过的新消息一起清掉。
          if (!maxSeq && stTool) maxSeq = readThroughSeqV2(stTool);
          if (!maxSeq) {
            log(`[工具回执] ${key} 没有本轮投递记录且已展示水位为 0 → 只推进 lastAiReplyAt，不确认已读（避免吞掉快照后到达的消息）`);
          }
          if (stTool) {
            stTool.lastAiReplyAt = Date.now();
            // 2026-12-22 根修（现场 17:29:04-05，私聊「回了又像没回」）：
            // wakeTurn.sent 以前只有「发图/发表情」两处 +1（console-routes-media-send.js:741、
            // bridge-deliver-generated-image-v2.js:73），纯文字回复从不 +1——qq_say 是插件直打 OneBot，
            // 桥的发送路由根本没参与，所以 turnDeliveredSeqs 也常是空的。而
            // bridge-rollback-read-state-if-no-reply-v2.js:19 与 bridge-private-turn-watchdog-tick.js:40
            // 都只认这个字段：文字回合必然被判「零发送」→ 把刚确认的已读回滚、退回未读并重投，
            // 人端看到的就是「她回了，但我这边像没回」。工具真发成功，就在这里把「本轮说过话」记上。
            if (stTool.wakeTurn && typeof stTool.wakeTurn === 'object') {
              stTool.wakeTurn.sent = (Number(stTool.wakeTurn.sent) || 0) + 1;
            }
            const cleared = maxSeq > 0 ? acknowledgeMessagesV2(stTool, maxSeq) : 0;
            saveSocialV2State();
            log(`[工具回执] ${key} 工具发送后补记账：已确认已读至 seq${maxSeq || '-'}（清 ${cleared} 条），lastAiReplyAt 已推进`);
          }
          if (dset) turnDeliveredSeqs.delete(key);
        } catch (e) {
          // 记账失败不能影响"已经发出去"这个事实，留痕即可
          log(`[工具回执] ${key} 补记账失败：${e?.message ?? e}`);
        }
        if (isFarewell) {
          const st = socialState(key);
          if (st.phase === 'exiting') {
            st.phase = 'idle';
            st.activeDeadlineAt = 0;
            st.activeExitAt = 0;
            log(`社交模式：${key} 工具发送后退场完成，回到观望`);
          }
        }
        return;
      }
      // 审计（对完整文本执行，避免截断漏判）：现在只判「净化后仍疑似敏感」这一档，
      // 路径改写与凭据/老大信息打码都在 sendToQQ 里统一做，不再把整段话吞掉。
      if (shouldAuditKey(key)) {
        const guard = outboundOptions();
        const cleaned = guard.enabled
          ? sanitizeOutbound(plain, guard)
          : { changed: false, blocked: false, hits: [] };
        if (cleaned.changed) log(`[出站净化] ${key} 去掉了 ${describeHits(cleaned.hits)}（分段发送前已打码）`);
        if (cleaned.blocked) {
          log(`⚠️ 回复被拦下（净化后仍疑似敏感）(${key})：${describeHits(cleaned.hits) || '未识别'}`);
          appendActivity(`${key} agent 回复净化后仍疑似敏感，未发送`);
          await notifyOwnerOutboundBlocked(key, cleaned.hits);
          if (isFarewell) {
            const st = socialState(key);
            if (st.phase === 'exiting') {
              st.phase = 'idle';
              st.activeDeadlineAt = 0;
              st.activeExitAt = 0;
              log(`社交模式：${key} 退场发言被拦下，回到观望`);
            }
          }
          return;
        }
      }
      // 仿真群友模式：时间线多段发送（主回复 + 可选二次补刀）
      if (isSocialEnabled()) {
        if (shouldBlockSilentReply(key)) {
          log(`静默模式，拦截在途回复 (${key})`);
          appendActivity(`${key} 静默模式，拦截在途回复`);
          if (isFarewell) {
            const st = socialState(key);
            if (st.phase === 'exiting') {
              st.phase = 'idle';
              st.activeDeadlineAt = 0;
              st.activeExitAt = 0;
              log(`社交模式：${key} 静默模式下退场回合被拦截，回到观望`);
            }
          }
          return;
        }
        const timeline = planSocialTimeline(plain, cfg.social);
        const messages = timeline.main;
        maybeRestoreModelChain(key); // 降级满 30 分钟且这次成功 → 试着回链头（hfapi）
        log(`agent 回复 (${key}) ${plain.length} 字 → ${messages.length} 条`);
        appendActivity(`${key} agent 回复：${messages[0].slice(0, 80)}${messages.length > 1 ? '（分' + messages.length + '条）' : ''}${messages[0].length > 80 ? '…' : ''}`);
        if (messages.length > 1) {
          await sendBurstToQQ(key, messages, cfg.social);
        } else {
          await sendToQQ(key, messages[0]);
        }
        // 发言后刷新活跃时间，并调度可能的二次补刀
        const st = socialState(key);
        if (isFarewell) {
          // 确认为退场发言：不再刷新活跃时间、不调度补刀，直接进入观望
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          log(`社交模式：${key} 退场发言完成，进入观望`);
        } else if (st.phase === 'exiting') {
          // 退场期间有旧回复恰好完成：照常发出，但不把它当作退场，也不调度补刀
          log(`社交模式：${key} 退场期间旧回复完成，保持退场状态`);
        } else {
          if (lastSendSucceeded(key)) {
            st.lastActiveMessageAt = Date.now();
            st.lastAiReplyAt = Date.now();
            log(`社交模式：发言完成，刷新活跃时间 (${key})`);
          } else {
            // 发送其实失败了（网关报错/超时/被限流）。旧代码照样刷新时间戳，
            // 于是「我说过话了」这个判断被写进状态：主动发言概率被压低、
            // 活跃调度往前走，而群里根本没收到消息。这里不刷新，让下一轮照常补上。
            log(`社交模式：${key} 本轮发言未送达（QQ 发送失败），不刷新活跃时间`);
          }
        }
      } else if (currentMode === 'reserved2') {
      } else {
        if (shouldBlockSilentReply(key)) {
          log(`静默模式，拦截在途回复 (${key})`);
          appendActivity(`${key} 静默模式，拦截在途回复`);
          return;
        }
        maybeRestoreModelChain(key); // 降级满 30 分钟且这次成功 → 试着回链头（hfapi）
        modelChainCapFails.delete(key); // 本轮成功 = 当前模型健康，清零容量失败计数
        emptyTurnStreak.delete(key); // 有输出了 = 不是空回合困境
        // 2026-11-04：成功即把「整条链连续失败」与当前档的限流计数一起清零，
        // 这样 parkOnAllFailed 的指数退避不会因为白天的偶发故障把晚上的间隔拉到 30 分钟。
        allFailStreak.delete(key);
        try {
          const okModel = resolveSessionModel(key);
          if (okModel) {
            const okName = `${okModel.provider}/${okModel.model}`;
            clearThrottleStreak(okName);
            // 这一档真的用上了 = 额度已恢复，把「连续耗尽」计数清零，
            // 下次万一再耗尽仍按 1 天起算，不会因为历史次数被关一周。
            if (tierQuotaStrikes.delete(okName)) {
              saveModelChainState();
              log(`[modelChain] 档位 ${okName} 已恢复可用，额度耗尽计数清零`);
            }
          }
        } catch {}
        promptOverflowStreak.delete(key); // 本轮成功 = 上下文恢复正常，清零 1261 连续计数
        promptOverflowAscendAt.delete(key); // 升档已被证明有效（新模型装得下），余震窗口不再需要
        log(`agent 回复 (${key}) ${plain.length} 字`);
        appendActivity(`${key} agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
        await sendToQQ(key, plain);
      }
    } else if (ended.reason.kind === 'error') {
      const msg = ended.reason.error?.message ?? '未知错误';
      const safeMsg = shouldAuditKey(key) && SENSITIVE_RE.test(msg) ? '（含敏感信息，已隐藏）' : msg.slice(0, 500);
      // 以前这里只发 QQ、不写日志：出问题时 bridge.log 里什么都没有，排查只能靠猜（PR #24）。
      log(`⚠️ agent 处理出错 (${key})：${safeMsg}`);
      appendActivity(`${key} agent 处理出错：${safeMsg.slice(0, 80)}`);
      if (isPromptOverflowError(msg)) {
        // 智能会话管理集成：优先使用智能处理，回退到原有逻辑
        if (intelligentIntegration && cfg.socialV2?.intelligentSession?.enabled) {
          try {
            await intelligentIntegration.handleContextOverflow(key);
            return; // 智能处理完成，跳过后续逻辑
          } catch (e) {
            log(`⚠️ 智能处理失败，回退到原有逻辑: ${e.message}`);
          }
        }

        // 原有逻辑作为后备
        const streak = (promptOverflowStreak.get(key) || 0) + 1;
        promptOverflowStreak.set(key, streak);
        // 2026-11-20：升窗也必须「装得下当前上下文」，装不下就别升——
        // 否则升完还是 1261，白换一档再撞（与 recoverSwitchCompactionFailure 同口径）。
        const overflowCtx = currentContextTokens(key);
        const bigger = streak === 1 ? pickBiggerWindowTier(key, { needTokens: overflowCtx }) : null;
        if (bigger) {
          // 群聊禁付费：1261 升窗也只许在免费段内挑（双保险，正常已被截断链覆盖）
          modelChainCursor.set(key, clampKindCeiling(key, bigger.index));
          modelChainDemotedAt.set(key, Date.now());
          saveModelChainState();
          setModelSelectionEpoch(getModelSelectionEpoch() + 1);
          const toTier = `${bigger.provider}/${bigger.model}`;
          promptOverflowAscendAt.set(key, { at: Date.now(), toTier });
          // 2026-11-04：**立刻**把新模型应用到当前会话。
          // 以前只改 cursor，真正切模型要等 15s 后那次唤醒里的 ensureChatModel，
          // 于是当前回合在旧模型上把 1261 又撞一次（日志 02:07:43→02:07:46 只隔 3 秒）。
          // 这里 fire-and-forget：切失败也不影响 scheduleCapacityRetry 的重试路径。
          if (frame?.sessionId) {
            void ensureChatModel(frame.sessionId, key).catch((error) => {
              log(`[overflow] 立即换档未成功（重试时会再切）：${key} → ${toTier}：${error?.message ?? error}`);
            });
          }
          const seconds = scheduleCapacityRetry(key);
          log(`[overflow] ${key} 上下文超限（1261）：当前档窗口 ${bigger.currentWindow || '未知'} 装不下，升到窗口更大的 ${toTier}（${bigger.window}），${seconds}s 后重试`);
          appendActivity(`${key} 上下文超限，切到大窗口模型重试`);
        } else if (streak >= 2) {
          // 升档余震：升档后 90 秒内同一个 key 又报 1261，基本可以断定是
          // 「旧模型还没被换掉」而不是「换了还装不下」。这种不算失败证据，
          // 把计数退回 1、只排重试，避免白白退掉一个还能救的会话。
          const asc = overflowAftershock(key);
          if (asc) {
            promptOverflowStreak.set(key, 1);
            const seconds = scheduleCapacityRetry(key);
            log(`[overflow] ${key} 升档后 ${Math.round(asc.since / 1000)}s 内再次超限：旧模型余震（已升到 ${asc.toTier}），不计失败，${seconds}s 后等新模型重试`);
            appendActivity(`${key} 升档后余震，等新模型生效后再试`);
          } else {
            promptOverflowStreak.delete(key);
            promptOverflowAscendAt.delete(key);
            const recovered = recoverPromptOverflow(key);
            log(`[overflow] ${key} 上下文连续超限（1261×${streak}）：dsh-world 压缩无效，已静默换新会话（归档记忆不丢）${recovered ? '' : '（冷却期，请检查单条内容是否过长）'}`);
            appendActivity(`${key} 上下文连续超限，已静默换新会话`);
          }
        } else {
          const seconds = scheduleCapacityRetry(key);
          log(`[overflow] ${key} 上下文超限（1261）：不换模型（换小窗口模型会更糟），让 dsh-world 先压缩会话，${seconds}s 后重试（第 ${streak} 次）`);
          appendActivity(`${key} 上下文超限，让 dsh-world 压缩后重试`);
        }
      } else if (/MODEL_SWITCH_COMPACTION_FAILED|summary is not smaller than the shadowed content|no safe compaction range/i.test(msg)) {
        // 切档前的压缩守卫把「越压越长」的摘要否掉了（见 recoverSwitchCompactionFailure）。
        // 必须单独拦：这条错误不带厂商标签，落进 else 就只剩一句「静默处理」，
        // 而这个 pending 选模每次唤醒都会重撞一次 —— 表现为连续「本轮运行失败」、无人回话。
        recoverSwitchCompactionFailure(key, frame?.sessionId || null, msg);
      } else if (isCapacityErrorMsg(msg) || isModelRouteErrorMsg(msg) || isNetworkErrorMsg(msg) || isUpstreamSoftFailMsg(msg) || isAccountGatedTier(msg) || isUpstreamConnFailure(msg)) {
        // 2026-12-14：上游「组合级整体不可用」（all models unavailable / no_healthy_supplier）也走这里——
        // 原先落进最后 else 静默处理：不换档、不冷却，10s 重试撞同一个坏组合，私聊两小时只进不出。
        // 现场：11:35:20 `dsh-router /v1 returned 400: combo "loomy-glm": all models unavailable`。
      // 模型侧失败：503 capacity_full / 429 限流 / 401 密钥失效 / 模型下线。
      // 以及网络层失败（finish_reason: network_error 等上游抽风）：退避后重试大概率能好。
      // handleModelFailure 封装「是否降级」决策：容量错误先停同模型退避重试，连续 N 次才换；
      // 硬路由错误立刻换；网络层失败消息不带厂商标签 → 不误隔离任何档，只按同模型重试。
      // 绝不把原始 JSON 甩进聊天（2026-10-29 14:19 连发三条 503 把人吓到过）。
      const isNet = isNetworkErrorMsg(msg) || isUpstreamSoftFailMsg(msg);
      const { switched, waitMs: failWaitMs } = handleModelFailure(key, msg, frame?.sessionId || null);
      const seconds = scheduleCapacityRetry(key, failWaitMs || 0);
      logThrottled(`agent-fail:${key}:${switched ? 'sw' : 'same'}`, 60_000, `⚠️ agent 因${isNet ? '上游/网络层失败' : '模型侧失败'}中断 (${key})，${seconds}s 后自动重试${switched ? `，已换 ${switched.provider}/${switched.model}` : '（同模型重试）'}：${safeMsg}`);
      appendActivity(`${key} ${isNet ? '上游/网络层失败' : '模型侧失败'}${switched ? `，换 ${switched.provider}/${switched.model}` : '，同模型重试'}，${seconds}s 后自动重试`);
      } else {
        // 其它错误（Connection error / 超时等，2026-11-01 修）：
        // **不再把错误原文发进聊天**——「⚠️ agent 处理出错：Connection error.」
        // 直接出现在好友对话框里（10-31 实测发给了两位好友），像故障播报机。
        // 只留日志；私聊下条消息必然重新唤醒，群聊下次触发也会接上，
        // 不需要一句系统话术通知对方"我坏了"。
        log(`⚠️ 已静默处理 (${key}) 的回合错误，不再转发到聊天：${safeMsg.slice(0, 120)}`);
      }
      // 模型侧失败/上游中断时同理：先标读、后失败 → 回滚水位，别把消息吞掉。
      if (!turnVoided) rollbackReadStateIfNoReplyV2(key, '回合失败');
      if (isFarewell) {
        const st = socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          log(`社交模式：${key} 退场发言出错，回到观望`);
        }
      }
    } else if (ended.reason.kind === 'aborted') {
      log(`⏹️ 回合被中止 (${key})`);
      // 中止前若已调过 mark_read，读水位会停在被推过的位置 → 人端变成已读不回。
      if (!turnVoided) rollbackReadStateIfNoReplyV2(key, '回合被中止');
      await sendToQQ(key, '⏹️ 已停止');
      if (isFarewell) {
        const st = socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          log(`社交模式：${key} 退场发言中止，回到观望`);
        }
      }
    } else if (!ended.text.trim()) {
      // completed 但没文本（纯工具调用回合）
      const emptyN = (emptyTurnStreak.get(key) || 0) + 1;
      emptyTurnStreak.set(key, emptyN);
      log(`回合完成但无文本 (${key})（连续第 ${emptyN} 次）`);
      // 连续空回合：推进水位，别让同一批消息无限重投（详见 emptyTurnStreak 注释）。
      if (emptyN >= 2) {
        const stEmpty = getSocialV2State(key);
        const dset = turnDeliveredSeqs.get(key);
        let maxSeq = dset && dset.size ? Math.max(...dset) : 0;
        // 兜底：wake-guard 的 staleUnread 唤醒不一定经过 turnDeliveredSeqs，
        // 那就用当前未读里最大的 seq —— 这些内容已经内联进快照、模型确实看过了。
        if (!maxSeq && stEmpty && Array.isArray(stEmpty.unread) && stEmpty.unread.length) {
          maxSeq = Math.max(...stEmpty.unread.map((m) => Number(m?.seq) || 0));
        }
        if (stEmpty && maxSeq > 0) {
          const cleared = acknowledgeMessagesV2(stEmpty, maxSeq);
          if (cleared > 0) {
            saveSocialV2State();
            log(`[reserved2] ${key} 连续空回合：已确认已读至 seq${maxSeq}（清 ${cleared} 条），停止反复唤醒`);
          }
        }
        turnDeliveredSeqs.delete(key);
        emptyTurnStreak.delete(key);
      }
      if (isFarewell) {
        const st = socialState(key);
        if (st.phase === 'exiting') {
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          log(`社交模式：${key} 退场回合无文本，回到观望`);
        }
      }
    }
  };
}
