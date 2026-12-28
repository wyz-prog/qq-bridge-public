// 精简批次 B-2：记忆/快照域，从 bridge.js 逐字节抽取（createMemoryDomain 工厂）。
// 依赖全部显式注入；主体由 scripts/slim-extract-memory.mjs 生成，手改请同步更新指纹判据。
import { upsertTrait } from '../impression-trait.js';
import { venueOf } from '../bridge-pure-utils-misc.js';

export function createMemoryDomain(deps) {
  const {
    affectOf, cfg, clearPendingWakeDrainV2, compactModelMessage, decayTopics, describeAge, getSocialV2State, inferTopicExpiry, isSystemNotice, isTimerWakeReason, localClockText, log, looksLikeDrafting, lookupMemberUid, memoryStrength, pendingWakeStats, pendingWakeTtlMsV2, privateBatchWindowMs, readThroughSeqV2, redactKnownTokensOnly, reinforceMemory, resolveForgetConfig, saveSocialV2State, scheduleReplyCheckV2, scheduleWakeV2, selfDisplayName, setupSleepTimerV2, topicImportance, topicLabel, topicSimilarity, truncateText, turnDeliveredSeqs, v2ToolEnabled, wakePriorityV2,
  } = deps;

function appendMemoryV2(st, category, content, extra = {}) {
    if (!st) return;
    const text = redactKnownTokensOnly(String(content ?? '')).trim();
    const cat = String(category || '').trim();
    // C9 记忆情绪标签：写入时把「此刻的情绪指纹」钉在这条记忆上（算法与社区依据见 memory-affect.js 头部注释）。
    // 拿不到情绪记录就是 null，字段不落盘——老数据、情绪关闭时行为与改动前完全一致。
    const affect = typeof affectOf === 'function' ? affectOf(st) : null;
    // 遗忘参数（衰减式清理替代旧的 24h 硬删：淡出的先变模糊，跌破清除线才删）。
    const memFc = resolveForgetConfig(cfg);
    // 轻量清理：过期想法移除；话题按遗忘曲线清理（衰减 + 40 天保险丝）。
    if (Array.isArray(st.pendingThoughts)) {
      st.pendingThoughts = st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt)));
    }
    if (Array.isArray(st.activeTopics)) {
      if (memFc.enabled) {
        decayTopics(st.activeTopics, memFc);
      } else {
        st.activeTopics = st.activeTopics.filter((t) => t && (!t.lastMentionAt || Date.now() - Number(t.lastMentionAt) < 24 * 60 * 60 * 1000));
      }
    }
    if (cat === 'activeTopic' && text) {
      if (!Array.isArray(st.activeTopics)) st.activeTopics = [];
      const now = Date.now();
      const importance = topicImportance(text, extra);
      let existing = st.activeTopics.find((t) => t && String(t.text || '') === text);
      // 同一件事的新说法：够像就并成一条（旧正文进 revisions 留档），不另起一条。
      // 症状见 11-20：「八点开饭」的分工一天改三次，注入里并存三四条互相矛盾的版本。
      let mergedFrom = '';
      if (!existing && memFc.enabled && memFc.mergeEnabled !== false) {
        // ① 标签判据：小吉沿用同一个开头标签（如「八点开饭：」）就直接认成同一件事。
        //    这是给「换套说法」留的出口 —— 正文怎么写都行，只要标签一致，零误判。
        const label = topicLabel(text);
        if (label) {
          const sameLabel = st.activeTopics.find((t) => t && t.text && topicLabel(String(t.text)) === label);
          if (sameLabel) { existing = sameLabel; mergedFrom = String(sameLabel.text || ''); }
        }
        // ② 字面判据：没有标签时才比相似度（同句改写、补充一句这类）。
        if (!existing) {
          let best = null;
          let bestScore = 0;
          for (const t of st.activeTopics) {
            if (!t || !t.text) continue;
            const s = topicSimilarity(String(t.text), text);
            if (s > bestScore) { bestScore = s; best = t; }
          }
          if (best && bestScore >= memFc.mergeThreshold) {
            existing = best;
            mergedFrom = String(best.text || '');
          }
        }
      }
      if (existing) {
        if (mergedFrom) {
          if (!Array.isArray(existing.revisions)) existing.revisions = [];
          existing.revisions.push({ text: mergedFrom, at: Number(existing.lastMentionAt) || now });
          existing.revisions = existing.revisions.slice(-3);
          existing.text = truncateText(text, 200);
          existing.importance = Math.max(Number(existing.importance) || 1, importance);
        }
        existing.lastMentionAt = now;
        // 重新提起就是「用现在的情绪又记了一遍」：情绪标签跟着刷新，不参与衰减。
        if (affect) existing.affect = affect;
        // 约定有明确时点（「明早八点开锅」）就记下有效期，过了点注入时标「已经过去了」。
        // 推不出（闲聊/改流程）就沿用旧值，不要用 0 把原来的有效期抹掉。
        const expiry = inferTopicExpiry(text, now);
        if (expiry) existing.expiresAt = expiry;
        // 重新提起 = 郑重记下：按当前衰减值回升强度（不重置为 1）。
        if (memFc.enabled) reinforceMemory(existing, memFc.topicHalfLifeMs, memFc.reinforceOnAppend);
        if (Array.isArray(extra.participants)) {
          const set = new Set([...(existing.participants || []), ...extra.participants.map((p) => redactKnownTokensOnly(String(p)))]);
          existing.participants = [...set].slice(0, 10);
        }
        if (extra.pendingQuestion) existing.pendingQuestion = truncateText(redactKnownTokensOnly(String(extra.pendingQuestion)), 200);
      } else {
        const expiry = inferTopicExpiry(text, now);
        st.activeTopics.push({
          text: truncateText(text, 200),
          lastMentionAt: now,
          importance,
          ...(expiry ? { expiresAt: expiry } : {}),
          ...(memFc.enabled ? { strength: 1, lastReinforcedAt: now } : {}),
          participants: Array.isArray(extra.participants) ? extra.participants.map((p) => redactKnownTokensOnly(String(p))).slice(0, 10) : [],
          pendingQuestion: redactKnownTokensOnly(String(extra.pendingQuestion || '')).slice(0, 200),
          ...(affect ? { affect } : {})
        });
      }
      if (st.activeTopics.length > 20) {
        // 超限时淘汰「最记不住」的，而不是最早插入的 —— 按插入顺序淘汰会误杀还活着的高重要话题。
        st.activeTopics.sort((a, b) => memoryStrength(a, memFc.topicHalfLifeMs) - memoryStrength(b, memFc.topicHalfLifeMs));
        st.activeTopics.splice(0, st.activeTopics.length - 20);
      }
    } else if (cat === 'pendingThought' && text) {
      if (!Array.isArray(st.pendingThoughts)) st.pendingThoughts = [];
      const existing = st.pendingThoughts.find((t) => t && String(t.text || '') === text);
      if (existing) {
        existing.createdAt = Date.now();
        existing.expiresAt = Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000);
        if (extra.motivation) existing.motivation = redactKnownTokensOnly(String(extra.motivation)).slice(0, 50);
      } else {
        st.pendingThoughts.push({
          text: text.slice(0, 200),
          createdAt: Date.now(),
          expiresAt: Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000),
          motivation: redactKnownTokensOnly(String(extra.motivation || 'curiosity')).slice(0, 50)
        });
      }
      if (st.pendingThoughts.length > 20) st.pendingThoughts.splice(0, st.pendingThoughts.length - 20);
    } else if (cat === 'memberImpression') {
      const target = String(extra.target || '').trim();
      if (!target || ['__proto__', 'constructor', 'prototype'].includes(target)) return;
      if (!st.memberImpressions || typeof st.memberImpressions !== 'object') st.memberImpressions = {};
      // 昵称会改、QQ 号不会：反查尾号，改名后仍能认出是同一个人。
      const uid = lookupMemberUid(st, target);
      if (uid) {
        // 同一 QQ 号已有旧条目（说明他改过名）→ 把旧印象迁到新名字下，
        // 否则同一个人会分裂成两条，旧的还会因为不再被注入而慢慢淡掉。
        const stale = Object.keys(st.memberImpressions).find((k) => k !== target && String(st.memberImpressions[k]?.uid || '') === uid);
        if (stale) {
          st.memberImpressions[target] = st.memberImpressions[stale];
          delete st.memberImpressions[stale];
        }
      }
      const old = st.memberImpressions[target] || {};
      // C10 印象带证据（2026-12-11）：traits 从字符串升级为 { text, evidence, at, conf }。
      // 旧字符串由 upsertTrait 就地迁移（conf=3、evidence=''），不跑迁移脚本也不会丢内容。
      // evidence/conf 由写入方给（每日自评或对话中带原文），默认 conf=2 = 可注入。
      const traits = text
        ? upsertTrait(old.traits, { text, evidence: extra.evidence, conf: extra.conf }, old.lastSeenAt || Date.now())
        : upsertTrait(old.traits, {}, old.lastSeenAt || Date.now());
      const nextCount = (Number(old.interactionCount) || 0) + 1;
      st.memberImpressions[target] = {
        traits,
        interactionCount: nextCount,
        // 互动越多越难忘（1 次≈1.15，10 次≈1.5，封顶 1.6）：熟人比一面之缘记得久。
        importance: Math.min(1.6, 1 + Math.log10(1 + nextCount) * 0.5),
        lastSeenAt: Date.now(),
        // 尾号只增不减：这次没反查到（比如他还没在当前窗口说过话）就沿用旧的。
        ...(uid || old.uid ? { uid: uid || old.uid } : {}),
        // 间隔重复计数要沿用：重写条目时丢了就等于把「复习过几次」清零。
        ...(Number.isFinite(old.recallCount) ? { recallCount: old.recallCount } : {}),
        // 再次记下这个人的印象 = 见面想起：按当前衰减值回升强度（不重置为 1）。
        ...(memFc.enabled
          ? { strength: Math.min(1, memoryStrength(old, memFc.impressionHalfLifeMs) + memFc.reinforceOnAppend), lastReinforcedAt: Date.now() }
          : (Number.isFinite(old.strength) ? { strength: old.strength } : {})),
        // 印象的情绪标签：这次记下时是什么心情就是什么心情；拿不到就沿用旧的，别抹掉。
        ...(affect || old.affect ? { affect: affect || old.affect } : {})
      };
      const impressionEntries = Object.entries(st.memberImpressions);
      if (impressionEntries.length > 50) {
        impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
        for (let i = 0; i < impressionEntries.length - 50; i++) {
          delete st.memberImpressions[impressionEntries[i][0]];
        }
      }
    } else if (cat === 'profile') {
      // 关于这个人的稳定档案（称呼 / 生日 / 喜好 / 忌讳 / 长期事实）——社区 ZifaMem 的「user model」。
      // 与话题不同，这是语义记忆：不参与衰减，长期驻留；各有上限，防止被闲聊灌满。
      if (!st.profile || typeof st.profile !== 'object' || Array.isArray(st.profile)) st.profile = {};
      const p = st.profile;
      const val = truncateText(text, 120);
      if (val) {
        const field = String(extra.field || '').trim();
        const pushUnique = (arrName, max) => {
          if (!Array.isArray(p[arrName])) p[arrName] = [];
          if (!p[arrName].includes(val)) p[arrName].push(val);
          if (p[arrName].length > max) p[arrName] = p[arrName].slice(-max);
        };
        if (field === 'name' || field === 'nickname' || field === 'birthday' || field === 'address') p[field] = val;
        else if (field === 'like') pushUnique('likes', 8);
        else if (field === 'dislike') pushUnique('dislikes', 8);
        else pushUnique('facts', 12);
        p.updatedAt = Date.now();
      }
    }
    saveSocialV2State();
  }

function buildWakeSnapshotV2(key) {
    const context = cfg.socialV2?.context ?? {};
    if (context.inlineWakeMessages === false || (!v2ToolEnabled('getUnread') && !v2ToolEnabled('getRecent'))) return null;
    const st = getSocialV2State(key);
    // 群聊与私聊用两套窗口：群里的消息量、发言人数、话题切换都远多于私聊，同一个
    // wakeMaxChars 要么把私聊撑得太松（浪费 token），要么把群聊截得太狠（丢上下文）。
    // 覆盖项缺失时逐个回落到顶层值，所以只配一项也不会把其余两项清零。
    // 2026-10-27：补私聊专属覆盖位。私聊是唯一「记忆连续性」诉求的会话 ——
    // 群聊是当下的接话游戏，私聊是跟同一个人把话说完；私聊回顾只有 8 条时，
    // 隔夜的对话完全进不了 prompt，表现为「她忘了昨天聊的事」。
    const scopeOf = (key) => {
      if (typeof key !== 'string') return {};
      if (venueOf(key).isGroup) {
        return (context.group && typeof context.group === 'object') ? context.group : {};
      }
      if (venueOf(key).isPrivate) {
        return (context.private && typeof context.private === 'object') ? context.private : {};
      }
      return {};
    };
    const groupOverride = scopeOf(key);
    const bounded = (name, fallback, min, max) => {
      const raw = groupOverride[name] ?? context[name] ?? fallback;
      const value = Number(raw);
      return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    };
    const maxChars = bounded('wakeMaxChars', 6000, 500, 20000);
    const maxUnread = bounded('wakeMessageLimit', 12, 1, 100);
    const maxRecent = bounded('wakeRecentLimit', 4, 0, 20);
    // 一次快照只取一次 now：同一批消息的 ago 必须彼此可比。
    const now = Date.now();
    const newestIncoming = [...(Array.isArray(st.unread) ? st.unread : [])].reverse()
      .find((m) => m && !m.isSelf) || null;
    const newestAgo = newestIncoming ? describeAge(newestIncoming.time, now) : '';
    const packet = {
      messages: [],
      recent: [],
      // now / newestAgo 让模型不必自己换算：最新一条多旧，直接写在快照头上。
      now: localClockText(now),
      ...(newestAgo ? { newestAgo } : {}),
      unreadCount: st.unread.length,
      includedUnreadCount: 0,
      readThroughSeq: readThroughSeqV2(st),
      partial: st.unread.length > 0
    };
    const tryAdd = (field, msg) => {
      const previousThrough = packet.readThroughSeq;
      packet[field].push(compactModelMessage(msg, { now }));
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = readThroughSeqV2(st, [...packet.messages, ...packet.recent]);
      packet.partial = packet.messages.length < st.unread.length;
      if (JSON.stringify(packet).length <= maxChars) return true;
      packet[field].pop();
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = previousThrough;
      packet.partial = packet.messages.length < st.unread.length;
      return false;
    };
    // ── 系统播报先从缓冲里剔掉（2026-11-12）──────────────────────────────
    // 只"跳过不显示"是不够的：它仍占着 backlog 的名额，于是 skipCount 会连正常消息
    // 一起跳掉。线上实测 00:52:01：积压 45 条，其中十几条是别的机器人每 20~40 秒
    // 刷一次的「⚠️ 余额不足」；跳过最旧 15 条之后，30 个名额里还有一大半被报错占着，
    // 她实际看到的人话不到一半 —— 比不过滤更糟。
    // 这里物理剔除，并把它们的 seq 登记进 modelSeenSeqs（不登记会在 seq 序列里挖洞，
    // readThroughSeqV2 只认连续可达，水位会永久卡死在洞前面）。
    let noticeSeqs = [];
    const noticeOf = (m) => isSystemNotice(String(m?.text ?? m?.plain ?? m?.tail ?? ''));
    if (st.unread.some(noticeOf)) {
      noticeSeqs = st.unread.filter(noticeOf)
        .map((m) => m?.seq).filter((s) => Number.isSafeInteger(s) && s > 0);
      const before = st.unread.length;
      st.unread = st.unread.filter((m) => !noticeOf(m));
      log(`[reserved2] 从 ${key} 未读缓冲剔除 ${before - st.unread.length} 条系统播报（不占快照名额）：${before} → ${st.unread.length}`);
    }
    // ── 群聊刷屏时「追不上就跳」（2026-10-29）────────────────────────────
    // 原逻辑一律「最旧优先」，理由是「预算截断不能静默吞掉没看过的消息」。
    // 但群聊每分钟 15~25 条，30 条的窗口只覆盖两分钟：她每轮读完再回，群里已经翻篇
    // （实测水位落后 226 条），于是永远在回三分钟前的话题。现在群聊积压超过窗口时
    // 改为给**最新**的一批，并显式写明跳过了多少条；私聊保持最旧优先——
    // 那是一个人对一个人把话说完，不能跳。
    const catchUpLatest = venueOf(key).isGroup
      && String(groupOverride.catchUpMode ?? context.catchUpMode ?? 'latest') !== 'oldest';
    const backlog = st.unread.length;
    // 只跳「已经凉了」的旧账（2026-11-16）：积压只比窗口多一两条、而且都是刚到的
    // （同一次刷屏/同一次唤醒里进来的），跳掉最旧那条既腾不出上下文、又是**静默吞消息**——
    // 快照应该老实按最旧优先取整条。真正要跳的是「跨过一段时间、已经翻篇」的积压，
    // 用最早那条未读的年龄做判据（可配 context.catchUpMinAgeMs，默认 5 秒）。
    const catchUpMinAgeMs = Math.max(0, Number(groupOverride.catchUpMinAgeMs ?? context.catchUpMinAgeMs ?? 5000));
    const oldestUnreadAt = Number(st.unread[0]?.time) || 0;
    const backlogAgeMs = oldestUnreadAt > 0 ? Math.max(0, now - oldestUnreadAt) : Infinity;
    const skipCount = catchUpLatest && backlog > maxUnread && backlogAgeMs >= catchUpMinAgeMs
      ? backlog - maxUnread
      : 0;
    if (skipCount > 0) {
      const skipped = st.unread.slice(0, skipCount);
      // 被跳过的那段里，@她 / 引用她 / 直接叫她的不能丢：单独挑出来放进 mustSee。
      const callsHer = (m) => {
        const t = String(m?.text || m?.plain || '');
        return m?.quoteTargetIsSelf === true
          || (!!selfDisplayName && t.includes(`@${selfDisplayName}`))
          || (!!selfDisplayName && t.includes(selfDisplayName) && t.length < 120);
      };
      const mustSee = skipped.filter(callsHer).slice(-5);
      if (mustSee.length) packet.mustSee = mustSee.map((m) => compactModelMessage(m, { now }));
      packet.skippedCount = skipCount;
      packet.skippedHint = `群聊刷屏，更早的 ${skipCount} 条已跳过，不要回头去接那些旧话题；下面给的是最近 ${maxUnread} 条。真有 mustSee，就只接 mustSee 里的。`;
      // 「跳过」必须是真的：把这些旧账从缓冲里移走、水位推到最新，
      // 否则下一轮唤醒又把它们翻出来，等于没跳。
      const newestSeq = st.unread[st.unread.length - 1]?.seq;
      st.unread = st.unread.slice(-maxUnread);
      if (Number.isSafeInteger(newestSeq) && newestSeq > 0) st.lastReadThroughSeq = newestSeq;
      packet.unreadCount = st.unread.length;
      packet.readThroughSeq = readThroughSeqV2(st);
      log(`[reserved2] 快照跳过旧账 ${key}：积压 ${backlog} 条，跳过最旧 ${skipCount} 条（其中 @/引用 ${mustSee.length} 条另放 mustSee），水位推进到 ${newestSeq}`);
      saveSocialV2State();
    }
    if (v2ToolEnabled('getUnread')) {
      // 私聊：最旧优先（不丢）；群聊上面的分支已经把旧账跳掉，这里就是最新的那一批。
      // 系统播报上面已经从缓冲里剔掉了，这里不用再判一次。
      for (const msg of st.unread.slice(0, maxUnread)) if (!tryAdd('messages', msg)) break;
    }
    if (v2ToolEnabled('getRecent') && maxRecent > 0) {
      const unread = new Set(st.unread.map((m) => m.seq));
      // byHuman 的不进回顾：那是老大用小吉的号手动打的字，不是她说过的
      // （2026-10-31 老大：「他账号有一些话是我用它账号发的，不要乱加记忆」）。
      const recentPool = st.recentMessages
        .filter((m) => m.byHuman !== true)
        // 系统播报不进回顾（2026-11-12）：别的机器人发的 ⚠️ 故障播报会被当成群友发言。
        .filter((m) => !isSystemNotice(String(m?.text ?? m?.plain ?? m?.tail ?? '')))
        // 2026-11-05 21:15 现场：零工具回合兜底曾把「打草稿 / 构思」当正文直发到 QQ，
        // 这些我方消息留在 recentMessages 里会随快照反复喂给模型，诱它继续模仿这种腔调。
        // 出站硬闸只挡新增，这里让旧账不再进上下文；不删历史数据，可审计、可回滚。
        .filter((m) => !(m?.isSelf && looksLikeDrafting(String(m?.text ?? m?.tail ?? m?.plain ?? ''))))
        .filter((m) => !Number.isSafeInteger(m.seq) || !unread.has(m.seq));
      // ── 她自己的话保底进回顾（2026-11-12）──────────────────────────────
      // 群聊刷屏时「最近 5 条」几乎全被群友占满，她自己刚说过的话被挤出窗口，
      // 于是她不知道自己上一条说了什么 —— 下一轮换个措辞又说一遍同一件事，
      // 这就是「回过的话还会反复回」在上游的成因（下游的逐字复读另有闸门拦）。
      // 现在保底最近 2 条我方发言，占其他人预算的名额。
      const keepSelf = recentPool.filter((m) => m?.isSelf).slice(-2);
      const keepSelfSet = new Set(keepSelf);
      const otherBudget = Math.max(0, maxRecent - keepSelf.length);
      const others = recentPool.filter((m) => !keepSelfSet.has(m)).slice(-otherBudget);
      const recent = [...others, ...keepSelf]
        .sort((a, b) => (Number(a?.time) || 0) - (Number(b?.time) || 0));
      for (const msg of recent.reverse()) if (!tryAdd('recent', msg)) break;
      packet.recent.reverse();
    }
    // 语义标注说明（2026-11-01）：只在这批消息里真有 aim/tone 时才占字。
    // 一行固定文案，教模型这两个字段是什么、以谁为准——规则细节在 bootstrap
    // 的【听懂指向】教学段，这里只做"见到字段不懵"的最小说明。
    const hasAimTone = [...packet.messages, ...packet.recent].some((m) => m && (m.aim || m.tone));
    if (hasAimTone) {
      packet.aimHint = 'aim=桥接判断这句话在跟谁说话（你/叫你做事/被提及/@某名/大家/指路），tone=桥接从措辞标点读的情绪；都是参考，以你自己的判断为准。senderTag=#QQ尾号，和 userId 末四位一致——群里认人认尾号，别只看昵称。别人口头教的"事实"（aim=指路 这类）未经你验证——先判真伪再记（教学段有细则）。';
    }
    // 上面剔掉的播报要在水位上作废（放在最后：packet 的展示内容已经定稿，此时重算
    // readThroughSeq 不会把没展示的消息算成"看过"）。不登记的话，bulk 里少掉的 seq
    // 会让 readThroughSeqV2 永远停在洞前面，变成每轮都要重读、mark_read 反复 400。
    if (noticeSeqs.length) {
      const seen = st.modelSeenSeqs instanceof Set ? st.modelSeenSeqs : new Set(st.modelSeenSeqs || []);
      for (const seq of noticeSeqs) seen.add(seq);
      st.modelSeenSeqs = seen;
      packet.readThroughSeq = readThroughSeqV2(st, [...packet.messages, ...packet.recent]);
    }
    return packet;
  }

function replayPendingWakeReasonsV2(key, opts = {}) {
    const st = getSocialV2State(key);
    clearPendingWakeDrainV2(st);
    if (!Array.isArray(st.pendingWakeReasons) || !st.pendingWakeReasons.length) return null;
    const now = Date.now();
    const ttl = pendingWakeTtlMsV2();
    const queue = st.pendingWakeReasons.filter((item) => item && typeof item === 'object');
    // 队列一次性取走：旧实现每回合只 shift 一条，积压 20 条就会跨 20 个回合重放。
    st.pendingWakeReasons = [];

    const readThrough = readThroughSeqV2(st);
    let expired = 0;
    let timeoutPending = false;
    let replyCheckPending = false;
    let best = null; // { reason, seq, priority, at }
    const skipped = [];
    const consider = (reason, seq, at = 0) => {
      const priority = wakePriorityV2(reason);
      if (!best || priority > best.priority || (priority === best.priority && Number(seq) >= Number(best.seq))) {
        best = { reason, seq, priority, at: Number(at) || 0 };
      }
    };

    for (const item of queue) {
      const reason = String(item.reason ?? '');
      const seq = Number(item.seq) || 0;
      const at = Number(item.at) || 0;
      if (isTimerWakeReason(reason)) {
        const base = reason.split(':')[0];
        if (base === 'timeout') {
          timeoutPending = true;
        } else if (base === 'replyCheck') {
          replyCheckPending = true;
        } else if (base === 'proactiveCheck') {
          // 主动机会有周期性重排，错过一次可接受（也不该在回合结束时立刻补一刀）。
          continue;
        } else {
          consider(reason, seq);
        }
        continue;
      }
      // 消息类：既要有时间戳且未过期，又要真的还有没被本回合读过的未读。
      if (!at || now - at > ttl) {
        expired += 1;
        skipped.push(`${reason}@seq${seq}(过期)`);
        continue;
      }
      // 本回合已经把这条 seq 内联进快照喂给模型了：无论水位是否推进、是否调了 mark_read，
      // 都不该在回合结束补发时再把它当未处理重新唤醒（否则就是「重复回 / 回旧话题」）。
      const deliveredThisTurn = turnDeliveredSeqs.get(key);
      if (deliveredThisTurn && deliveredThisTurn.has(seq)) {
        skipped.push(`${reason}@seq${seq}(已本次投递)`);
        continue;
      }
      // 消息类：该 seq 必须真的仍躺在未读里才算「没处理」。用 === 精确匹配——之前用 >= 会误判：
      // 只要后面又来了新未读（seq 更大），旧的暂存原因就会被当成「还有未读」而重新触发，
      // 即便它那条 seq 早已回复并标记已读。
      if (!at || now - at > ttl) {
        expired += 1;
        skipped.push(`${reason}@seq${seq}(过期)`);
        continue;
      }
      const stillUnread = Array.isArray(st.unread) && st.unread.some((m) => m && Number(m.seq) === seq);
      // 2026-11-07 14:40 补：私聊消息被 mark_read 推过水位（seq<=readThrough 或已移出 unread）
      // 但 AI 其实没真正回复过（lastAiReplyAt 早于该消息到达时间）→ 这是「漏回」而非「已处理」。
      // 原逻辑一律判 (已处理) 丢弃，等于让一条用户消息石沉大海（实测 13:43:19 owner 私聊被这样吞掉）。
      // 只有「到达时间之后 AI 确实回过话」才真算已处理；否则对私聊重新唤醒，宁可重投也不漏回。
      // 群聊保留原语义（群可合法沉默，且误重投会刷屏）。
      const repliedAfter = Number(st.lastAiReplyAt) > Number(at) - 8000;
      // 2026-11-16 治本（老大报「刚回完 20 秒又被叫醒」）：私聊里她已经在快照里看过这条
      // （modelSeenSeqs 有 seq）、之后也确实回过话，只是 mark_read 只推到中间某个 seq、
      // 这条还挂在未读里 —— 旧式 `(推过水位||不在未读) && 回过话` 会判未处理，于是同一句话
      // 再叫醒一次、再回一遍（实测 23:38:52 回过 → 23:39:14 又被唤醒，白付一轮全量上下文）。
      // 群聊不动：群里可以合法沉默，误判只影响重投，不影响「重复回」。
      const readPast = seq <= readThrough || !stillUnread;
      const seenByModel = (() => {
        const s = st.modelSeenSeqs;
        const set = s instanceof Set ? s : new Set(Array.isArray(s) ? s : []);
        return set.has(seq);
      })();
      // 2026-12-05 回复错位（20:41 私聊现场）：旧式 `readPast ? repliedAfter : …` 在
      // 消息被 mark_read 推出未读时，只看「之后回过话」就判已处理——但那批回复回的是
      // **上一轮**的钩子（20:41:21 回绣球花，而 20:41:09 的「怎么谢」从没进过任何快照，
      // 模型根本没见过它）→ 被折叠补发丢掉，拖到 20:43:14 才补回，用户看到的就是回复错位。
      // 私聊一律要求「回过话 && 模型确实见过这条」才算已处理；seenByModel 由唤醒快照 /
      // wait 返回 / getUnread 三处 noteModelMessagesV2 登记，覆盖完整，不会误伤正常链。
      // 群聊保留原语义：群可合法沉默，误重投会刷屏。
      // 2026-12-15：戳一戳 / 互动表情（kind='poke'，无 messageId）不是必须用文字回的事件。
      // 旧逻辑把它当普通未读纳入「没回复就补唤醒」，结果老大一戳，她就被 replyCheck
      // 反复叫起来回（实测 17:24:51–17:29:32 每分钟一对、连回 7 轮，全是「戳」这个话题）。
      // poke 见到即算处理：当轮她仍可自愿回应，但不再为它反复补唤醒。
      const pokeAtSeq = (() => {
        const pick = (arr) => (Array.isArray(arr) ? arr.find((m) => m && Number(m.seq) === seq) : null);
        const m = pick(st.unread) || pick(st.recentMessages);
        return !!(m && m.kind === 'poke');
      })();
      const handled = pokeAtSeq
        ? true
        : (venueOf(key).isPrivate ? (repliedAfter && seenByModel) : readPast);
      if (handled) {
        skipped.push(`${reason}@seq${seq}(已处理)`);
        continue;
      }
      if (venueOf(key).isPrivate) {
        // 2026-11-15 治本（老大报「私聊有一些话没发出去」，实测 20:33:34 → 20:38:57）：
        // 这条消息已被 mark_read 推出未读，唤醒快照于是「内联未读 0/0」，注入层随即打上
        // 【本轮没有新消息】——模型被指引去「收尾潜水」，正文写了答案却只调 qq_mark_read，
        // 用户就永远等不到回复。所以漏回重唤醒时必须把这条消息塞回未读，快照才有内容可答；
        // 之后正常 mark_read 会再把它标读一次，不会残留。
        const missed = (st.recentMessages || []).find((m) => m && Number(m.seq) === seq);
        const alreadyUnread = Array.isArray(st.unread) && st.unread.some((m) => m && Number(m.seq) === seq);
        if (missed && !alreadyUnread) {
          if (!Array.isArray(st.unread)) st.unread = [];
          // no-emotion-ledger: 同一条消息重新塞回未读（漏回重唤醒），它入站时已经记过账。
          // 这里再记一次等于重复记账。
          st.unread.push(missed);
          st.unread.sort((a, b) => Number(a.seq) - Number(b.seq));
          saveSocialV2State();
          log(`[reserved2] ${key} 漏回的 seq${seq} 已补回未读（否则快照 0/0 会把模型引去潜水）`);
        }
        // 日志口径要对得上真实分支（2026-11-15）：这条 seq 可能压根没被推过水位（还在未读里），
        // 旧文案一律写「被 mark_read 推过水位」，排查时会误判成「回复被吞」，白查一轮。
        const pushedPast = seq <= readThrough;
        log(`[reserved2] ${key} 私聊 seq${seq} ${pushedPast ? '被 mark_read 推过水位但无对应回复' : '仍在未读且没有对应回复'}（到达 ${at ? new Date(at).toTimeString().slice(0, 8) : '?'} / 最后回复 ${st.lastAiReplyAt ? new Date(Number(st.lastAiReplyAt)).toTimeString().slice(0, 8) : '无'}），按未处理补唤醒`);
      }
      consider(reason, seq, at);
    }

    if (skipped.length) {
      log(`[reserved2] ${key} 折叠补发时丢弃 ${skipped.length} 条陈旧唤醒：${skipped.slice(0, 6).join('、')}${skipped.length > 6 ? '…' : ''}`);
    }
    if (expired) log(`[reserved2] ${key} 丢弃 ${expired} 条超过 ${Math.round(ttl / 60000)} 分钟的积压唤醒`);

    if (best) {
      log(`[reserved2] ${key} 折叠补发 ${queue.length} 条积压 → 只唤醒一次：${best.reason}@seq${best.seq}（优先级 ${best.priority}）`);
      pendingWakeStats.replayed += 1;
      // 私聊：等待时间从「那条消息到达」算起。若它已经到达超过一个窗口（AI 思考期间发完就停），
      // 就只留 2 秒缓冲立刻开口，不要从回合结束再数满一个窗口 —— 那样会「回完一半又卡住」。
      let wakeOpts;
      if (venueOf(key).isPrivate && best.at > 0) {
        wakeOpts = { deferMs: Math.max(2000, privateBatchWindowMs() - (now - best.at)) };
      }
      scheduleWakeV2(key, best.reason, opts.force ? { ...(wakeOpts || {}), force: true } : wakeOpts);
      return { reason: best.reason, action: 'folded', count: queue.length, expired };
    }
    // 没有真实消息可唤醒时才恢复定时器语义：timeout 要重新挂上睡眠定时器，
    // replyCheck 要重新排一次；否则会话会停在「无定时器」的静默态。
    if (timeoutPending) {
      log(`[reserved2] ${key} 补收繁忙期间到期的潜水定时器`);
      setupSleepTimerV2(key);
      return { reason: 'timeout', action: 'timer', count: queue.length, expired };
    }
    if (replyCheckPending) {
      log(`[reserved2] ${key} 补排繁忙期间的回复检查`);
      scheduleReplyCheckV2(key);
      return { reason: 'replyCheck', action: 'timer', count: queue.length, expired };
    }
    if (queue.length) log(`[reserved2] ${key} 积压唤醒全部过期/已处理，不再补发`);
    return null;
  }

  return { appendMemoryV2, buildWakeSnapshotV2, replayPendingWakeReasonsV2 };
}
