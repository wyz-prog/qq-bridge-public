// 整函数搬出：scheduleProactiveCheckV2（107 行，原 src/bridge.js L24983~L25089）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createScheduleProactiveCheckV2(deps) {
  const isDeepSleep = deps.isDeepSleep;
  const lastPeerMessageAtV2 = deps.lastPeerMessageAtV2;
  const log = deps.log;
  const wakeThrottle = deps.wakeThrottle;
  const resolveAffinityConfig = deps.resolveAffinityConfig;
  const proactiveHasReasonV2 = deps.proactiveHasReasonV2;
  const logThrottled = deps.logThrottled;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const getSocialV2State = deps.getSocialV2State;
  const ensureWakeableV2 = deps.ensureWakeableV2;
  const groupBudgetOf = deps.groupBudgetOf;
  const harvestIntoStateV2 = deps.harvestIntoStateV2;
  const smoothIntimacyV2 = deps.smoothIntimacyV2;
  const intimacyDetailOfV2 = deps.intimacyDetailOfV2;
  const isConversationBusyV2 = deps.isConversationBusyV2;
  const emotionProactiveFactorV2 = deps.emotionProactiveFactorV2;
  const kickMindWebSearch = deps.kickMindWebSearch;
  const sendWakePromptV2 = deps.sendWakePromptV2;
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;
  const currentMode = deps.currentMode;
  const affinityStore = deps.affinityStore;
  // 她手上的动作还没收尾时，自主巡检这一轮先不开口（2026-12-25）。
  // 只掐「自己找话题」这一路；有人说话、被 @、未读兜底另有闸门，不受影响。
  const focusBusyOf = deps.focusBusyOf;

  function scheduleProactiveCheckV2(key) {
    if (cfg.socialV2?.proactive?.enabled === false) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;
    if (!isSessionAllowedInCurrentMode(key)) return;
    const st = getSocialV2State(key);
    if (st.proactiveTimer) return;
    const p = cfg.socialV2?.proactive ?? {};
    const min = Math.max(60 * 1000, Number(p.checkIntervalMinMs) || 30 * 60 * 1000);
    const max = Math.max(min, Number(p.checkIntervalMaxMs) || 90 * 60 * 1000);
    const delay = Math.floor(min + Math.random() * (max - min));
    st.proactiveTimer = setTimeout(() => {
      st.proactiveTimer = null;
      ensureWakeableV2(st, { key });
      // 真睡期间不主动找话题；照常续下一轮巡检，睡醒后自然恢复（2026-11-27）。
      if (isDeepSleep(st.wakeConfig)) {
        scheduleProactiveCheckV2(key);
        return;
      }
      // ── 失联闸门（2026-11-12 老大：「会话失联超过两天就不主动唤醒了」）──────
      // 锚点只认**对方最后一条消息**，不认自己说过的话：一个冷掉一周的群/私号，
      // 旧逻辑会每 15~90 分钟按 0.4 的概率继续冒泡，等于对着空气自言自语。
      // 命中只跳过「自己找话题」这一路：被 @/点名、未读兜底、潜水到期、早安
      // 都不走这里，照样能叫醒。定时器照常续期，对方一说话 lastIncomingAt 更新即自动恢复。
      const staleCutoffMs = Number(p.staleCutoffMs) > 0 ? Number(p.staleCutoffMs) : 2 * 24 * 60 * 60 * 1000;
      const peerAnchor = lastPeerMessageAtV2(st);
      if (peerAnchor > 0 && Date.now() - peerAnchor > staleCutoffMs) {
        // 每 6 小时才记一条，避免几十个沉睡会话每半小时刷一行日志
        if (!st.staleProactiveNotedAt || Date.now() - Number(st.staleProactiveNotedAt) > 6 * 60 * 60 * 1000) {
          st.staleProactiveNotedAt = Date.now();
          log(`[reserved2] ${key} 对方已 ${((Date.now() - peerAnchor) / 86400000).toFixed(1)} 天没说话（闸门 ${(staleCutoffMs / 86400000).toFixed(1)} 天），跳过主动唤醒`);
        }
        scheduleProactiveCheckV2(key);
        return;
      }
      const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;
      const idle = Date.now() - (st.lastIncomingAt || 0);
      const probBase = Number(p.probability);
      let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
      const pendingThoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt))).length : 0;
      if (pendingThoughts > 0) prob = Math.min(1, prob * 1.4);
      if (st.lastAiReplyAt && Date.now() - Number(st.lastAiReplyAt) < 30 * 60 * 1000) prob *= 0.5;
      const hour = new Date().getHours();
      if (hour >= 23 || hour < 8) prob *= 0.3;
      const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      const aiCount = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 60 * 60 * 1000).length;
      if (aiCount >= 5) prob *= 0.3;
      // 预算档位：额度越紧越不主动开口。这是「按剩余额度决定说话频率」的第二条腿——
      // 第一条在 evaluateWakeTriggerV2（别人说话时要不要凑），这条在自己找话题时。
      // critical/stop 的系数是 0，等于彻底不主动；被 @ 的反应式唤醒另有闸门，不受影响。
      prob *= wakeThrottle(groupBudgetOf(key)?.tier).proactiveFactor;
      // 2026-11-16 二次定稿（老大：「主动开口可以不必须有由头，但不能胡言乱语，要会自己找话题」）：
      // 由头只用来【加权 + 提示她手上有什么料】，不再一票否决。没由头也允许开口，
      // 但提示词里会塞「话题种子 + 硬禁止」（见 buildProactiveSeedBlockV2），
      // 逼她按真实锚点起话题，而不是抓三天前的旧梗硬接。
      // 方案 A（2026-11-16）：每次巡检先翻一遍共同记忆，捡「没聊完的线索」当心念，
      // 这样即使本轮没由头，她手上也有真材料可接，而不是去抓旧梗。
      harvestIntoStateV2(key, st);
      // 亲密度按"慢速"推进：每次巡检向目标值挪一小步（涨 1.5/时、跌 0.8/时）。
      try { smoothIntimacyV2(st, intimacyDetailOfV2(key, st).score, key); } catch {}
      // 好感度平滑推进（2026-11-17）：巡检时批量把每个人的 display 向 score 挪一小步。
      // 放在这里而不是只读时推进，保证"没人说话的人"也在慢慢消化上次的夸/骂。
      try { affinityStore.settleAll(resolveAffinityConfig(cfg)); } catch {}
      const fireReason = proactiveHasReasonV2(st);
      if (fireReason) prob = Math.min(1, prob * 1.25);
      const busyNow = isConversationBusyV2(key, st);
      // 情绪联动：太困 / 生气 / 低落就不主动开口（她不是打卡机器人，累了就想睡）。
      const emo = emotionProactiveFactorV2(key, st);
      // 求知回合（2026-11-27，2026-11-27 补边界）：主动机会不一定用来发言，也可以只是去把
      // 没搞明白的事查清楚。三道闸：状态不适合就不查、额度紧就少查、每天有上限。
      let studied = false;
      if (emo.factor > 0 && idle >= idleThreshold && !busyNow) {
        const rawStudy = Number(p.studyProbability);
        let studyProb = Math.min(1, Math.max(0, Number.isFinite(rawStudy) ? rawStudy : 0.35));
        // 跟发言共用同一档额度系数：critical/stop 时彻底不主动查。
        studyProb *= wakeThrottle(groupBudgetOf(key)?.tier).proactiveFactor;
        const dayKey = new Date().toDateString();
        if (st.studyDay !== dayKey) {
          st.studyDay = dayKey;
          st.studyCount = 0;
        }
        const rawCap = Number(p.studyMaxPerDay);
        const cap = Number.isFinite(rawCap) ? Math.max(0, Math.floor(rawCap)) : 4;
        // cap=0 表示关掉「主动去查」，不是不限量——主动行为宁缺毋滥。
        const underCap = cap > 0 && Number(st.studyCount || 0) < cap;
        if (studyProb > 0 && underCap && Math.random() < studyProb) {
          const subject = kickMindWebSearch(key, '主动');
          if (subject) {
            st.studyCount = Number(st.studyCount || 0) + 1;
            studied = true;
          }
        }
      }
      if (studied) {
        scheduleProactiveCheckV2(key);
        return;
      }
      if (emo.factor <= 0) {
        logThrottled(`proactive-mood:${key}`, 60 * 60_000, `[reserved2] ${key} 状态不适合主动，这次不开口（疲劳 ${Math.round(emo.fatigue)} / 生气 ${Math.round(emo.anger)} / 低落 ${Math.round(emo.sadness)}）`);
      } else if (idle >= idleThreshold && !busyNow) {
        // 2026-12-25 审查建议 b30a586：忙闲判定提前到概率判定之前。
        // 原来 busy 的检查写在 `Math.random() < 概率` 的同一行里，等于概率没中就压根不去看
        // 她手上有没有没做完的动作 —— 事后翻日志只能看到"这轮没开口"，分不清是概率没中
        // 还是她正忙。现在先问忙闲：忙就每次都能落到一条账（节流 1 小时），不忙才抽概率。
        const fb = typeof focusBusyOf === 'function'
          ? focusBusyOf()
          // 注入断了不能静默失效：本仓已踩过 deliverPrompt / harvestIntoStateV2 / resolveModelChainBase
          // 三次"按值注入拿到 undefined"，每次都是静默走默认行为。这里每 6 小时说一次，而不是假装她不忙。
          : (logThrottled('proactive-focus-inject-missing', 6 * 60 * 60_000, '[reserved2] focus 闸没拿到注入（focusBusyOf 缺失），这一路按"她不忙"走'), null);
        if (fb && fb.busy) {
          const left = Math.max(0, Math.round(fb.remainingMs / 60000));
          logThrottled(`proactive-focus:${key}`, 60 * 60_000, `[reserved2] ${key} 手上还有没做完的动作（${fb.activity || '未命名'}，剩 ${left} 分钟），这次先不开口`);
        } else if (Math.random() < Math.min(1, prob * emo.factor)) {
          log(`[reserved2] ${key} 主动唤醒（${fireReason ? `由头：${fireReason}` : '无由头，靠她自己找话题'}｜疲劳 ${Math.round(emo.fatigue)}｜概率系数 ${emo.factor}）`);
          void sendWakePromptV2(key, 'proactiveCheck').catch((error) => log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
        }
      }
      scheduleProactiveCheckV2(key);
    }, delay);
    st.proactiveTimer.unref?.();
    log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
  }

  return scheduleProactiveCheckV2;
}
