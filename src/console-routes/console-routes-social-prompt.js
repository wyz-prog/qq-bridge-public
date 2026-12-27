// 从 src/bridge.js 第 15328-15492 行整段搬出（2026-12-13，scripts/extract-block.mjs 生成）。
// 逻辑零改动：返回 true 表示「已处理」，false 表示未命中路由，交给后续端点。
// 仓库内的库按 bridge.js 原有 import 原样带上；只有运行时实例（cfg / STATE_DIR / store 实例 / sendJson）从 deps 注入。
//
// 2026-12-13（第二十一刀）：整块搬出后 handler 有 181 行，撞了「函数 ≥100 行」棘轮（66→68 里的一格），
// 所以按「一段自解释的 JSON」拆成 5 个顶层构造器。拆的边界照抄原注释的分节，不引入新逻辑。

import { buildMemeTasteContext } from '../taste/taste-lib.js';
import { buildSlangContext } from '../slang/slang-learner.js';
import { buildStickerContext, buildStickerStrategyHint } from '../sticker-lib.js';
import { computeWakeSafetyV2 } from '../social/social-wake-rules.js';
import { resolveEmotionConfig, buildEmotionPrompt } from '../emotion/emotion-lib.js';
import { ttsConfig, describeTts } from '../tts-edge.js';

// 工具旗标 → 对外的工具名。纯数据，放顶层，不占函数体量。
const TOOL_MAP = {
  getPrompt: 'qq_get_prompt',
  getUnread: 'qq_get_unread_messages',
  getRecent: 'qq_get_recent_messages',
  socialState: 'qq_social_state',
  sendGroup: 'qq_send_group_message',
  sendPrivate: 'qq_send_private_message',
  reply: 'qq_reply',
  sendBurst: 'qq_send_burst',
  sendMessage: 'qq_send_message',
  waitMessages: 'qq_wait_for_messages',
  feedback: 'qq_report_feedback',
  getMyRecent: 'qq_get_my_recent_messages',
  getMessageDetail: 'qq_get_message_detail',
  getActiveMembers: 'qq_get_active_members',
  listFriends: 'qq_list_friends',
  setWakeConfig: 'qq_set_wake_config',
  markRead: 'qq_mark_read',
  memory: 'qq_memory_append / qq_memory_query / qq_memory_remove / qq_memory_clear',
  recall: 'qq_recall_old_chat',
  digest: 'qq_digest_write',
  slangQuery: 'qq_slang_query',
  slangSubmit: 'qq_slang_submit',
  getImages: 'qq_get_message_images',
  getVideoFrames: 'qq_get_message_video_frames',
  getForwardMsg: 'qq_get_forward_msg',
  sendPoke: 'qq_send_poke',
  recallSelf: 'qq_recall',
  react: 'qq_react',
  listStickers: 'qq_list_stickers',
  getStickerImage: 'qq_get_sticker_image',
  sendSticker: 'qq_send_sticker',
  setStickerRemark: 'qq_set_sticker_remark',
  stickerNote: 'qq_sticker_note',
  collectSticker: 'qq_collect_sticker',
  getSelfImage: 'qq_get_self_image',
  sendVoice: 'qq_speak / qq_send_voice / qq_list_voices',
  generateImage: 'qq_generate_image',
  sendImage: 'qq_send_image',
  listMemes: 'qq_list_memes',
  sendMeme: 'qq_send_meme',
  saveMeme: 'qq_save_meme',
  fetchMeme: 'qq_fetch_meme',
  taste: 'qq_taste',
  memeTaste: 'qq_meme_taste',
  makeMeme: 'qq_make_meme'
};

const STICKER_TOOL_FLAGS = new Set(['listStickers', 'getStickerImage', 'sendSticker', 'setStickerRemark', 'stickerNote', 'collectSticker']);
const MEME_TOOL_FLAGS = new Set(['listMemes', 'sendMeme', 'saveMeme', 'fetchMeme', 'makeMeme']);

/** 按配置与能力开关过滤工具清单；tts 关掉时合成能力降级成「只能发语音库」那一行。 */
function collectEnabledTools({ tools, stickerEnabled, memeEnabled, ttsOn }) {
  const enabled = [];
  for (const [flag, name] of Object.entries(TOOL_MAP)) {
    if (tools[flag] === false) continue;
    if (STICKER_TOOL_FLAGS.has(flag) && !stickerEnabled()) continue;
    if (MEME_TOOL_FLAGS.has(flag) && !memeEnabled()) continue;
    // 合成工具只在 tts 开启时才出现在清单里，免得模型去调一个必然 403 的工具
    if (flag === 'sendVoice' && !ttsOn) {
      enabled.push('qq_send_voice / qq_list_voices');
      continue;
    }
    enabled.push(name);
  }
  return enabled;
}

/** 此刻情绪：与 state 接口同源，给的是「会注入提示词的那两行」原文。任何异常都返回 null（不能让 prompt 挂掉）。 */
function buildEmotionSection({ emotionStore, emotionKeyOf, key, cfg }) {
  try {
    const ecfg = resolveEmotionConfig(cfg);
    if (!ecfg.enabled || ecfg.includeInPrompt === false) return null;
    const snap = emotionStore.snapshot(emotionKeyOf(key), ecfg);
    return {
      label: snap.label,
      mode: snap.modes,
      reason: snap.cause,
      values: snap.emotions,
      line: buildEmotionPrompt(emotionStore.get(emotionKeyOf(key), ecfg), ecfg, { full: false })
    };
  } catch { return null; }
}

/** 好恶：与 bootstrap 注入的内容一致，免得「她以为自己没记过」。 */
function buildTasteSection({ tasteEnabled, tasteSnapshotForPrompt, buildTasteLine, currentMemeTaste, buildMemeTasteContext, tasteCfg }) {
  const snapLikes = tasteSnapshotForPrompt();
  const snapHates = tasteSnapshotForPrompt();
  let meme = { style: '', stats: null, block: '' };
  try {
    const { memeTaste, stats } = currentMemeTaste();
    meme = { style: memeTaste.style, stats, block: buildMemeTasteContext(stats, memeTaste, tasteCfg()) };
  } catch { /* 表情审美取不到就留空，不影响其它字段 */ }
  return { enabled: tasteEnabled(), likes: snapLikes.likes, hates: snapHates.hates, block: buildTasteLine().trim(), meme };
}

/** QQ 收藏表情摘要（与本地 meme 库是两套独立资源）。 */
function buildStickerSection({ stickerEnabled, stickerEntries, cfg, buildStickerContext, buildStickerStrategyHint }) {
  const include = cfg.socialV2?.sticker?.includeInPrompt !== false;
  return {
    enabled: cfg.socialV2?.sticker?.enabled !== false,
    total: stickerEntries.length,
    context: include ? buildStickerContext(stickerEntries, cfg.socialV2?.sticker?.promptMaxStickers ?? 8) : '',
    strategy: include ? buildStickerStrategyHint() : ''
  };
}

/** 本地表情库（assets/memes）：只给分类摘要，具体图片用 qq_list_memes 查，避免上下文被百来张图撑爆。 */
function buildMemeSection({ memeEnabled, loadMemeIndex, cfg, buildMemeContext }) {
  const index = loadMemeIndex();
  return {
    enabled: memeEnabled(),
    total: index.total,
    counts: index.counts || {},
    context: cfg.socialV2?.memes?.includeInPrompt !== false ? buildMemeContext() : ''
  };
}

/** 语音库摘要：让 AI 一开始就知道有哪些语音可发（真发之前用 qq_list_voices 看详情）。 */
function buildVoiceSection({ voiceLibrary, voiceCfg, cfg, describeTts, ttsConfig }) {
  if (cfg.socialV2?.voice?.enabled === false) return { enabled: false };
  return {
    enabled: true,
    total: voiceLibrary().length,
    names: voiceLibrary().slice(0, 12).map((v) => v.name),
    maxSeconds: voiceCfg().maxSeconds,
    // 合成能力摘要：模型靠这一段才知道自己「能开口说话」，以及单次最多念多少字
    synth: describeTts(ttsConfig(cfg.socialV2?.voice?.tts)),
    hint: '想开口说话就用 qq_speak 传一句台词（纯文字），会即时合成语音条发出；想发语音库里现成的音频用 qq_send_voice。语音是「开口」这种强表达，闲聊里偶尔一条即可，别每条消息都发。'
  };
}

export function createPromptRoute(deps) {
  const { sendJson, agentTokenOk, v2SessionAllowed, v2ToolEnabled, getSocialV2State, cfg, syncStickerLibrary, readRoleState, stickerEnabled, memeEnabled, selfDisplayName, selfUserId, selfIdentityTextV2, currentMode, currentRoleHintV2, currentRoleHint, emotionStore, emotionKeyOf, replyTimingV2, formatMemoryV2, formatParticipationV2, confirmedSlangListV2, slangEntries, stickerEntries, tasteEnabled, tasteSnapshotForPrompt, buildTasteLine, currentMemeTaste, tasteCfg, loadMemeIndex, buildMemeContext, voiceLibrary, voiceCfg } = deps;
  return async function handler(req, url) {
    if (!(req.method === 'GET' && url.pathname === '/api/socialV2/prompt')) return false;
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('getPrompt')) { sendJson({ ok: false, error: '工具未启用：qq_get_prompt' }, 403); return true; }
    const st = getSocialV2State(key);
    // 让 prompt 里的表情摘要尽量新鲜：按 TTL 同步一次 QQ 收藏表情（失败不阻塞）。
    if (cfg.socialV2?.sticker?.enabled !== false) {
      try { await syncStickerLibrary(false); } catch {}
    }
    const roleState = readRoleState();
    const witOn = cfg.socialV2?.wit?.enabled !== false;
    sendJson({
      ok: true,
      key,
      time: new Date().toISOString(),
      // 机器人自己的身份：agent 需要它才能把「@樰」对到自己身上（issue #29）。
      self: {
        nickname: selfDisplayName || null,
        userId: selfUserId || null,
        line: selfIdentityTextV2().trim() || null
      },
      role: { name: roleState.role ?? null, hint: currentMode === 'reserved2' ? currentRoleHintV2() : currentRoleHint() },
      emotion: buildEmotionSection({ emotionStore, emotionKeyOf, key, cfg }),
      // 每次唤醒都会注入的口语/玩梗提醒（见 buildWakePromptV2 的 witLine）。
      // 暴露出来是为了能通过接口确认「它这一轮到底收没收到这句」，不必去触发真实唤醒。
      wit: {
        enabled: witOn,
        hint: witOn ? String(cfg.socialV2?.wit?.hint ?? '') : null
      },
      recommended: cfg.socialV2?.provideRecommendations === false ? null : {
        wake: cfg.socialV2?.wake ?? {},
        send: cfg.socialV2?.send ?? {},
        wait: cfg.socialV2?.wait ?? {},
        proactive: cfg.socialV2?.proactive ?? {}
      },
      enabledTools: collectEnabledTools({
        tools: cfg.socialV2?.tools ?? {},
        stickerEnabled,
        memeEnabled,
        ttsOn: ttsConfig(cfg.socialV2?.voice?.tts).enabled
      }),
      replyTiming: replyTimingV2(st),
      unreadCount: st.unread.length,
      recentCount: st.recentMessages.length,
      currentWakeConfig: st.wakeConfig,
      wakeSafety: computeWakeSafetyV2(st.wakeConfig),
      memory: formatMemoryV2(st),
      participation: formatParticipationV2(st),
      slang: {
        enabled: cfg.slang?.enabled !== false,
        entries: confirmedSlangListV2(),
        block: buildSlangContext(slangEntries, cfg.slang?.injectMax ?? 8)
      },
      stickers: buildStickerSection({ stickerEnabled, stickerEntries, cfg, buildStickerContext, buildStickerStrategyHint }),
      taste: buildTasteSection({ tasteEnabled, tasteSnapshotForPrompt, buildTasteLine, currentMemeTaste, buildMemeTasteContext, tasteCfg }),
      memes: buildMemeSection({ memeEnabled, loadMemeIndex, cfg, buildMemeContext }),
      voices: buildVoiceSection({ voiceLibrary, voiceCfg, cfg, describeTts, ttsConfig })
    });
    return true;
  };
}