// 整函数搬出：sendWakePromptV2（351 行，原 src/bridge.js L22266~L22616）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSendWakePromptV2(deps) {
  const log = deps.log;
  const modelFailureCooldown = deps.modelFailureCooldown;
  const describeCooldown = deps.describeCooldown;
  const snapshotReadStateV2 = deps.snapshotReadStateV2;
  const muteStatusText = deps.muteStatusText;
  const shouldSuppressWake = deps.shouldSuppressWake;
  const ambientCooldownMs = deps.ambientCooldownMs;
  const shouldSkipAmbientWake = deps.shouldSkipAmbientWake;
  const isAmbientWakeReason = deps.isAmbientWakeReason;
  const isModelPaused = deps.isModelPaused;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const getSocialV2State = deps.getSocialV2State;
  const refreshEmotionTierV2 = deps.refreshEmotionTierV2;
  const autoSleepFromEmotionV2 = deps.autoSleepFromEmotionV2;
  const refreshGroupMuteV2 = deps.refreshGroupMuteV2;
  const isConversationBusyV2 = deps.isConversationBusyV2;
  const retireSession = deps.retireSession;
  const resolveModelChain = deps.resolveModelChain;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const modelWindowOf = deps.modelWindowOf;
  const currentContextTokens = deps.currentContextTokens;
  const groupBudgetOf = deps.groupBudgetOf;
  const openFeedLicense = deps.openFeedLicense;
  const tryOpenBegLicense = deps.tryOpenBegLicense;
  const notePendingWakeV2 = deps.notePendingWakeV2;
  const isTimerWakeReason = deps.isTimerWakeReason;
  const fatigueTierV2 = deps.fatigueTierV2;
  const cancelReplyCheckV2 = deps.cancelReplyCheckV2;
  const saveSocialV2State = deps.saveSocialV2State;
  const buildWakePromptV2 = deps.buildWakePromptV2;
  const deliverWake = deps.deliverWake;
  const sessionBornAtMap = deps.sessionBornAtMap;
  const pendingRetireKeys = deps.pendingRetireKeys;
  const privateCtxRotatedAt = deps.privateCtxRotatedAt;

  // 注入前先确认：这些在原函数里被「重新赋值」或是会热重载的闭包状态 ——
  // 按值传会拿到装配那一刻的旧值（cfg 热重载后唤醒了仍按旧配置走），所以一律走 get/set。
  const getCfg = deps.getCfg;
  const getCurrentMode = deps.getCurrentMode;
  const getSocialV2 = deps.getSocialV2;
  const getState = deps.getState;
  const getModelPauseReason = deps.getModelPauseReason;
  const getModelPausedUntil = deps.getModelPausedUntil;
  const getPauseLogAt = deps.getPauseLogAt;
  const setPauseLogAt = deps.setPauseLogAt;
  const getCooldownLogAt = deps.getCooldownLogAt;
  const setCooldownLogAt = deps.setCooldownLogAt;
  // 原函数会递归调用自己（冷却到期补唤醒 / 限频后重试）：搬出后函数名就是 selfWake，递归直接调自己。


  async function selfWake(key, reason) {
    if (getCfg().socialV2?.enabled === false) return;
    if (getCurrentMode() !== 'reserved2' || getSocialV2().paused) return;
    // 模型侧熔断闸门（2026-11-02）：日配额打满时，任何唤醒入口都不再发请求。
    // 群额度闸门管的是「花了多少钱」，这里管的是「模型还能不能用」——两者独立，
    // 少了这道门，唤醒调度（2s 一轮的 replyCheck 补排）会把指数退避架空成紧密循环。
    if (isModelPaused()) {
      if (Date.now() - getPauseLogAt() > 60000) {
        setPauseLogAt(Date.now());
        log(`[reserved2] 跳过唤醒 ${key}（${reason}）：模型侧熔断中（${getModelPauseReason().slice(0, 60)}），${new Date(getModelPausedUntil()).toLocaleString('zh-CN')} 后恢复`);
      }
      return;
    }
    if (!isSessionAllowedInCurrentMode(key)) {
      log(`[reserved2] 跳过唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    // 失败冷却闸门：刚才这一轮模型侧失败过，冷却期内的唤醒一律不发请求。
    // 关键点——不能直接丢掉，否则冷却期间来的消息永远没人接。这里只挂一个
    // 「冷却结束再补一次」的定时器，到期后重新走完整唤醒流程。
    const coolUntil = Number(modelFailureCooldown.get(key) || 0);
    if (coolUntil > Date.now()) {
      const stCool = getSocialV2State(key);
      const waitMs = coolUntil - Date.now();
      if (!stCool.modelCooldownTimer) {
        stCool.modelCooldownTimer = setTimeout(() => {
          stCool.modelCooldownTimer = null;
          modelFailureCooldown.delete(key);
          void selfWake(key, reason).catch((error) => log(`[cooldown] 冷却结束补唤醒异常 ${key}: ${error?.message ?? error}`));
        }, waitMs);
        stCool.modelCooldownTimer.unref?.();
        if (Date.now() - getCooldownLogAt() > 30000) {
          setCooldownLogAt(Date.now());
          log(`[cooldown] ${key} 模型失败冷却中，${Math.round(waitMs / 1000)}s 后再试（${reason}）`);
        }
      }
      return;
    }
    // 会话状态提前取出：下面的群聊禁言检查要用 st.mute，必须在**使用前**声明。
    // （2026-11-03 修 TDZ：原来 st 声明在额度闸门之后，群聊唤醒一旦进入禁言检查就抛
    //  "Cannot access 'st' before initialization"，导致群聊唤醒整轮失败，日志里
    //  反复出现「手动唤醒异常 group:…: Cannot access 'st' before initialization」。）
    const st = getSocialV2State(key);
    const isGroupWake = String(key ?? '').startsWith('group:');
    // 疲惫分级刷新（2026-12-04）：每 60s 重读一次情绪账，供概率/冷却/话术/真睡共用。
    if (isGroupWake) refreshEmotionTierV2(key, st);
    // 情绪联动真睡：夜间且疲惫≥78 才真睡；55~78 只打盹。私聊不参与。
    if (isGroupWake && autoSleepFromEmotionV2(key, st)) {
      log(`[reserved2] 情绪疲惫已安排真睡，跳过本次唤醒 ${key}（${reason}）`);
      return;
    }
    // ── 深睡闸（2026-11-27，2026-12-04 修正为群聊专用）─────────────────────
    // 老大：「小吉在群聊侧累了要真的会睡觉，而不是自己不想说话还要被唤醒强行抓上来工作。」
    // 有限睡眠（infinite=false + sleepUntil 未到期）＝真睡：群内 @/提问/拍一拍/闲聊、
    // 未读兜底、主动机会、跨窗口 selfWake 全部静默；只有睡到点（timeout）、首次引导
    // （bootstrap）、管理员手动唤醒（admin）能破例。
    // 2026-12-04：真睡机制只给群聊。私聊是独立会话，不参与睡眠机制——过去这里对
    // 私聊同样生效，导致老大私聊消息被深睡闸吞掉。私聊即使被误设有限睡眠也照常唤醒。
    if (isGroupWake && shouldSuppressWake({ wakeConfig: st.wakeConfig, reason, bootstrapSent: st.bootstrapSent })) {
      log(`[reserved2] 深睡中，跳过唤醒 ${key}（${reason}）：${new Date(st.wakeConfig.sleepUntil).toLocaleString('zh-CN')} 才醒`);
      return;
    }
    // 群禁言状态在每次唤醒前刷一次（TTL 60s，命中缓存不问网关）。
    // 放在这里是为了让【此刻状态】里的"你被禁言到几点"是真话 —— 她刚被叫醒就知道
    // 自己现在能不能开口，而不是先撞三次 result=120 再猜。
    if (String(key ?? '').startsWith('group:')) {
      await refreshGroupMuteV2(key).catch(() => null);
    }
    
    // 群聊禁言期间禁止唤醒：如果当前处于禁言状态，直接跳过唤醒
    if (String(key ?? '').startsWith('group:')) {
      const mute = st.mute && typeof st.mute === 'object' ? st.mute : null;
      const muteText = muteStatusText(mute);
      if (muteText) {
        log(`[reserved2] 跳过唤醒 ${key}（${reason}）：${muteText}`);
        return;
      }
    }
    // 群聊额度闸门。
    //
    // 放在这里而不是发送处，是因为成本发生在**被唤醒的那一刻**：一次唤醒就是一次全量
    // 上下文计费，之后说几句几乎不增加花费。拦发送只是止血，拦唤醒才是关水龙头。
    //
    // 两个刻意的例外：
    //  · bootstrap 永远放行——首次唤醒要建会话、下发协议和令牌，拦掉会让这个群永久卡死
    //    （bootstrapSent 一旦置真就再也不会补发）。
    //  · critical 档只拦 proactive（主动冒泡），放行 @/提问/拍一拍——那些是别人在找她，
    //    不理人在群里比省钱更伤。
    // 「所有唤醒入口对 !bootstrapSent 强制升级为 bootstrap」的实现点。
    //
    // 收消息/拍一拍路径各自会置 bootstrapSent 并排 bootstrap 唤醒，但**主动发起对话**
    // （proactive 跨会话发送 → replyCheck 唤醒）会绕过这两个入口：会话被 getSocialV2State
    // 建出来，bootstrapSent 一直是 false，replyCheck 直接投递 prompt。后果实测于 2026-10-25
    // 22:05 的 private:<qq-id>：它手里握的是别的会话上下文里的令牌，这一轮所有带令牌的
    // QQ 工具调用全部被判「会话令牌无效」，只能空转一轮，白烧一次全量上下文。
    //
    // 必须在额度闸门之前升级，因为 stop 档只放行 bootstrap（首次唤醒要建会话、下发令牌）。
    // （st 已在函数前部提前取出，见上面的 TDZ 修复说明，这里不再重复声明。）
    // 会话到龄轮换（2026-10-26）：群聊会话历史只增不减，而每次唤醒都是全量重发——
    // 实测一天 241 轮、单次前缀 ~1M token，cacheHit 烧掉 91M tokens（¥1.83），她说话的输出才 ¥0.17。
    // 到龄 retire 重建：她"忘掉"的只是会话内闲聊——最近消息每次唤醒都会重新注入（wakeMessageLimit），
    // 长期记忆在 memory-forgetting 里不受影响。轮换后 bootstrapSent=false，下面既有的
    // upgradeToBootstrap 逻辑会自动补 bootstrap（建新会话 + 下发完整协议），无需这里额外处理。
    // 忙时跳过：retireSession 会终止 DSH 侧进行中的工作，不打断正在说话的她。
    const rotCfg = getCfg().socialV2?.sessionRotation;
    // 2026-10-31：私聊也轮到龄了。原来只给群聊轮换，私聊**只有撞 1261 才被动退役**，
    // 于是必然撞顶：token 账本里私聊首轮就吃 53~57k（窗口 128k 的 42%），然后每轮 +1k 左右，
    // 70~83 轮必退役，而退役时新会话一句前文都不带 → 表现成「前言不搭后语」。
    // 现在私聊按 privateMaxAgeMs（默认 4 小时）主动换新本子，由 carryOver 抄一段尾巴接上，
    // 抢在溢出之前动手，而不是等 DSH 报 1261。
    const rotMaxAge = key?.startsWith?.('private:')
      ? Number(rotCfg?.privateMaxAgeMs) || 0
      : Number(rotCfg?.groupMaxAgeMs) || 0;
    const rotEligible = typeof key === 'string' && (key.startsWith('group:') || key.startsWith('private:'));
    if (rotCfg && rotCfg.enabled !== false && rotMaxAge > 0 && rotEligible) {
      let bornAt = sessionBornAtMap.get(key) || Number(getState().sessionBornAt?.[key]) || 0;
      if (!bornAt && getState().sessions[key]) {
        // 重启后旧会话没有出生记录：从现在起算。不兜底的话 bornAt 永远是 0，轮换形同虚设。
        bornAt = Date.now();
      }
      if (bornAt) {
        sessionBornAtMap.set(key, bornAt);
        if (!getState().sessionBornAt || typeof getState().sessionBornAt !== 'object') getState().sessionBornAt = {};
        getState().sessionBornAt[key] = bornAt;
      }
      const age = Date.now() - bornAt;
      if (bornAt > 0 && age > rotMaxAge) {
        if (!isConversationBusyV2(key, st)) {
          log(`[reserved2] 会话到龄轮换 ${key}（存活 ${Math.round(age / 60000)} 分钟 ≥ 上限 ${Math.round(rotMaxAge / 60000)}），重建以压缩唤醒的前缀成本`);
          retireSession(key);
        } else if (!pendingRetireKeys.has(key)) {
          // 热点群几乎永远「忙」，只在唤醒时判忙等于永远不轮换（实测 14:14 上下文膨胀到
          // 每轮 compaction 两次、53s+22s）。改成标记待办，回合一结束立刻重建。
          pendingRetireKeys.add(key);
          log(`[reserved2] 会话到龄但正忙，标记待轮换 ${key}（存活 ${Math.round(age / 60000)} 分钟），本回合结束后重建`);
        }
      }
    }
    // 私聊上下文水位轮换（2026-11-17，老大要求：私聊不再按时间换本子，改成到水位主动换）。
    // 为什么不用「等 1261」：撞墙那一轮要先报错再自愈，用户体感是卡一下；而且贴顶时每轮
    // 前缀已经很大。提前到窗口 60% 换本子，新会话几千 token 起步，尾巴由 retireSession
    // 统一抄（30 条 / 6000 字 / 72h），比 DSH 压缩便宜也快。
    // 只对私聊生效：群聊仍按 groupMaxAgeMs 定时轮换。
    const ctxRotRatio = Number(rotCfg?.privateContextRotateRatio) || 0;
    if (ctxRotRatio > 0 && key?.startsWith?.('private:')) {
      const lastRot = Number(privateCtxRotatedAt.get(key) || 0);
      // 10 分钟内不重复判：换本子后账本里仍是旧一轮的上下文，不设冷却会连环拆新本子
      if (Date.now() - lastRot > 10 * 60_000) {
        const chain = resolveModelChain(key);
        const tier = chain[modelChainIndexOf(key)];
        const win = tier ? modelWindowOf(tier.provider, tier.model) : 0;
        const ctx = currentContextTokens(key);
        if (win > 0 && ctx > 0 && ctx >= win * ctxRotRatio) {
          if (!isConversationBusyV2(key, st)) {
            privateCtxRotatedAt.set(key, Date.now());
            log(`[reserved2] 私聊上下文到水位轮换 ${key}（上下文 ${Math.round(ctx / 1000)}K ≥ 窗口 ${Math.round(win / 1000)}K × ${Math.round(ctxRotRatio * 100)}%），换新本子并抄尾巴`);
            retireSession(key);
          } else if (!pendingRetireKeys.has(key)) {
            pendingRetireKeys.add(key);
            log(`[reserved2] 私聊上下文到水位但正忙，标记待轮换 ${key}（上下文 ${Math.round(ctx / 1000)}K），本回合结束后重建`);
          }
        }
      }
    }
    const upgradeToBootstrap = !st.bootstrapSent;
    if (upgradeToBootstrap) {
      if (reason !== 'bootstrap') log(`[reserved2] ${key} 首次唤醒强制升级为 bootstrap（原因为 ${reason}）`);
      reason = 'bootstrap';
    }
    const wakeBudget = groupBudgetOf(key);
    if (wakeBudget && reason !== 'bootstrap') {
      if (wakeBudget.tier === 'stop') {
        // stop 有两种来路：日额度耗尽（明天零点恢复）与账本余额不足（充值才恢复）。
        // 日志必须区分，排查"她怎么不说话"时一眼看出该等还是该充值。
        if (wakeBudget.stopReason === 'balance') {
          log(`[reserved2] 跳过唤醒 ${key}（${reason}）：账本余额不足 ¥${wakeBudget.balanceYuan.toFixed(2)} < 熔断线 ¥${wakeBudget.balanceThresholdYuan.toFixed(2)}（${wakeBudget.balanceUpdatedAt ?? '余额时间未知'}），充值后恢复`);
          return;
        }
        // 日额度耗尽 = "没白饭了"。这时候正好是她该开口讨饭的时刻：群里有人说话、
        // 本能想唤醒她、却被额度拦下——把这次唤醒改造成"讨饭回合"，零额外调度。
        // 冷却/次数/封顶由 food-bank 判定，不满足就照旧跳过。
        //
        // 例外：`feed`（有人真发了红包）**永远放行**。红包是别人掏的真钱，
        // 「谢谢 + 请转给我老大」这句话是必须回的人情，不是主动消费。
        // 放行后开一张道谢许可，让发送闸门也只放这一条。
        if (reason === 'feed') {
          openFeedLicense(st);
          log(`[food] ${key} 额度已耗尽，但收到红包 → 放行一次道谢唤醒（不占讨饭冷却）`);
        } else {
          const beg = tryOpenBegLicense(key, st, wakeBudget);
          if (!beg.allow) {
            log(`[reserved2] 跳过唤醒 ${key}（${reason}）：今日群聊额度已用完 ¥${wakeBudget.spentYuan.toFixed(2)}/¥${wakeBudget.dailyYuan.toFixed(2)}，讨饭不可用（${beg.reason}${beg.remainMs ? `，还需 ${describeCooldown(beg.remainMs)}` : ''}），明天零点恢复`);
            return;
          }
          log(`[reserved2] ${key} 额度已耗尽，放行一次讨饭唤醒（${beg.reason === 'reuse' ? '复用未用完的许可' : `今日第 ${beg.begCountToday + 1} 次`}）`);
          reason = 'beg';
        }
      }
      if (wakeBudget.tier === 'critical' && String(reason).startsWith('proactiveCheck')) {
        log(`[reserved2] 跳过主动唤醒 ${key}：额度偏紧（${wakeBudget.percent}%），只保留被点名的唤醒`);
        return;
      }
    }
    // 防重入：如果该会话已经有一个 DSH turn 在进行中（AI 正在思考/调用工具），
    // 或已有排队/在途 prompt，则不再投递新的候选唤醒，避免“思维链进行中又塞入一个 question 唤醒”。
    if (isConversationBusyV2(key, st)) {
      const seq = st.lastUnreadSeq || 0;
      notePendingWakeV2(key, st, reason, seq);
      return;
    }
    // 唤醒频率硬限制：超限则**延后重试**，不能直接丢弃。直接 return 的后果：
    //   · timeout 唤醒时 setupSleepTimerV2 已经清空 sleepTimer，丢弃后这个会话会停在
    //     「infinite=false、sleepUntil 已过期、没有任何定时器」的静默态，除非重启或
    //     主动机会兜底（默认 30~90 分钟）才可能恢复；
    //   · @/提问被丢弃则要等下一条消息才可能再唤醒。
    // 重试仍然遵守限频（等到窗口腾出位置），只是把「这一枪」补回来。
    const now = Date.now();
    // 群聊唤醒频率单独一档（2026-11-04 老大：「降低群聊唤醒频率」）。
    // 背景：热点群一分钟十几条消息，群聊把 zhipu 账号速率占满（1302 账户速率限制），
    // 私聊排不上队 —— 而群聊里绝大多数唤醒是「环境提及 + 提问」，产出极低（实测 34 次唤醒
    // 只发 2 条）。所以给群聊更紧的上限，私聊沿用原值不受影响：
    // 群里被压掉的消息不会丢，留在未读里，下一次真正唤醒一并看到。
    const isGroupWakeKey = String(key ?? '').startsWith('group:');
    const pickCap = (groupKey, baseKey) => {
      const groupVal = getCfg().socialV2?.wake?.[groupKey];
      const raw = isGroupWakeKey && groupVal !== undefined && groupVal !== null
        ? groupVal
        : getCfg().socialV2?.wake?.[baseKey];
      return Number(raw) || 0;
    };
    const maxPerMinute = pickCap('maxWakePerMinuteGroup', 'maxWakePerMinute');
    const maxPerHour = pickCap('maxWakePerHourGroup', 'maxWakePerHour');
    const recentMinute = (st.wakeTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.wakeTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute >= maxPerMinute) || (maxPerHour > 0 && recentHour >= maxPerHour)) {
      let retryAfterMs = 0;
      if (maxPerMinute > 0 && recentMinute >= maxPerMinute) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 60000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 60000 - (now - times[0]) + 500);
      }
      if (maxPerHour > 0 && recentHour >= maxPerHour) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 3600000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 3600000 - (now - times[0]) + 500);
      }
      // 每次只等一小段（最长 60s）：小时级限频不会一次性睡满一小时而错过中途可用的窗口。
      const waitMs = Math.min(60000, Math.max(1000, Math.round(retryAfterMs) || 5000));
      if (!st.rateLimitRetryTimer) {
        st.rateLimitRetryTimer = setTimeout(() => {
          st.rateLimitRetryTimer = null;
          // 消息类原因在重试前再确认一次：等待窗口里消息可能已被别的回合处理掉，
          // 没必要为一条已经处理过的消息再唤醒一次（定时器类原因与未读无关，不检查）。
          if (!isTimerWakeReason(reason) && !(Array.isArray(st.unread) && st.unread.length > 0)) {
            log(`[reserved2] 限频重试前发现未读已清空，跳过 ${key}（${reason}）`);
            return;
          }
          void selfWake(key, reason).catch((error) => log(`[reserved2] 限频重试唤醒异常 ${key}:`, error?.message ?? error));
        }, waitMs);
        st.rateLimitRetryTimer.unref?.();
      }
      log(`[reserved2] 唤醒频率超限，${Math.round(waitMs / 1000)}s 后重试 ${key}（${reason}）`);
      return;
    }
    // 环境提及冷却（2026-10-26 加）：关键词 / 昵称 / 随机概率这类「不精确」触发，
    // 热点群里一小时能刷上百次，而每次唤醒都是一次全量上下文计费——实测 34 次唤醒
    // 只产出 2 条消息，钱就是这么烧掉的。
    // 被压掉的消息**不会丢**：它们留在未读里，下一次真正唤醒会一并看到。
    // @ / 引用 / 提问 / 拍一拍 / 指定成员属于「有人直接找它」，不受此冷却影响。
    // 连续多次醒来没开口（silentWakeStreak）会按倍数拉长冷却，把预算留给真正找它的时候。
    if (reason !== 'bootstrap' && isAmbientWakeReason(reason)) {
      // 群聊可以单独调长环境冷却（ambientWakeCooldownGroupMs）：私聊里「随机搭话」是体验的一部分，
      // 群里则是纯烧钱——同一个话题两分钟内根本没变，醒来也只能重复接话。
      const groupCdRaw = Number(getCfg().socialV2?.wake?.ambientWakeCooldownGroupMs);
      const baseCd = isGroupWakeKey && groupCdRaw > 0
        ? groupCdRaw
        : Math.max(0, Number(getCfg().socialV2?.wake?.ambientWakeCooldownMs) || 0);
      // 疲惫分级：打盹档环境冷却 ×3、轻度 ×1.3，消息留在未读不丢。
      const cd = Math.round(ambientCooldownMs({
        baseMs: baseCd,
        maxMs: Number(getCfg().socialV2?.wake?.ambientWakeCooldownMaxMs) || 0,
        silentStreak: Number(st.silentWakeStreak) || 0
      }) * fatigueTierV2(key, st).cooldown);
      if (shouldSkipAmbientWake({ now, lastAmbientWakeAt: Number(st.lastAmbientWakeAt) || 0, cooldownMs: cd })) {
        const silent = Number(st.silentWakeStreak) || 0;
        log(`[reserved2] 压掉环境唤醒 ${key}（${reason}）：冷却 ${Math.round(cd / 1000)}s 未到期${silent ? `（连续 ${silent} 次没开口，已放大冷却）` : ''}，消息留在未读`);
        return;
      }
      st.lastAmbientWakeAt = now;
    }
    // 群聊「提问」节流（2026-10-30）：question 一直被当成「有人直接找它」而享受零冷却，
    // 但活跃群里几乎每条都带问号——实测群唤醒里 question 占了绝大多数，两分钟一醒。
    // 每次醒都是一次全量上下文，而热点群的话题在那两分钟里几乎没变，于是她反复接同一
    // 批话、吐出相近的句子，用户侧看到的就是「又开始重复了」。
    // 这里只对**群聊的 question** 降频：被压掉的消息同样留在未读里，下一次唤醒会一起看到；
    // 真正 @ / 点名的原因优先级更高（atMention 90 > question 80），不会被这条误伤；私聊不受影响。
    if (String(key ?? '').startsWith('group:') && String(reason ?? '').split(':')[0] === 'question') {
      const qCd = Math.round(ambientCooldownMs({
        baseMs: Number(getCfg().socialV2?.wake?.questionCooldownMs) || 0,
        maxMs: Number(getCfg().socialV2?.wake?.ambientWakeCooldownMaxMs) || 0,
        silentStreak: Number(st.silentWakeStreak) || 0
      }) * fatigueTierV2(key, st).cooldown);
      if (shouldSkipAmbientWake({ now, lastAmbientWakeAt: Number(st.lastQuestionWakeAt) || 0, cooldownMs: qCd })) {
        const silent = Number(st.silentWakeStreak) || 0;
        log(`[reserved2] 压掉群聊提问唤醒 ${key}（question）：节流 ${Math.round(qCd / 1000)}s 未到期${silent ? `（连续 ${silent} 次没开口，已放大）` : ''}，消息留在未读`);
        return;
      }
      st.lastQuestionWakeAt = now;
    }
    // 2026-10-26 修：**被唤醒本身不再作废观察**。
    // 原注释是「只有真正的唤醒才重置观察」，但在热点群里唤醒每十几秒一次，
    // 观察被反复重置 → 永远凑不满 → 整夜空转计费。
    // 语义上：唤醒 = 别人在叫你，不等于你参与了对话；只有**发言**才作废观察。
    // 若从未观察过（两个标记都为 0），闸门依然会拦一次，逼它先走完一次完整观察。
    cancelReplyCheckV2(key); // 本次唤醒已接管，清理仍在排队的回复检查
    const wakeTime = now;
    st.wakeTimes.push(wakeTime);
    if (st.wakeTimes.length > 200) st.wakeTimes = st.wakeTimes.slice(-200);
    // 无论提前唤醒还是超时唤醒，都清理有限潜水定时器与 sleepUntil，避免状态残留/重复唤醒
    const prevSleepUntil = st.wakeConfig.sleepUntil;
    const hadFiniteSleep = !st.wakeConfig.infinite && !!prevSleepUntil && Number.isFinite(Date.parse(prevSleepUntil));
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.wakeConfig.sleepUntil = null;
    st.wakeConfig.lastWakeAt = now;
    st.wakeConfig.wakeCount = (st.wakeConfig.wakeCount || 0) + 1;
    st.lastWakeReason = reason;
    // 本轮唤醒的「说没说话」账本：mark_read / 设置潜水时据此拦截「醒了不吭声就睡」。
    // 只记唤醒那一刻有没有新消息——之后进来的消息不该算到这轮头上。
    st.wakeTurn = {
      at: now,
      reason: String(reason || ''),
      hadUnread: (Array.isArray(st.unread) ? st.unread.length : 0) > 0,
      sent: 0,
      // 驻留回合账本：这轮醒来之后又进来了多少条（见 residentBudgetV2）。
      incoming: 0
    };
    // 读水位快照：回合异常收尾时用它回滚「先标读、后失败」造成的已读不回。
    snapshotReadStateV2(st);
    saveSocialV2State();
    const promptText = await buildWakePromptV2(key, reason);
    // 记下提示词体积与表情段是否命中。
    // 这是排查「改了文案她却不照做」最快的一条线：2026-10-25 22:20 吃过一次亏——
    // 文案改完一小时、82 轮消息只发 1 张表情，日志里却看不出任何异常，因为正在跑的
    // 会话 bootstrap 早已完成，新文案进了 ruleBlock 却再也没被投递过。
    // 「含自我发言账本」是给预防层用的可观测标记（2026-12-05）：这一段是每轮动态拼的，
    // 光看代码只能证明写了，看不出这一轮到底有没有注入。只要日志里出现它，
    // 就说明 buildSelfSaidNudge 真的算出了「她刚说过什么」并拼进了 prompt。
    log(`[reserved2] 唤醒 ${key}（${reason}）prompt ${promptText.length} 字${promptText.includes('顺手补张表情') ? '｜含表情提示' : ''}${promptText.includes('【你刚刚亲口说过】') ? '｜含自我发言账本' : ''}`);
    await deliverWake({ key, st, reason, promptText, now, wakeTime, hadFiniteSleep, prevSleepUntil, upgradeToBootstrap });
  }

  return selfWake;
}
