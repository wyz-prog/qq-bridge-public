import crypto from 'node:crypto';
import { venueOf } from '../bridge-pure-utils-misc.js';
// 精简批次 B-3：视频/社交域，从 bridge.js 逐字节抽取（createSocialMediaDomain 工厂）。
// 依赖全部显式注入；主体由 scripts/slim-extract-memory.mjs 生成，手改请同步更新指纹判据。
export function createSocialMediaDomain(deps) {
  const {
    GENERATED_IMAGE_MAX_BYTES, STATE_DIR, VIDEO_GEN, affinityStore, buildModulatedLine, cfg, circleOf, detectIntent, detectTone, ensureGeneratedIndexLoaded, fs, generateSlideshowGifV2, generatedImageStore, getSocialV2State, isOwnerPrivateKey, isSystemNotice, loadAgnesAccounts, log, markLaterUsed, modelMediaLimits, noteDayMessage, path, peerEmotionState, peopleEmotion, pruneGeneratedImages, readEmotion, resolveAffinityConfig, resolveAim, sanitizeForwardId, sanitizeMediaSummary, saveGeneratedIndex, saveSocialV2State, seenForwardIds, selfDisplayName, selfNickname, sleep, transcodeVideoToGif, truncateText, truncateTextTail, videoGenPending, videoGenTimes,
  } = deps;
  let lastMarkUsedAt = deps.lastMarkUsedAt;

async function generateVideoGifV2({ key, prompt, asyncMode = false }) {
    ensureGeneratedIndexLoaded();
    if (!VIDEO_GEN.enabled) {
      throw new Error('视频模式动图已在配置里关闭（socialV2.media.videoGen.enabled=false）；改用连拍模式（不传 mode）画一张');
    }
    const text = String(prompt ?? '').trim();
    if (!text) throw new Error('prompt 不能为空');

    // 配额：10 分钟最多 2 条。不是抠门，是防止在群里被连点 5 次、每次 5 分钟。
    // 2026-11-15 修：以前在下单**之前**就记账，上游 503 video_queue_full 失败也算一条，
    // 于是第二次尝试先被自己的限频挡住，报「10 分钟最多 2 条」，把「队列满」的真因盖掉了。
    // 现在只记「真排上队」的；在飞的那条用 pending 计数，避免并发穿透（失败不占额度）。
    const nowV = Date.now();
    const recentV = (videoGenTimes.get(key) || []).filter((t) => nowV - t < 600000);
    const pendingV = videoGenPending.get(key) || 0;
    if (recentV.length + pendingV >= 2) throw new Error('视频动图 10 分钟最多 2 条（每条要几分钟），过一会儿再来；急的话用连拍模式');
    videoGenPending.set(key, pendingV + 1);

    // slideshow 引擎：不烧积分、不依赖 Agnes 视频队列。配额同样记「真完成」的，失败释放名额。
    if (VIDEO_GEN.engine === 'slideshow') {
      try {
        const result = await generateSlideshowGifV2({ key, prompt });
        recentV.push(nowV);
        return result;
      } finally {
        const left = (videoGenPending.get(key) || 1) - 1;
        if (left > 0) videoGenPending.set(key, left); else videoGenPending.delete(key);
      }
    }

    const accounts = loadAgnesAccounts();
    const account = accounts[Math.floor(Math.random() * accounts.length)];
    const endpoint = account.endpoint.replace(/\/+$/, '');
    const auth = { authorization: `Bearer ${account.key}` };
    const started = Date.now();

    // ① 下单。503 video_queue_full / 429 是可重试状态。
    // 2026-11-15 改：原来是「4 次、退避 6/12/18s」共 36 秒，上游一拥堵就必然失败，
    // AI 只能回一句「视频通道满了」。现在按**时间窗口**重试（默认 3 分钟，queueWaitMs 可配），
    // 退避 6/12/24/30s 封顶；窗口从整条链路总预算里扣（轮询 deadline 用 started 起算），
    // 所以最大等待时长不变，只是把「排队」这段从 36 秒扩到最长 3 分钟。
    let taskId = null;
    let lastErr = '';
    let attempt = 0;
    try {
      // 同步模式最多排 3 分钟（剩下的留给生成）；异步模式可用满 queueWaitMs（默认 10 分钟）。
      const queueBudget = asyncMode ? VIDEO_GEN.queueWaitMs : Math.min(VIDEO_GEN.queueWaitMs, 180000);
      const queueDeadline = started + queueBudget;
      while (!taskId && Date.now() < queueDeadline) {
        attempt += 1;
        let resp = null;
        let data = null;
        try {
          resp = await fetch(`${endpoint}/videos`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify({ model: VIDEO_GEN.model, mode: 'text', prompt: text.slice(0, 800) }),
            signal: AbortSignal.timeout(120000)
          });
          data = await resp.json().catch(() => null);
        } catch (error) {
          lastErr = `下单请求失败：${error?.message ?? error}`;
        }
        if (resp?.ok) {
          taskId = data?.task_id || data?.id || data?.video_id || null;
          if (!taskId) { lastErr = '接口没返回任务 ID'; break; }
          break;
        }
        if (resp) {
          const code = data?.code || data?.error?.code || '';
          lastErr = `HTTP ${resp.status}${code ? ` ${code}` : ''}${data?.message ? `：${String(data.message).slice(0, 120)}` : ''}`;
          // 只有 503（队列满）/ 429（限流）值得等，其余状态码重试也不会变。
          if (resp.status !== 503 && resp.status !== 429) throw new Error(`视频接口拒绝：${lastErr}`);
        }
        // 退避 6/12/24/30s，封顶 30s；剩余窗口不够等下一次就不再空等。
        const wait = Math.min(30000, 6000 * attempt);
        if (Date.now() + wait > queueDeadline) break;
        log(`[video-gen] ${key} 第 ${attempt} 次没排上（${lastErr}），${Math.round(wait / 1000)}s 后重试`);
        await sleep(wait);
      }
    } finally {
      // 无论成败都释放「在飞」名额；只有真排上队的才写额度（见下面 recentV.push）。
      const left = (videoGenPending.get(key) || 1) - 1;
      if (left > 0) videoGenPending.set(key, left); else videoGenPending.delete(key);
    }
    if (!taskId) {
      const waited = Math.round((Date.now() - started) / 1000);
      throw new Error(`视频任务没排上：上游队列满，已重试 ${attempt} 次、共等 ${waited} 秒（${lastErr}）。过几分钟再试；急的话用连拍模式`);
    }
    recentV.push(nowV);
    videoGenTimes.set(key, recentV);
    log(`[video-gen] ${key} 视频任务已排队 ${taskId}（${VIDEO_GEN.model}）`);

    // ② 轮询。任务已经在跑，就算超时也别撤单——下次调用同一个 prompt 还能命中缓存。
    // 预算从 started 起算（排队吃掉的从生成里扣）：MCP 侧 qq_generate_gif 的 timeoutMs=560s，
    // 这里不能自行延长总时长，否则工具先超时，用户只看到「请求超时」而不是真实结果。
    const deadline = asyncMode ? Date.now() + VIDEO_GEN.timeoutMs : started + VIDEO_GEN.timeoutMs;
    let url = null;
    let lastStatus = '';
    while (Date.now() < deadline) {
      await sleep(VIDEO_GEN.pollIntervalMs);
      let data = null;
      try {
        const resp = await fetch(`${endpoint}/videos/${encodeURIComponent(taskId)}`, { headers: auth, signal: AbortSignal.timeout(60000) });
        data = await resp.json().catch(() => null);
        if (!resp.ok) { lastStatus = `HTTP ${resp.status}`; continue; }
      } catch (error) {
        lastStatus = String(error?.message ?? error);
        continue;
      }
      const status = String(data?.status ?? '');
      lastStatus = status || lastStatus;
      if (status === 'completed' || status === 'succeeded') {
        url = data?.metadata?.url || data?.url || null;
        if (!url) throw new Error('视频状态是完成，但没给下载地址');
        break;
      }
      if (status === 'failed' || status === 'error') {
        throw new Error(`视频生成失败：${data?.error?.message ?? data?.message ?? '模型侧报错'}`);
      }
    }
    if (!url) throw new Error(`视频生成超时（等了 ${Math.round((Date.now() - started) / 1000)} 秒，最后状态 ${lastStatus || '未知'}）`);

    // ③ 取回 MP4。这条 URL 是 Agnes 接口自己返回的产物地址（COS），不是外部输入，
    //    所以直接 fetch；但仍限体积、并校验 ftyp 头，防止拿到一段 HTML 错误页。
    const dl = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!dl.ok) throw new Error(`下载生成视频失败：HTTP ${dl.status}`);
    const mp4 = Buffer.from(await dl.arrayBuffer());
    if (mp4.length < 1024 || mp4.toString('ascii', 4, 8) !== 'ftyp') {
      throw new Error(`下载到的不是有效 MP4（${mp4.length} 字节）`);
    }
    log(`[video-gen] ${key} 视频已下载 ${(mp4.length / 1024).toFixed(0)}KB，开始转 GIF`);

    // ④ MP4 → GIF（QQ 的 image 段会当动图自动循环播，video 段要点开）。
    const gif = await transcodeVideoToGif(mp4, {
      maxWidth: VIDEO_GEN.gifWidth,
      fps: VIDEO_GEN.gifFps,
      maxSeconds: VIDEO_GEN.maxSeconds,
      maxBytes: VIDEO_GEN.gifMaxBytes,
      ffmpegPath: modelMediaLimits.ffmpegPath
    });
    if (!gif.ok) throw new Error(`视频生成成功但转 GIF 失败：${gif.error}`);

    const imageId = 'gif-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(STATE_DIR, 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, imageId + '.gif');
    fs.writeFileSync(file, gif.buffer);
    if (fs.statSync(file).size > GENERATED_IMAGE_MAX_BYTES) throw new Error('动图超过 20MB 已丢弃，把动作写简单点再试');
    generatedImageStore.set(imageId, { key, file, prompt: text.slice(0, 200), createdAt: Date.now(), mode: 'video' });
    pruneGeneratedImages();
    saveGeneratedIndex();
    const seconds = Math.round((Date.now() - started) / 1000);
    log(`[video-gen] ${key} 视频动图完成 ${imageId}（${gif.note}，全程 ${seconds}s）`);
    return {
      imageId,
      mode: 'video',
      file,
      seconds,
      gif: gif.note,
      note: `这条是视频模型出的连续动作（不是连拍拼帧），已转成 GIF；全程用了 ${seconds} 秒。用 qq_send_image 发送。`
    };
  }

function appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media = [], userId = null, forwardIds = []) {
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    // 存储层的归一化**不能只留 kind/file/url/faceId**：reserved2 的图片/表情工具
    // （findMessageMedia → fetchOneBotImage / fetchMediaData）只从这里的产物取字段。
    // 丢了 emojiId/subType，fetchOneBotImage 的 isSticker 判定为假 ⇒ 市场/收藏表情会先走
    // 必然失败的 get_image、且 emoji_id 推出的 CDN 兜底整条失效（见 extractMediaFromSegments
    // 与「部分表情 20 秒超时」的根因）；丢了 summary，模型只看到「[图片1]」而不是「[表情:给你糖吃]」；
    // kind 被拍平还会让 mface（市场表情）被当成普通图片。
    const safeMedia = Array.isArray(media) ? media.map((m) => {
      // 2026-12-24：kind 以前被拍平成 face/sticker/image 三选一，视频被压成 image 之后
      // pickBestVideoMedia（只找 kind==='video'）永远找不到它 —— 这就是「QQ 里发的视频她看不了」
      // 的第二层。视频单独留 kind，并保留 fileSize 供抽帧时判断要不要先落盘。
      const kind = m?.kind === 'face'
        ? 'face'
        : (m?.kind === 'sticker' ? 'sticker' : (m?.kind === 'video' ? 'video' : 'image'));
      const item = { kind };
      if (m?.file) item.file = String(m.file);
      if (m?.url) item.url = String(m.url);
      if (m?.fileSize) item.fileSize = String(m.fileSize);
      if (m?.faceId) item.faceId = String(m.faceId);
      if (m?.emojiId) item.emojiId = String(m.emojiId);
      if (m?.summary) item.summary = sanitizeMediaSummary(m.summary);
      if (m?.subType) item.subType = String(m.subType);
      return item;
    }).filter((m) => (m.kind === 'face' ? !!m.faceId : !!(m.file || m.url || m.emojiId))) : [];
    const safeForwardIds = (Array.isArray(forwardIds) ? forwardIds : []).map(sanitizeForwardId).filter(Boolean);
    if (safeForwardIds.length) {
      let set = seenForwardIds.get(key);
      if (!set) {
        set = new Set();
        seenForwardIds.set(key, set);
      }
      for (const fid of safeForwardIds) set.add(fid);
      // 有界：最多保留 1000 个最近见过的 forward id
      if (set.size > 1000) {
        for (const old of set) {
          set.delete(old);
          if (set.size <= 1000) break;
        }
      }
    }
    // 语义标注（2026-11-01/11-02，message-aim.js）：aim/tone/intent 在入队时算好存进消息，
    // 之后快照/工具返回零成本复用。空值不存，保持老消息与存储结构不变。
    // 先算 aim 再算 intent：intent（他图什么）要看指向——说给别人听的话，猜她"想干嘛"没意义。
    const incomingText = String(textContent ?? plainContent ?? '');
    const aimTag = resolveAim(incomingText, {
      selfNames: [selfDisplayName, selfNickname].filter(Boolean),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      knownPeerNames: (() => {
        const names = [];
        for (let i = st.recentMessages.length - 1; i >= 0 && names.length < 30; i -= 1) {
          const m = st.recentMessages[i];
          if (!m || m.isSelf || !m.sender) continue;
          if (m.sender === selfDisplayName || m.sender === selfNickname) continue;
          names.push(String(m.sender));
        }
        return [...new Set(names)];
      })()
    });
    const intentTag = detectIntent(incomingText, { aim: aimTag })?.tag || '';
    // 对方情绪（2026-11-19）：本地算一次，msg 快照 + 情绪库事件共用，不重算。
    // 02:30 升级：余温融合（情绪有惯性，不被平静话瞬间抹掉）+ 人设/关系调制（判松/伤更狠）。
    const emotionReadSnapshot = (() => {
      try {
        const read = readEmotion(String(plainContent ?? textContent));
        if (!read) return null;
        const who = String(userId || sender || '');
        // 余温：把这条读数融进「对方情绪状态账」，得到当前主导情绪（可能是余温）。
        let residualLine = '';
        try {
          peerEmotionState.observe(who, read);
          residualLine = peerEmotionState.buildResidualLine(who, read);
        } catch { /* 余温失败不影响主链路 */ }
        // 关系上下文：圈层（认人不认窗口）+ 好感分（没打过账=null→照实）
        const circle = circleOf({ qq: who, ownerQQ: cfg.ownerQQ, ownerPrivateKey: isOwnerPrivateKey(key) });
        const acfgNow = resolveAffinityConfig(cfg);
        let affinityScore = null;
        if (acfgNow.enabled && who) {
          try { affinityScore = affinityStore.displayOf(key, who, acfgNow); } catch { /* 降级 */ }
        }
        // 调制后的注入行（人设底色 + 判松/伤更狠），替代原 summary；保留原读数给落账。
        let modulatedLine = '';
        try { modulatedLine = buildModulatedLine(read, { circle, affinityScore, owner: isOwner }); } catch { /* 降级 */ }
        return { ...read, peerCircle: circle, peerAffinity: affinityScore, modulatedLine, residualLine };
      } catch { return null; }
    })();
    // ── 系统播报不进上下文（2026-11-12）──────────────────────────────────
    // 群里别的机器人（或旧版桥）会把故障播报发到群里，例如：
    //   ⚠️ 额度用尽（Insufficient Balance…），已自动切到 hfapi / deepseek-v4.1-flash
    //   ⚠️ agent 处理出错：402: {"message":"余额不足：账户余额为 0…"}
    // 入站链路把它们当成「一尾」这个群友说的话收下来，于是快照和换本子尾巴里
    // 全是报错文本。她读到「余额不足 / agent 处理出错」会把它当正在聊的话题去接，
    // 说出来的话就前言不搭后语 —— 这是「群里说话没逻辑」的直接成因之一。
    // 只推进 lastUnreadSeq、不入队：水位不会卡住，但既不进未读、也不进回顾、更不会被抄进尾巴。
    // 判据见 src/system-notice.js（必须 ⚠️ 打头 **且** 含机器话术，不会误杀群友的正常提醒）。
    const noticeProbe = String(plainContent ?? textContent ?? '');
    if (isSystemNotice(noticeProbe)) {
      const skippedSeq = (st.lastUnreadSeq || 0) + 1;
      st.lastUnreadSeq = skippedSeq;
      log(`[reserved2] 丢弃系统播报 ${key}（seq${skippedSeq}，不入未读/不进快照/不进尾巴）：${noticeProbe.slice(0, 60)}`);
      return;
    }
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: messageId != null ? String(messageId) : null,
      sender,
      userId: userId != null ? String(userId) : null,
      // 群聊身份尾号（2026-11-01）：群友昵称爱互相模仿（好几个「大肥鱼」），
      // 模型只看昵称就混人。#尾号是 userId 末四位，跟消息里的 userId 一眼对上，
      // 让「谁说的/回谁」有硬依据。私聊一对一不需要。
      ...(venueOf(key).isGroup && userId != null && String(userId) !== ''
        ? { senderTag: `#${String(userId).slice(-4)}` }
        : {}),
      text: truncateText(String(textContent), 200),
      plain: truncateText(String(plainContent ?? textContent), 200),
      tail: truncateTextTail(String(plainContent ?? textContent), 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）` : '',
      isSelf: false,
      // 语义标注（见函数上方 aimTag/intentTag 的注释块）：空值不存，老消息结构不变。
      aim: aimTag || undefined,
      tone: detectTone(String(plainContent ?? textContent))?.tag || undefined,
      // 对方情绪状态（2026-11-19）：本地词表算结论，不塞原文进会话。存结构化对象供
      // prompt 注入与 LLM 兜底共用；读不出=undefined（跟 tone 一样空值不存）。
      emotionRead: emotionReadSnapshot || undefined,
      // intent（2026-11-02）：他图什么——挖坑/试探/讨要/找话，词表见 message-aim.js。
      // 跟 aim 一样只在有把握时才写；空 = 看不出动机，交给模型自己判（不当成"没有动机"）。
      intent: intentTag || undefined,
      media: safeMedia,
      hasMedia: safeMedia.length > 0,
      forwardIds: safeForwardIds,
      hasForward: safeForwardIds.length > 0,
      time: Date.now()
    };
    // 对方情绪落账（2026-11-19）：纯本地写入 event_log（type=peer_emotion），
    // 形成「谁易焦虑/谁爱发火」的长期印象，供她日后查询；不影响她自己的情绪账。
    if (emotionReadSnapshot) {
      peopleEmotion?.recordPeerEmotion?.(emotionReadSnapshot, {
        qq: userId != null && String(userId) !== '' ? String(userId) : '',
        name: String(sender || ''),
        conv: String(key || '')
      });
    }
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    // C8 自发时段：对方这句话有没有引用她独处时写下的产物（纯本地命中，不调模型）。
    // 只在真跑（delivery=silent）的行上回填；影子行不进分母，回填也没意义。
    try {
      const saidNow = String(plainContent ?? textContent ?? '');
      if (saidNow && Date.now() - lastMarkUsedAt > 60 * 1000) {
        lastMarkUsedAt = Date.now();
        markLaterUsed(STATE_DIR, { at: Date.now(), text: saidNow }, { cfg });
      }
    } catch { /* 回填失败不影响收消息 */ }
    // 2026-10-26 修：**新消息进来不再作废沉睡前观察**。
    // 原实现在这里清零，等于「热点群里观察永远存不下来」：群每 10 秒说一句，
    // 会话就会陷入 mark_read→400→wait→mark_read 的整夜空转（每轮都是全量上下文计费）。
    // 现在的语义：旁听不构成作废理由，只有**自己发言**（recordSentMessagesV2）才作废观察。
    // 「安静满窗口」那条路径本就按 lastIncomingAt 与 satisfiedAt 的时间戳比较，无需在此清零。
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    // 逐条落日档（2026-11-29）：记忆库只收每日摘要，群聊一天几千条只活在窗口里；
    // 这里给「睡前写日记 / 事后回溯」留一份全天原始记录（失败不影响主链路）。
    try { if (cfg.socialV2?.dayArchive?.enabled !== false) noteDayMessage(key, msg); } catch { /* 日档坏了不挡消息 */ }
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    // no-emotion-ledger: 记账由唯一活入口统一做 —— bridge-reserved2-inbound.js 在本函数
    // 返回之后立刻调 updateEmotionForMessage（L101 附近）。在这里再加一次就是双记。
    // ⚠️ 若有新通路绕过 handleReserved2Inbound 直接调本函数，必须自己补记账。
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    // 驻留回合计量：这次唤醒之后又进了多少条新消息。到阈值就允许收尾，
    // 免得刷屏群里「越回越多、永远收不下班」。只统计入站（这里与拍一拍两处）。
    if (st.wakeTurn && typeof st.wakeTurn === 'object') {
      st.wakeTurn.incoming = (Number(st.wakeTurn.incoming) || 0) + 1;
    }
    const lowerPlain = String(plainContent ?? textContent ?? '');
    for (const t of st.activeTopics || []) {
      if (!t || typeof t !== 'object') continue;
      const topicHit = String(t.text || '').length > 0 && lowerPlain.includes(String(t.text || '').slice(0, 10));
      const participantHit = Array.isArray(t.participants) && t.participants.some((p) => p && lowerPlain.includes(String(p)));
      if (topicHit || participantHit) t.lastMentionAt = Date.now();
    }
    saveSocialV2State();
  }

  return { generateVideoGifV2, appendSocialV2Message };
}
