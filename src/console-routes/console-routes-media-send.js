// 媒体外发族（11 个端点）：语音 / 文件 / 收藏表情 / 好恶账本 / 表情审美 / 画图 / 动图 / 发图 / 本地表情
//
// 搬出理由与其它 console-routes-* 同：bridge.js 里的 if-chain 已经没有可读性，
// 一族端点一次搬走、依赖全走 d.*，比继续在 4 万行文件里加特例健康。
//
// 两个状态**刻意按引用注入**，不能在模块内 new：
//   · imageGenTimes（Map）—— 画图限频计数，bridge 侧还有读它的地方，各存一份等于限频失效；
//   · videoJobs（Map）—— 异步视频任务的唯一来源，模块内新建会让桥接重启前查不到任务。
//
// 结构说明（2026-12-14）：handler 是**模块级函数**、工厂只做组装。
// 第一版把 11 个 handler 全塞进 createMediaSendRoutes 体内，size-gate 把整个工厂量成
// 676 有效行（≥300 档）—— 等于把"bridge 里的 if 块"换个地方继续当巨型函数。
// 拆成模块级函数后，每个 handler 单独受 100/300 的体量判据约束。
//
// 通配说明：/api/socialV2/taste 在原实现里**不判方法**（GET 查、其余按写处理），
// 所以这里同时挂在 'GET'、'POST' 和 '* <path>' 上 —— 挂载方要先查精确 key 再查通配 key，
// 否则 DELETE 之类的请求会从原来的分支里掉出去，行为就变了。
import path from 'node:path';
import { requireSendTarget, headerTokenGate, requireBodyTokenSend, readSendTargetBody } from '../social/social-send-gate.js';

export function createMediaSendRoutes(d) {
  return Object.assign({},
    createVoiceFileRoutes(d),
    createStickerSendRoutes(d),
    createTasteRoutes(d),
    createImageRoutes(d),
    createMemeSendRoutes(d));
}

// ── 三个公共件（2026-12-14 抽）──────────────────────────────────────────────
// 抽出来的动因有两个，都是实测出来的：
//   ① size-gate 把 sendStickerHandler 量到 114 有效行、sendMemeHandler 105，都越过 100 的线；
//   ② 这三段逻辑在 send-sticker / send-meme / send-image 里逐字重复（jscpd 会报 Type-1 克隆），
//      只测一处时另一处的变异体必然存活（12-14 在 message-detail 上已经踩过一次）。
// 只抽"完全同构"的部分，语义有差的地方一律留在原处，宁可少抽不要抽错。

// 引用消息：格式校验 + 解析。三处的差别只有报错文案要不要带"用 qq_get_message_detail 查看"。
async function resolveReplyCtx(d, key, kind, id, replyToMessageId, { shortHint = false } = {}) {
  const raw = replyToMessageId;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, quoted: null, messageId: raw };
  }
  const mid = String(raw).trim();
  if (!/^-?[1-9]\d*$/.test(mid)) {
    d.sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
    return { ok: false };
  }
  const resolved = await d.resolveReplyTargetV2(d.getSocialV2State(key), kind, id, mid);
  if (!resolved) {
    d.sendJson({
      ok: false,
      error: shortHint
        ? '无法解析被引用消息，请确认 message id 正确且属于当前会话'
        : '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）',
    }, 400);
    return { ok: false };
  }
  return { ok: true, quoted: resolved.info, messageId: resolved.messageId };
}

// 发送限频：占一个名额，占不到就 false（调用方回 429）。计数表 500 条封顶。
function takeSendSlot(st, sendCfg, now) {
  const maxMinute = Number(sendCfg.maxSendPerMinute) || 0;
  const maxHour = Number(sendCfg.maxSendPerHour) || 0;
  const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
  const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
  if ((maxMinute > 0 && recentMinute + 1 > maxMinute) || (maxHour > 0 && recentHour + 1 > maxHour)) return false;
  st.sendTimes.push(now);
  if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
  return true;
}

// 发送失败要把刚占的名额还回去，否则一次失败就把用户锁死一分钟（实测过发送失败后 429）。
function dropSendSlot(st, now) {
  const idx = st.sendTimes.indexOf(now);
  if (idx >= 0) st.sendTimes.splice(idx, 1);
  if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
}

// 把"我发了一条"记进二代会话历史，并裁到 recentLimit。sticker 只在发表情时给。
// media/hasMedia 2026-12-24 补：她发出去的图以前只记一句文字、media 恒空，事后自己看不了。
function pushSelfBubble(d, st, { messageId, text, sticker, media }) {
  const mediaList = Array.isArray(media) ? media : [];
  st.recentMessages.push({
    messageId: messageId ? String(messageId) : null,
    sender: '我',
    text: d.truncateText(text, 200),
    plain: d.truncateText(text, 200),
    quoteTargetIsSelf: false,
    isOwner: false,
    ownerLabel: '',
    isSelf: true,
    media: mediaList,
    hasMedia: mediaList.length > 0,
    forwardIds: [],
    hasForward: false,
    ...(sticker ? { sticker } : {}),
    time: Date.now(),
  });
  const recentLimit = Number(d.getCfg().socialV2?.context?.recentLimit) || 100;
  if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
}

function createVoiceFileRoutes(d) {
  return {
    'POST /api/socialV2/send-voice': (ctx) => sendVoiceHandler(d, ctx),
    'POST /api/socialV2/sing-done': (ctx) => singDoneHandler(d, ctx),
    'POST /api/socialV2/send-file': (ctx) => sendFileHandler(d, ctx),
  };
}

function createStickerSendRoutes(d) {
  return {
    'POST /api/socialV2/send-sticker': (ctx) => sendStickerHandler(d, ctx),
  };
}

function createTasteRoutes(d) {
  return {
    'GET /api/socialV2/taste': (ctx) => tasteHandler(d, ctx),
    'POST /api/socialV2/taste': (ctx) => tasteHandler(d, ctx),
    '* /api/socialV2/taste': (ctx) => tasteHandler(d, ctx),
    'POST /api/socialV2/meme-taste': (ctx) => memeTasteHandler(d, ctx),
  };
}

function createImageRoutes(d) {
  return {
    'POST /api/socialV2/generate-image': (ctx) => generateImageHandler(d, ctx),
    'POST /api/socialV2/generate-gif': (ctx) => generateGifHandler(d, ctx),
    'GET /api/socialV2/gif-job': (ctx) => gifJobHandler(d, ctx),
    'POST /api/socialV2/send-image': (ctx) => sendImageHandler(d, ctx),
  };
}

function createMemeSendRoutes(d) {
  return {
    'POST /api/socialV2/send-meme': (ctx) => sendMemeHandler(d, ctx),
  };
}

async function sendVoiceHandler(d, { req, url }) {
          const body = await d.readBody();
          const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
          const key = String(body.key ?? body.target ?? '').trim();
          // 群聊额度硬闸门：唤醒侧已经拦过一次，这里是同一回合内花超的兜底。
          // 只拦群聊，私聊完全不受影响（见 groupBudgetOf 的 key 判断）。
          const budgetDenied = d.groupBudgetSendError(key);
          if (budgetDenied) { d.sendJson({ ok: false, error: budgetDenied }, 403); return; }
          const voice = d.voiceCfg();
          if (!voice.enabled) { d.sendJson({ ok: false, error: '语音功能已关闭' }, 403); return; }
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400); return; }
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return; }
          if (!requireBodyTokenSend(d, key, token, { tool: 'sendVoice', label: 'qq_send_voice' })) return;
          if (d.shouldBlockSilentReply(key)) { d.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return; }
          const target = requireSendTarget(d, key);
          if (!target) return;
          // 语音合成（qq_speak）：body.text 存在时先合成 mp3，再把它当普通语音文件走**同一条**发送链路。
          // 刻意放在上面所有权限/模式/白名单闸门之后 —— 否则会"先花 3 秒合成，再告诉模型不许发"。
          let synth = null;
          let synthCfg = null;
          if (body.text !== undefined && body.text !== null && String(body.text).trim() !== '') {
            synthCfg = d.ttsConfig(d.getCfg().socialV2?.voice?.tts);
            if (!synthCfg.enabled) {
              d.sendJson({ ok: false, error: '语音合成未启用（socialV2.voice.tts.enabled=false）' }, 403);
              return;
            }
            const speakEmotion = d.resolveSpeakEmotion(key, body.emotion);
            synth = await d.synthesize(String(body.text), synthCfg, { outDir: voice.dir, emotion: speakEmotion });
            if (synth.ok) d.log(`[语音] 情绪档=${synth.emotion || `基础（未指定，请求值「${speakEmotion || '无'}」）`} 文本=${String(body.text).slice(0, 20)}`);
            // 吞字兜底（2026-11-03）：重发过要留痕；重发后仍过短说明这句很可能被漏念了，
            // 显式标出来 —— 否则耳朵听到"少半句"时无从回溯是哪一条。合成层另写 state/tts-anomaly.log，
            // 这里进控制台日志便于现场排查，两处互不依赖。
            if (synth.ok && synth.retried) d.log(`[语音] 时长偏短，已自动重发一次（${synth.durationMs}ms / ${synth.chars} 字）`);
            if (synth.ok && synth.suspect) d.log(`[语音] ⚠ 重发后仍偏短，疑似吞字：${synth.durationMs}ms / ${synth.chars} 字「${String(body.text).slice(0, 20)}」`);
            if (!synth.ok) {
              d.sendJson({ ok: false, error: `语音合成失败：${synth.error}` }, 500);
              return;
            }
            body.voice = synth.name; // 语音库内的相对文件名，交给下面的解析器
          }
          // 只要名字（解析）不要内容（预览）：dry-run 也必须经过与真发相同的解析与校验。
          let resolved;
          try {
            resolved = d.resolveVoicePathForV2(body.voice ?? body.file ?? '');
          } catch (error) {
            d.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
            return;
          }
          try {
            d.voiceBudgetCheck(key, voice);
            if (body.dryRun === true) {
              const probe = await d.inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
              if (!probe.ok) { d.sendJson({ ok: false, error: probe.error }, 400); return; }
              d.sendJson({ ok: true, dryRun: true, key, file: resolved.path, detail: d.describeAudio(probe) });
              return;
            }
            const sent = await d.sendVoiceForV2(key, body.voice ?? body.file, {
              label: body.label ? String(body.label).slice(0, 100) : '',
              verify: body.verify,
              readback: body.readback === true,
              // 合成产物**强制**响度归一：GPT-SoVITS 直出比 edge-tts 低约 6dB
              // （实测 mean -26.0dB vs 约 -20dB），不归一的话语音条在手机上明显偏轻。
              // 手动发语音（不带 text）的路径保持原行为，仍由 AI/配置决定。
              audio: synth
                ? { normalize: true, loudness: voice.loudness }
                : ((body.volume !== undefined || body.normalize === true || body.loudness !== undefined)
                    ? { volume: body.volume, normalize: body.normalize === true, loudness: body.loudness }
                    : null)
            });
            d.sendJson({
              ok: true,
              key,
              messageId: sent.messageId,
              file: path.basename(sent.file),
              detail: sent.detail,
              audioProcessing: sent.audioProcessing,
              // verified=true 表示已用 get_msg 回读到这条消息的 record 段（"真的发出去了"的硬证据）
              verified: sent.verification?.confirmed === true,
              readback: sent.readback,
              warnings: sent.warnings,
              // 合成通道的回执：让模型知道这次实际念了多少字、有没有被截断（下次好自己缩短）
              synthesized: synth
                ? { chars: synth.chars, truncated: synth.truncated, originalChars: synth.originalChars, text: synth.text, ms: synth.ms }
                : undefined
            });
          } catch (error) {
            // 额度只在真正发出后才记账（voiceBudgetCommit），所以失败路径无需回滚。
            d.sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
          } finally {
            // 临时合成文件发完即删（keepFiles=true 时保留，便于排查音色/断句问题）
            if (synth) { try { d.cleanupSynth(synth.file, synthCfg); } catch {} }
          }
          return;
        }

        // ── 点歌完成回执（Python 唱完上报 → 写会话完成事件，失败才唤醒 AI） ────
        // 语音已由 send-voice 发给用户，这里不再发任何消息（避免重复）；只把"唱完了"
        // 以结构化事件写进会话历史，让 AI 下次被问起时能答上来。成功不唤醒（不刷屏），
        // 失败才 wake-self（需要 AI 补救或告知）。经验来源：异步任务结果回流走通知队列。
async function singDoneHandler(d, { req, url }) {
          const body = await d.readBody();
          const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
          const key = String(body.key ?? '').trim();
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
          if (!token || !d.tokenCanSendTo(key, token)) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
          if (!d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在允许范围' }, 403); return; }
          const status = body.status === 'failed' ? 'failed' : 'done';
          const song = String(body.song ?? '').slice(0, 80);
          const seconds = Number(body.seconds) || 0;
          const detail = status === 'failed'
            ? `[唱歌失败]《${song}》没唱成：${String(body.error ?? '未知原因').slice(0, 120)}`
            : `[唱歌完成]《${song}》已唱好并发了语音${seconds ? `（约${seconds}秒）` : ''}`;
          const st = d.getSocialV2State(key);
          const now = Date.now();
          st.recentMessages.push({
            messageId: null, sender: '我', text: d.truncateText(detail, 200),
            plain: d.truncateText(detail, 200), quoteTargetIsSelf: false,
            isOwner: false, ownerLabel: '', isSelf: true, at: now
          });
          if (st.recentMessages.length > 200) st.recentMessages = st.recentMessages.slice(-200);
          st.lastActionAt = now;
          if (status === 'done') { st.lastAiReplyAt = now; st.wakeConfig.noActionCount = 0; }
          d.saveSocialV2State();
          d.appendActivity(`[sing-done] ${key} ${status} 《${song}》${seconds ? ' ' + seconds + 's' : ''}`);
          let woke = false;
          if (status === 'failed') {
            try { await d.sendWakePromptV2(key, 'sing-done-failed'); woke = true; }
            catch (e) { d.appendActivity(`[sing-done] 唤醒失败 ${String(e).slice(0, 80)}`); }
          }
          d.sendJson({ ok: true, recorded: true, woke });
          return;
        }

        // ── 文件发送（AI 通道：reserved2 + agent token，只能发自己那个会话） ────
        //
        // 用途：把音频/成品当**文件**发出去，绕开语音条的 SILK 编码（24.25 kbps，
        // SNR 7.73 dB）。闸门与 send-voice 逐条对齐，只是计数桶换成文件专用的。
async function sendFileHandler(d, { req, url }) {
          const body = await d.readBody();
          const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
          const key = String(body.key ?? body.target ?? '').trim();
          const budgetDenied = d.groupBudgetSendError(key);
          if (budgetDenied) { d.sendJson({ ok: false, error: budgetDenied }, 403); return; }
          const fileC = d.fileCfg();
          if (!fileC.enabled) { d.sendJson({ ok: false, error: '文件发送已关闭（socialV2.file.enabled=false）' }, 403); return; }
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400); return; }
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}）` }, 403); return; }
          if (!requireBodyTokenSend(d, key, token, { tool: 'sendFile', label: 'qq_send_file' })) return;
          if (d.shouldBlockSilentReply(key)) { d.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return; }
          const target = requireSendTarget(d, key);
          if (!target) return;
          const { kind, id } = target;
          let resolved;
          try {
            resolved = d.resolveFilePathForV2(body.file ?? body.path ?? '');
          } catch (error) {
            d.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
            return;
          }
          const probe = d.inspectSendFile(resolved.path, fileC);
          if (!probe.ok) { d.sendJson({ ok: false, error: probe.error }, 400); return; }
          const sendName = d.sanitizeSendFileName(body.name, probe.name);
          if (body.dryRun === true) {
            d.sendJson({
              ok: true, dryRun: true, key, file: resolved.path, name: sendName,
              bytes: probe.size, ext: probe.ext,
              mode: kind === 'private' ? 'private-message' : 'group-file'
            });
            return;
          }
          try {
            d.fileBudgetCheck(key, fileC);
            const sent = await d.sendFileV2(key, resolved.path, { name: sendName, guard: true, audit: true });
            d.fileBudgetCommit(key, Date.now());
            d.recordFileSentV2(key, sent);
            const verification = await d.verifyFileUploadedV2(kind, id, sent.fileId);
            d.sendJson({
              ok: true,
              key,
              fileId: sent.fileId,
              name: sent.name,
              bytes: sent.bytes,
              mode: sent.mode,
              detail: sent.detail,
              // verified=true = 已用 get_private_file_url / get_group_file_url 换到 http(s) 直链，
              // 也就是"文件确实躺在 QQ 服务器上、对方能下"
              verified: verification?.confirmed === true
            });
          } catch (error) {
            d.sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
          }
          return;
        }

async function sendStickerHandler(d, { req, url }) {
          if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
          const parsed = await readSendTargetBody(d);
          if (!parsed) return;
          const { body, key } = parsed;
          const stickerId = String(body.stickerId ?? '').trim();
          const caption = String(body.message ?? body.caption ?? '').trim();
          const replyToMessageId = body.replyToMessageId;
          const atUserId = body.atUserId ?? null;
          const atName = body.atName ?? null;
          if (!key || !stickerId) { d.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
          // 仿真常识：表情消息只能是一张表情，不能在同一气泡里附带文字说明。
          if (caption) {
            d.sendJson({ ok: false, error: '表情消息不能附带文字；请先用 qq_send_message / qq_reply 把想说的话作为单独气泡发送，再单独用 qq_tool_call({name:"qq_send_sticker", arguments:{…}}) 发表情' }, 400);
            return;
          }
          if (!headerTokenGate(d, req, key, { tool: 'sendSticker', label: 'qq_send_sticker' })) return;
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return; }
          if (!req.headers['x-agent-token']) { d.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
          const target = requireSendTarget(d, key);
          if (!target) return;
          const { kind, id } = target;
          if (kind === 'private' && (atUserId || atName)) { d.sendJson({ ok: false, error: '私聊不需要 @' }, 400); return; }
          let atInfo;
          try {
            atInfo = await d.resolveAtTargetV2(key, kind, id, { atUserId, atName });
          } catch (error) {
            d.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
            return;
          }
          if (d.shouldBlockSilentReply(key)) { d.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return; }
          const replyCtx = await resolveReplyCtx(d, key, kind, id, replyToMessageId);
          if (!replyCtx.ok) return;
          const quotedInfo = replyCtx.quoted;
          const actualReplyToMessageId = replyCtx.messageId;
          const sendCfg = d.getCfg().socialV2?.send ?? {};
          const now = Date.now();
          try {
            const st = d.getSocialV2State(key);
            if (!takeSendSlot(st, sendCfg, now)) {
              d.sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
              return;
            }
            const sent = await d.sendStickerV2(key, stickerId, {
              replyToMessageId: actualReplyToMessageId,
              atUserId: atInfo.atUserId
            });
            // 记录到二代会话的 recentMessages，让 AI 知道自己发过这个表情
            const label = sent.entry?.desc || sent.entry?.localNote || '表情包';
            pushSelfBubble(d, st, {
              messageId: sent.messageId,
              text: `[表情包:${label}]`,
              sticker: { id: sent.entry?.id || stickerId, desc: sent.entry?.desc || '', localNote: sent.entry?.localNote || '' },
            });
            st.lastAiReplyAt = now;
            st.lastActionAt = now;
            st.wakeConfig.noActionCount = 0;
            st.preSleepWaitSatisfiedAt = 0;
            st.preSleepWaitObservedAt = 0;
            st.preSleepWaitAccumMs = 0;
            d.saveSocialV2State();
            d.scheduleReplyCheckV2(key);
            d.log(`[sticker] 工具发送表情 ${key}: ${sent.entry?.id || stickerId}`);
            d.appendActivity(`${key} [sticker] 工具发送表情：${label}`);
            d.sendJson({ ok: true, key, sticker: sent.entry, sent: 1, failed: 0, quoted: quotedInfo });
          } catch (error) {
            const st = d.getSocialV2State(key);
            dropSendSlot(st, now);
            d.saveSocialV2State();
            d.log(`[sticker] 工具发送表情失败 ${key}: ${error?.message ?? error}`);
            d.sendJson({ ok: false, error: `发送表情失败：${error?.message ?? error}` }, 500);
          }
          return;
        }

        // ── 好恶账本（qq_taste）──────────────────────────────────────────────
        // GET  = 查（她想知道自己到底喜欢过什么）
        // POST = 记 / 删
        // 注意：这里**不做任何自动识别**。好感度可以靠词表自动记账，因为攻击/哄的
        // 判定是粗粒度的；而"我喜欢奶茶"没有可靠的字面特征，自动猜只会污染人格。
async function tasteHandler(d, { req, url }) {
          const isGet = req.method === 'GET';
          const body = isGet ? {} : await d.readBody();
          const key = String((isGet ? url.searchParams.get('key') : body.key) ?? '').trim();
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
          if (!/^(group|private):\d+$/.test(key)) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          if (!d.tasteEnabled()) { d.sendJson({ ok: false, error: '好恶账本已关闭（socialV2.taste.enabled = false）' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2ToolEnabled('taste')) { d.sendJson({ ok: false, error: '工具未启用：qq_taste' }, 403); return; }
          const tcfg = d.tasteCfg();
          const action = isGet ? 'list' : String(body.action || (body.thing ? 'record' : 'list')).trim();
          if (action === 'list') {
            const kind = String((isGet ? url.searchParams.get('kind') : body.kind) ?? '').trim();
            const rows = d.tasteStore.list({ kind, limit: Math.min(80, Math.max(1, Number(body.limit) || 60)), cfg: tcfg });
            d.sendJson({
              ok: true,
              key,
              kind: kind || 'all',
              total: rows.length,
              things: rows,
              memeTaste: d.tasteStore.memeTaste(),
              degraded: d.tasteStore.degraded,
              hint: '记新的一条：action="record", thing="香菜", sentiment=0.7（或直接传"喜欢"/"讨厌"）, why="为什么"'
            });
            return;
          }
          if (action === 'forget') {
            const removed = d.tasteStore.forget(body.thing);
            if (!removed) { d.sendJson({ ok: false, error: `账本里没有「${String(body.thing || '')}」这条` }, 404); return; }
            d.log(`[好恶] ${key} 删掉一条口味：${String(body.thing).slice(0, 20)}`);
            d.sendJson({ ok: true, key, forgotten: String(body.thing || '').slice(0, 20) });
            return;
          }
          if (action === 'record') {
            const sentiment = d.parseSentiment(body.sentiment);
            if (!String(body.thing ?? '').trim()) { d.sendJson({ ok: false, error: 'thing 不能为空' }, 400); return; }
            if (sentiment === 0 && !/^(0|0\.0+|一般|还行|无所谓|都可以|没感觉)$/.test(String(body.sentiment ?? '').trim())) {
              d.sendJson({ ok: false, error: 'sentiment 没读出态度：传数字（-1~1）或"喜欢/超喜欢/有点喜欢/不喜欢/讨厌/超讨厌/一般"' }, 400);
              return;
            }
            const res = d.tasteStore.record({
              thing: body.thing,
              sentiment,
              why: body.why,
              key
            }, tcfg);
            if (!res) { d.sendJson({ ok: false, error: 'thing 归一化后为空' }, 400); return; }
            d.log(`[好恶] ${key} ${res.created ? '新记' : '强化'}口味「${res.thing}」${res.sentiment}（${res.kind}，第 ${res.hits} 次）${res.why ? '：' + res.why : ''}`);
            d.appendActivity(`${key} [好恶] ${res.kind === 'like' ? '喜欢' : res.kind === 'hate' ? '讨厌' : '无感'}：${res.thing}`);
            d.sendJson({
              ok: true, key, ...res,
              hint: res.created ? '记下了。以后聊到它会自然带出这个立场。' : '又确认了一次，态度更明确了。'
            });
            return;
          }
          d.sendJson({ ok: false, error: 'action 只支持 record / forget / list' }, 400);
          return;
        }

        // ── 表情审美（qq_meme_taste）────────────────────────────────────────
        // 两个动作：
        //   rate  —— 给库里的某张表情投票（like/dislike/neutral），这是"学她的审美"的原料；
        //   style —— 让她自己写下偏爱什么风格，造图时直接拼进 prompt。
async function memeTasteHandler(d, { req, url }) {
          const body = await d.readBody();
          const key = String(body.key ?? '').trim();
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
          if (!/^(group|private):\d+$/.test(key)) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          if (!d.tasteEnabled()) { d.sendJson({ ok: false, error: '好恶账本已关闭（socialV2.taste.enabled = false）' }, 403); return; }
          if (!headerTokenGate(d, req, key, { tool: 'memeTaste', label: 'qq_meme_taste', check: 'agentTokenOk' })) return;
          const tcfg = d.tasteCfg();
          const action = String(body.action || (body.memeId ? 'rate' : 'style')).trim();
          if (action === 'style') {
            const out = d.tasteStore.setStyle({ style: body.style, promptSuffix: body.promptSuffix }, tcfg);
            const { stats } = d.currentMemeTaste();
            d.log(`[好恶] ${key} 更新表情审美：${String(out.style || '').slice(0, 40)}`);
            d.sendJson({ ok: true, key, ...out, stats });
            return;
          }
          if (action === 'rate') {
            const memeId = String(body.memeId ?? '').trim();
            if (!memeId) { d.sendJson({ ok: false, error: 'memeId 不能为空' }, 400); return; }
            const idx = d.loadMemeIndex();
            const found = (Array.isArray(idx.memes) ? idx.memes : []).find((m) => m && (m.id === memeId || m.rel === memeId));
            if (!found) { d.sendJson({ ok: false, error: `库里没有 ${memeId}，先用 qq_list_memes 查 id` }, 404); return; }
            const res = d.tasteStore.rateMeme({ memeId: found.id, verdict: body.verdict, why: body.why }, tcfg);
            const { stats } = d.currentMemeTaste();
            d.log(`[好恶] ${key} 给表情投票 ${found.category}/${found.label} → ${res.verdict}`);
            d.sendJson({ ok: true, key, ...res, meme: { id: found.id, category: found.category, label: found.label }, stats });
            return;
          }
          d.sendJson({ ok: false, error: 'action 只支持 rate / style' }, 400);
          return;
        }

        // AI 画图：模型由 socialV2.media.imageModel 决定，密钥在桥接侧，AI 只拿 imageId。
        // 限频独立于发送限频：每会话每分钟 3 次、每 10 分钟 8 次。
async function generateImageHandler(d, { req, url }) {
          const body = await d.readBody();
          const key = String(body.key ?? '').trim();
          const prompts = Array.isArray(body.prompts) ? body.prompts.map((p) => String(p ?? '').trim()).filter(Boolean) : [];
          const size = ['1K', '2K', '3K', '4K'].includes(body.size) ? body.size : '1K';
          const ratio = ['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9'].includes(body.ratio) ? body.ratio : null;
          const refMessageId = body.refMessageId !== undefined && body.refMessageId !== null ? String(body.refMessageId).trim() : '';
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
          if (!prompts.length || prompts.length > 2) { d.sendJson({ ok: false, error: 'prompts 必须是 1~2 条图片描述' }, 400); return; }
          if (prompts.some((p) => p.length > 800)) { d.sendJson({ ok: false, error: '单条描述最长 800 字' }, 400); return; }
          if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2ToolEnabled('generateImage')) { d.sendJson({ ok: false, error: '工具未启用：qq_generate_image' }, 403); return; }
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return; }
          if (!req.headers['x-agent-token']) { d.sendJson({ ok: false, error: 'reserved2 模式画图必须携带 agent token' }, 403); return; }
          const nowGen = Date.now();
          const times = d.imageGenTimes.get(key) || [];
          const recentMinute = times.filter((t) => nowGen - t < 60000).length;
          const recentTenMin = times.filter((t) => nowGen - t < 600000).length;
          if (recentMinute + prompts.length > 3 || recentTenMin + prompts.length > 8) {
            d.sendJson({ ok: false, error: '画图太频繁了（每分钟最多 3 张、每 10 分钟最多 8 张），请稍后再画' }, 429);
            return;
          }
          times.push(...prompts.map(() => nowGen));
          d.imageGenTimes.set(key, times.filter((t) => nowGen - t < 600000));
          try {
            let refImage = null;
            if (refMessageId) refImage = await d.resolveRefImageFromMessage(key, refMessageId);
            const images = [];
            for (const prompt of prompts) {
              const result = await d.generateImageViaAgnes({ key, prompt, size, ratio, refImage });
              images.push(result);
              d.log(`[image] AI 生成图片 ${key}: ${result.imageId}（${prompt.slice(0, 60)}${prompt.length > 60 ? '…' : ''}）`);
              d.appendActivity(`${key} [image] AI 生成图片：${result.imageId}`);
            }
            d.sendJson({ ok: true, key, images, note: '生成成功后用 qq_send_image(imageId) 发送，不要把 imageId 写进文字消息' });
          } catch (error) {
            d.log(`[image] AI 生成图片失败 ${key}: ${error?.message ?? error}`);
            d.sendJson({ ok: false, error: `生成图片失败：${error?.message ?? error}` }, 500);
          }
          return;
        }
        // AI 生成动图 GIF（2026-11-01）：多帧 img2img + 本地合成；帧数计入画图限频。
        // 2026-11-14 新增 mode='video'：改走视频模型（连续时间轴），回来再转 GIF。
        // 两条路都落成 state/generated/gif-*.gif，发送侧完全一样（qq_send_image）。
async function generateGifHandler(d, { req, url }) {
          const body = await d.readBody();
          const key = String(body.key ?? '').trim();
          const prompt = String(body.prompt ?? '').trim();
          const mode = String(body.mode ?? '').trim().toLowerCase() === 'video' ? 'video' : 'frames';
          const frames = Number(body.frames) || 3;
          const delayMs = Number(body.delayMs) || 200;
          if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
          if (!prompt) { d.sendJson({ ok: false, error: 'prompt 不能为空' }, 400); return; }
          if (prompt.length > 800) { d.sendJson({ ok: false, error: 'prompt 最长 800 字' }, 400); return; }
          if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2ToolEnabled('generateImage')) { d.sendJson({ ok: false, error: '工具未启用：qq_generate_gif（与 qq_generate_image 同一开关）' }, 403); return; }
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试）` }, 403); return; }
          if (!req.headers['x-agent-token']) { d.sendJson({ ok: false, error: 'reserved2 模式必须携带 agent token' }, 403); return; }
          try {
            if (mode === 'video') {
              // 默认异步：立刻返回 jobId，成品由桥接自动发到本会话。
              // 同步等待会把排队窗口卡死在 3 分钟（MCP 工具 560s 预算），正是「老说通道满了」的根因。
              if (String(body.sync ?? '') !== '1') {
                const { job, reused } = d.beginVideoGifJob(key, prompt);
                d.log(`[video-gen] ${key} 异步任务已受理 ${job.jobId}${reused ? '（复用在跑的任务）' : ''}`);
                d.sendJson({
                  ok: true,
                  key,
                  pending: true,
                  jobId: job.jobId,
                  reused,
                  note: '视频在后台生成，做好会自动发到本会话——不要再用 qq_send_image 发一次。排队+生成最长约 18 分钟；先跟对方说一声“在画了”，别让他干等。想知道进度用 qq_tool_call({name:"qq_get_gif_job", arguments:{jobId}})。'
                });
                return;
              }
              const result = await d.generateVideoGifV2({ key, prompt });
              d.log(`[image] AI 生成视频动图 ${key}: ${result.imageId}（${result.seconds}s）`);
              d.appendActivity(`${key} [image] AI 生成视频动图：${result.imageId}`);
              d.sendJson({ ok: true, key, ...result });
              return;
            }
            const result = await d.generateGifV2({ key, prompt, frames, delayMs });
            d.log(`[image] AI 生成动图 ${key}: ${result.imageId}（${result.frames} 帧）`);
            d.appendActivity(`${key} [image] AI 生成动图：${result.imageId}`);
            d.sendJson({ ok: true, key, ...result, note: '生成成功后用 qq_send_image(imageId) 发送，不要把 imageId 写进文字消息' });
          } catch (error) {
            d.log(`[image] AI 生成动图失败 ${key}: ${error?.message ?? error}`);
            d.sendJson({ ok: false, error: `生成动图失败：${error?.message ?? error}` }, 500);
          }
          return;
        }
        // 查异步视频任务进度：AI 被问「图呢」时用（成品会自动发，这里只查状态）。
async function gifJobHandler(d, { req, url }) {
          const key = String(url.searchParams.get('key') ?? '').trim();
          const jobId = String(url.searchParams.get('jobId') ?? '').trim();
          if (!key || !jobId) { d.sendJson({ ok: false, error: 'key 和 jobId 不能为空' }, 400); return; }
          if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2ToolEnabled('generateImage')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_gif_job（与 qq_generate_image 同一开关）' }, 403); return; }
          const job = d.videoJobs.get(jobId);
          if (!job) { d.sendJson({ ok: false, error: '找不到这个任务：可能已完成并被清理，或桥接重启过（任务只存内存）' }, 404); return; }
          if (job.key !== key) { d.sendJson({ ok: false, error: '这个任务不属于本会话' }, 403); return; }
          d.sendJson({ ok: true, key, ...d.videoJobView(job) });
          return;
        }
        // AI 发送自己刚生成的图：只接受 imageId，且必须属于本会话（防外发任意图）。
async function sendImageHandler(d, { req, url }) {
          const parsed = await readSendTargetBody(d);
          if (!parsed) return;
          const { body, key } = parsed;
          const imageId = String(body.imageId ?? '').trim();
          const photoPath = String(body.path ?? '').trim();
          const replyToMessageId = body.replyToMessageId;
          if (!key || (!imageId && !photoPath)) { d.sendJson({ ok: false, error: 'key 和 imageId/path 不能为空' }, 400); return; }
          if (!headerTokenGate(d, req, key, { tool: 'sendImage', label: 'qq_send_image' })) return;
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return; }
          if (!req.headers['x-agent-token']) { d.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
          const keyMatchImg = /^(group|private):(\d+)$/.exec(key);
          if (!keyMatchImg) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          // 静默闸必须先于群图额度闸：静默拒发时若先走群图闸，会在 groupImageGate 内部
          // 记一条 cooldown 额度（stage-06c appendGroupImageEntry），图没发出去却占了 10 分钟额度。
          if (d.shouldBlockSilentReply(key)) { d.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return; }
          // 群主动发图闸（2026-12-26）：群主授权位 + 每群 10 分钟 1 张。
          // 本群令牌发的图是「被这个群叫起来之后发的」，属被动回复，闸内部直接放行。
          if (keyMatchImg[1] === 'group') {
            const imgToken = String(req.headers['x-agent-token'] || '');
            const gateGroupImage = d.groupImageGate(key, imgToken);
            if (!gateGroupImage.ok) { d.sendJson({ ok: false, error: gateGroupImage.reason }, 403); return; }
          }
          // 2026-12-06 截图/视觉通道：模型显式标 source=screenshot 或带 ocrText 时，
          // 必须过统一出口检查；没有 OCR 文本就核验不了，直接拦（图片无法局部打码）。
          const ocrText = String(body.ocrText ?? '').trim();
          const imageSource = String(body.source ?? '').trim();
          if (imageSource === 'screenshot' || ocrText) {
            const imgGuard = d.guardEgress(d.STATE_DIR, {
              text: '',
              attachments: [{ kind: 'image', source: 'screenshot', ocrText }],
              who: '小吉',
              target: String(keyMatchImg[2]),
              channel: 'qq',
              action: 'send_message',
              cfg: d.getCfg()
            });
            if (!imgGuard.ok) { d.sendJson({ ok: false, error: '出口检查拦截：' + imgGuard.reason }, 403); return; }
          }
          const replyCtxImg = await resolveReplyCtx(d, key, keyMatchImg[1], Number(keyMatchImg[2]), replyToMessageId);
          if (!replyCtxImg.ok) return;
          const quotedInfoImg = replyCtxImg.quoted;
          const actualReplyToMessageIdImg = replyCtxImg.messageId;
          try {
            if (photoPath) {
              const sentPhoto = await d.sendPhotoFileV2(key, photoPath, { replyToMessageId: actualReplyToMessageIdImg });
              d.log(`[image] 工具发送相册图 ${key}: ${photoPath}`);
              d.appendActivity(`${key} [image] 工具发送相册图：${photoPath}`);
              // 发出去的相册图也要记进她能读的历史（带本机路径），否则她事后想看自己那张图会「查无此图」
              try {
                const stPhoto = d.getSocialV2State(key);
                if (stPhoto && Array.isArray(stPhoto.recentMessages)) {
                  pushSelfBubble(d, stPhoto, {
                    messageId: sentPhoto?.messageId,
                    text: '[图片:相册]',
                    media: sentPhoto?.path
                      ? [{ kind: 'image', localPath: String(sentPhoto.path), summary: '相册图' }]
                      : [],
                  });
                  d.saveSocialV2State?.();
                }
              } catch (error) {
                d.log(`[image] 相册图记历史失败（不影响发送）: ${error?.message ?? error}`);
              }
              d.sendJson({ ok: true, key, photo: { path: sentPhoto.path, messageId: sentPhoto.messageId }, sent: 1, failed: 0, quoted: quotedInfoImg });
            } else {
              const sentImg = await d.deliverGeneratedImageV2(key, imageId, { replyToMessageId: actualReplyToMessageIdImg });
              d.log(`[image] 工具发送生成图 ${key}: ${imageId}`);
              d.appendActivity(`${key} [image] 工具发送生成图：${imageId}`);
              d.sendJson({ ok: true, key, image: { id: imageId, prompt: sentImg.prompt }, sent: 1, failed: 0, quoted: quotedInfoImg });
            }
          } catch (error) {
            d.log(`[image] 工具发送图片失败 ${key}: ${error?.message ?? error}`);
            d.sendJson({ ok: false, error: `发送图片失败：${error?.message ?? error}` }, error?.statusCode === 429 ? 429 : 500);
          }
          return;
        }

        // ── 本地表情库：发表情（qq_send_meme）────────────────────────────
        // 直接把本地文件字节作为 image segment 发出去，**不经过 QQ 收藏夹**，
        // 所以不占账号收藏上限、也不需要 add_custom_face 逐步入库。
async function sendMemeHandler(d, { req, url }) {
          if (!d.memeEnabled()) { d.sendJson({ ok: false, error: '本地表情库已关闭' }, 403); return; }
          const parsed = await readSendTargetBody(d);
          if (!parsed) return;
          const { body, key } = parsed;
          const memeId = String(body.memeId ?? '').trim();
          const replyToMessageId = body.replyToMessageId;
          // ── 2026-10-25 追加（A）：text 参数，让「说一句 + 补一张」变成一次工具调用 ──
          // 背景：旧设计里表情必须单独调 qq_send_meme，模型回完文字就收工，实测一整天调用 0 次。
          // 现在先入队文字（走 d.sendBurstToQQ，独立气泡），再入队表情，视觉上像真人连发两条。
          // 校验放在最前面：text 不合规就整条请求拒掉，避免「文字发出去了、表情失败」的半截状态。
          let textFirst = String(body.text ?? '').trim();
          if (textFirst) {
            const maxCharsFirst = d.pickSendMaxChars(d.getCfg().socialV2?.send, key);
            if (textFirst.length > maxCharsFirst) { d.sendJson({ ok: false, error: `text 不能超过 ${maxCharsFirst} 字` }, 400); return; }
            const cleanedFirst = d.cleanOutbound(String(key ?? ''), textFirst);
            if (!cleanedFirst.ok) { d.sendJson({ ok: false, error: cleanedFirst.error }, 403); return; }
            const memeGuard = d.guardEgress(d.STATE_DIR, {
              text: cleanedFirst.text,
              who: '小吉',
              target: String(String(key ?? '').split(':')[1] || ''),
              channel: 'qq',
              action: 'send_message',
              cfg: d.getCfg()
            });
            if (!memeGuard.ok) { d.sendJson({ ok: false, error: '出口检查拦截：' + memeGuard.reason }, 403); return; }
            textFirst = memeGuard.text;
          }
          if (!key || !memeId) { d.sendJson({ ok: false, error: 'key 和 memeId 不能为空' }, 400); return; }
          if (req.headers['x-agent-token'] && !d.tokenCanSendTo(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
          if (req.headers['x-agent-token'] && !d.v2ToolEnabled('sendMeme')) { d.sendJson({ ok: false, error: '工具未启用：qq_send_meme' }, 403); return; }
          if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: `该接口仅 reserved2 模式可用（当前模式 ${d.getCurrentMode()}。若是 DSH 刚重启，等十几秒再试一次即可，不用反复探测；若长期如此说明桥接确实不在二代仿真模式）` }, 403); return; }
          if (!req.headers['x-agent-token']) { d.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return; }
          const keyMatchMeme = /^(group|private):(\d+)$/.exec(key);
          if (!keyMatchMeme) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          if (d.shouldBlockSilentReply(key)) { d.sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return; }
          const replyCtxMeme = await resolveReplyCtx(d, key, keyMatchMeme[1], Number(keyMatchMeme[2]), replyToMessageId, { shortHint: true });
          if (!replyCtxMeme.ok) return;
          const quotedInfoMeme = replyCtxMeme.quoted;
          const actualReplyMeme = replyCtxMeme.messageId;
          const sendCfgMeme = d.getCfg().socialV2?.send ?? {};
          const nowMeme = Date.now();
          try {
            const st = d.getSocialV2State(key);
            if (!takeSendSlot(st, sendCfgMeme, nowMeme)) {
              d.sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
              return;
            }
            // A：文字先入队（独立气泡），表情紧跟其后。两者都挂在同一条 sendChain 上，顺序有保证。
            if (textFirst) {
              // 2026-12-08：以前是 fire-and-forget + 马上写一条 messageId:null 的账。
              // 后果一：真发出去的那条在本地没 id，老大引用它时只能去问网关，
              //         get_msg 返回了另一句，她答错了句子（01:09 现场）；
              // 后果二：这条没进 aiSent / 复读账本，同一句 01:02、01:04 连发两遍。
              // 现在等它真发完，用发送回执里的 messageId 记账。
              const burstSent = await d.sendBurstToQQ(key, [textFirst], sendCfgMeme);
              if (burstSent.length > 0) d.recordSentMessagesV2(key, burstSent);
            }
            const sentMeme = await d.sendMemeV2(key, memeId, { replyToMessageId: actualReplyMeme });
            pushSelfBubble(d, st, {
              messageId: sentMeme.messageId,
              text: `[表情:${sentMeme.meme.label}]`,
            });
            st.lastAiReplyAt = nowMeme;
            // 发表情同样算「说过话」（2026-11-15），口径同发图。
            if (st.wakeTurn && typeof st.wakeTurn === 'object') st.wakeTurn.sent = (Number(st.wakeTurn.sent) || 0) + 1;
            st.lastActionAt = nowMeme;
            st.wakeConfig.noActionCount = 0;
            st.preSleepWaitSatisfiedAt = 0;
            st.preSleepWaitObservedAt = 0;
            st.preSleepWaitAccumMs = 0;
            d.saveSocialV2State();
            d.scheduleReplyCheckV2(key);
            d.log(`[meme] 工具发送本地表情 ${key}: ${sentMeme.meme.id}`);
            d.appendActivity(`${key} [meme] 工具发送本地表情：${sentMeme.meme.label}`);
            d.sendJson({ ok: true, key, meme: sentMeme.meme, text: textFirst || null, sent: textFirst ? 2 : 1, failed: 0, quoted: quotedInfoMeme });
          } catch (error) {
            const st = d.getSocialV2State(key);
            dropSendSlot(st, nowMeme);
            d.saveSocialV2State();
            d.log(`[meme] 工具发送本地表情失败 ${key}: ${error?.message ?? error}`);
            d.sendJson({ ok: false, error: `发表情失败：${error?.message ?? error}` }, 500);
          }
          return;
        }
