// 整函数搬出：socialLoopTick（173 行，原 src/bridge.js L18149~L18321）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createSocialLoopTick(deps) {
  const log = deps.log;
  const randInt = deps.randInt;
  const decideWake = deps.decideWake;
  const WAKE_SCENES = deps.WAKE_SCENES;
  const formatScoreLine = deps.formatScoreLine;
  const topicUrgency = deps.topicUrgency;
  const markTopicMentioned = deps.markTopicMentioned;
  const isSocialEnabled = deps.isSocialEnabled;
  const tryFollowUp = deps.tryFollowUp;
  const socialState = deps.socialState;
  const pendingTopicsFor = deps.pendingTopicsFor;
  const wakeScoreConfig = deps.wakeScoreConfig;
  const flushPendingTopics = deps.flushPendingTopics;
  const enterActive = deps.enterActive;
  const roleHintForTurn = deps.roleHintForTurn;
  const buildProactivePrompt = deps.buildProactivePrompt;
  const scheduleSocialReply = deps.scheduleSocialReply;
  const triggerActiveDurationExit = deps.triggerActiveDurationExit;
  const isMustReplyText = deps.isMustReplyText;
  const appendSummary = deps.appendSummary;
  const buildBatchPrompt = deps.buildBatchPrompt;
  const buildProbePrompt = deps.buildProbePrompt;
  const leaveActive = deps.leaveActive;
  const social = deps.social;
  const cfg = deps.cfg;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getState = deps.getState;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getPendingTopics = deps.getPendingTopics;
  const setPendingTopics = deps.setPendingTopics;

  function socialLoopTick() {
    if (!isSocialEnabled()) return;
    const now = Date.now();
    // 对话后回访：每分钟最多判定一次，扫所有会话（它自带 30 分钟安静窗与 8 小时上限，
    // 频率低到不会成为负担；判定全在内存里，不调模型）。
    if (!social.followUpNextAt || now >= social.followUpNextAt) {
      social.followUpNextAt = now + 60000;
      for (const k of new Set([...social.states.keys(), ...social.recentMessages.keys()])) {
        tryFollowUp(k, socialState(k), now);
      }
    }
    // 所有"发过消息或已有状态"的群都参与状态机（观望中的群也做主动判定）
    const keys = new Set([...social.states.keys(), ...social.recentMessages.keys()]);
    for (const key of keys) {
      const st = socialState(key);
      // 主动开口后半小时仍没人说话 → 记一次"没人接"。连续几次之后，主动开话题的分数
      // 会被压低（每多一次 -15），于是自然收敛——不需要额外加"禁言"这类硬规则。
      if (st.proactiveAwaitingSince && now - st.proactiveAwaitingSince > 30 * 60 * 1000) {
        st.proactiveUnanswered = Math.min(10, (st.proactiveUnanswered || 0) + 1);
        st.proactiveAwaitingSince = 0;
        log(`社交模式：${key} 主动开口 30 分钟没人接（连续 ${st.proactiveUnanswered} 次），下次更克制`);
      }
      if (st.phase === 'idle') {
        // ── 观望阶段：第三种触发（主动开话题，仅群聊生效） ─────────────────
        if (cfg.social?.proactiveEnabled !== false && venueOf(key).isGroup) {
          const arr = social.recentMessages.get(key) ?? [];
          const lastMsgTime = arr.length ? arr[arr.length - 1].time : 0;
          const idleThreshold = Number(cfg.social?.proactiveIdleThresholdMs ?? 1800000);
          if (now - lastMsgTime >= idleThreshold) {
            if (!st.proactiveNextCheckAt) {
              st.proactiveNextCheckAt = now + randInt(Number(cfg.social?.proactiveCheckMinMs ?? 2700000), Number(cfg.social?.proactiveCheckMaxMs ?? 5400000));
            }
            if (now >= st.proactiveNextCheckAt) {
              st.proactiveNextCheckAt = now + randInt(Number(cfg.social?.proactiveCheckMinMs ?? 2700000), Number(cfg.social?.proactiveCheckMaxMs ?? 5400000));
              // 2026-11-20：主动开话题改由评分器裁决。这一处**没有**待续话题时基本不会开口
              // （base 5 + 白天 10 + 安静 10 ≈ 25，阈值 50）——「没理由就别主动冒泡」。
              // 真正让它开口的是"有件没问完的事"，比随机抓个话题自然得多。
              const topicsNow = pendingTopicsFor(key);
              const proactiveDecision = decideWake({
                scene: WAKE_SCENES.PROACTIVE,
                legacyProbability: Number(cfg.social?.proactiveProbability ?? 0.2),
                config: wakeScoreConfig(),
                now,
                quietMs: now - lastMsgTime,
                msSinceLastProactive: st.lastProactiveAt ? now - st.lastProactiveAt : Infinity,
                proactiveUnanswered: st.proactiveUnanswered || 0,
                pendingTopics: topicsNow
              });
              log(`社交模式：${key} 主动开话题判定 ${formatScoreLine(WAKE_SCENES.PROACTIVE, proactiveDecision)}`);
              if (proactiveDecision.trigger) {
                // 挑"现在最该问"的那一件：紧迫度最高的，且确实要开口才用得上
                let topicHint = '';
                const ranked = topicsNow
                  .map((t) => ({ t, u: topicUrgency(t, now) }))
                  .filter((x) => x.u >= 30)
                  .sort((a, b) => b.u - a.u);
                if (ranked.length) {
                  topicHint = String(ranked[0].t.topic ?? '');
                  // 问过就打冷却（6 小时内不再拿它当理由），免得连着两轮都在问同一件事
                  setPendingTopics(markTopicMentioned(getPendingTopics(), ranked[0].t.id, now));
                  flushPendingTopics(true);
                }
                enterActive(key);
                st.lastProactiveAt = now;
                st.proactiveAwaitingSince = now; // 开始等回应：有人接就清零，没人接就记一次
                const roleHint = roleHintForTurn(key);
                const promptText = buildProactivePrompt(key, roleHint, topicHint);
                if (promptText) {
                  scheduleSocialReply(
                    key, promptText,
                    Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
                    Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
                    '主动开话题'
                  );
                }
                log(`社交模式：${key} 观望期主动开话题，进入活跃${topicHint ? `（顺着「${topicHint.slice(0, 16)}」）` : ''}`);
              }
            }
          }
        }
      } else if (st.phase === 'active') {
        // 活跃超时：即使群里一直有人说话，到达随机上限后也主动收尾退场
        if (triggerActiveDurationExit(key, st, now)) continue;
        if (now >= st.nextCheckAt) {
          const newMsgs = (social.recentMessages.get(key) ?? []).filter((m) => m.time > st.lastCheckAt);
          st.lastCheckAt = now;
          st.nextCheckAt = now + randInt(Number(cfg.social?.activeCheckMinMs ?? 20000), Number(cfg.social?.activeCheckMaxMs ?? 40000));
          if (newMsgs.length) {
            st.lastActiveMessageAt = now;
            const mustReply = venueOf(key).isPrivate || newMsgs.some((m) => m.quoteTargetIsSelf || isMustReplyText(m.plain ?? m.text));

            // 选择性沉默：只对非必须回的普通闲聊生效；直接提问/点名永远走正常回复
            if (!mustReply) {
              // 基准沉默概率；刚发过言后有人快速接话时不沉默，避免“活跃到一半突然不接”
              let skipProb = Math.min(1, Math.max(0, Number(cfg.social?.skipProbability ?? 0.3)));
              const sinceAiReply = now - (st.lastAiReplyAt || 0);
              if (sinceAiReply < 60000) skipProb = 0;
              const pressure = Math.min(0.5, newMsgs.length * 0.1);
              skipProb = Math.max(0, skipProb - pressure);
              if (Math.random() < skipProb) {
                log(`社交模式：活跃期 ${key} 跳过 ${newMsgs.length} 条普通消息（选择性沉默，skip=${skipProb.toFixed(2)}）`);
                // 真人"看到了但没回"：保留到 silentContext，下次投递时一起带给模型
                const silent = social.silentContext.get(key) ?? [];
                silent.push(...newMsgs);
                social.silentContext.set(key, silent.slice(-30));
                for (const m of newMsgs) appendSummary(key, m.sender, m.text, m.plain ?? m.text, m.isOwner, m.media ?? [], m.messageId ?? '');
                continue;
              }
            }

            // 投递时把之前沉默但"已看到未回应"的消息一并带给模型（真人视角：我看到过，只是当时没接）
            const seenMsgs = social.silentContext.get(key) ?? [];
            const promptMsgs = [...seenMsgs, ...newMsgs];
            social.silentContext.delete(key);
            const promptText = buildBatchPrompt(key, promptMsgs, !mustReply);
            const batchMedia = promptMsgs.flatMap((m) => Array.isArray(m.media) ? m.media : []);
            scheduleSocialReply(
              key, promptText,
              Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
              Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
              '活跃期回应',
              false,
              batchMedia
            );
            log(`社交模式：活跃期 ${key} 检测到 ${newMsgs.length} 条新消息${seenMsgs.length ? `（含 ${seenMsgs.length} 条之前沉默的）` : ''}`);
          } else if (now - st.lastActiveMessageAt >= Number(cfg.social?.idleWindowMs ?? 180000)) {
            // 冷场：大概率回观望；小概率让 AI 说一句（试探群友是否还在）
            // 2026-11-20：同样交给评分器——冷场接话最容易变成"自言自语"，有没聊完的事才值得再开口。
            const retryDecision = decideWake({
              scene: WAKE_SCENES.IDLE_RETRY,
              legacyProbability: Number(cfg.social?.idleRetryProbability ?? 0.25),
              config: wakeScoreConfig(),
              now,
              msSinceLastProactive: st.lastProactiveAt ? now - st.lastProactiveAt : Infinity,
              proactiveUnanswered: st.proactiveUnanswered || 0,
              pendingTopics: pendingTopicsFor(key)
            });
            log(`社交模式：${key} 冷场判定 ${formatScoreLine(WAKE_SCENES.IDLE_RETRY, retryDecision)}`);
            if (retryDecision.trigger) {
              st.phase = 'probing';
              st.probeDeadline = now + Number(cfg.social?.idleRetryWaitMs ?? 120000);
              st.proactiveAwaitingSince = now;
              const promptText = buildProbePrompt(key);
              scheduleSocialReply(
                key, promptText,
                Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
                Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
                '冷场试探'
              );
              log(`社交模式：${key} 冷场，AI 试探性说一句`);
            } else {
              leaveActive(key);
              log(`社交模式：${key} 冷场，回到观望`);
            }
          }
        }
      } else if (st.phase === 'exiting') {
        // 退场中：等待 AI 的收尾发言完成后进入观望。
        // 这里不做任何参与/冷场判定，新消息由 handleIncoming 转入摘要。
        // 极端兜底：超过 60 分钟仍未完成（如 DSH 长时间离线），强制回观望，避免状态卡死。
        if (now - st.activeExitAt > 60 * 60 * 1000) {
          log(`社交模式：${key} 退场等待超时（60 分钟），强制回到观望`);
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          const sid = getState().sessions[key];
          if (sid) social.exitingSessions.delete(sid);
        }
      } else if (st.phase === 'probing' && now > st.probeDeadline) {
        // 试探后仍无人说话 → 100% 回观望
        leaveActive(key);
        log(`社交模式：${key} 试探无回应，回到观望`);
      }
    }
  }

  return socialLoopTick;
}
