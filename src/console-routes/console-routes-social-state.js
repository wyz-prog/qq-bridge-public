// /api/socialV2 的「状态查询」两个端点（2026-12-13 第十一刀搬出 bridge.js）
//
//   GET /api/socialV2/state         —— 一次问全：唤醒配置与安全水位、未读数、最近消息数、
//                                      上次醒来的原因、最后回复时间、禁言、此刻情绪
//   GET /api/socialV2/mute-status   —— 只问禁言，force 绕过 60 秒缓存
//
// 为什么挑这两个：它们是控制台面板和 agent 自查的最高频读取口，但都不改任何状态，
// 也不碰发送链路，边界干净；搬出来之后「为什么这句话回得这么冲」「为什么我说话没人看见」
// 这类排障可以直接对着一个 200 行的文件看，不用在 4 万行里跳。
//
// 两个坑必须在原地保留：
//   1. state 的 emotion 段整段包在 try 里、异常回 null —— 情绪存储坏了不能让整个状态查询 500，
//      否则面板会整块空白，看起来像桥接挂了。
//   2. mute-status 的 force:true 必须真的传下去，并且 .catch(() => null)：
//      群禁言查询走的是 QQ 侧接口，失败时应当回「没禁言/未知」，而不是报错。

/** 只读：一把把状态摊开给面板与 agent。 */
async function socialState(deps, req, url) {
  const { sendJson, getSocialV2State, computeWakeSafetyV2, muteStatusText,
    tokenCanReadSession, v2SessionAllowed, v2ToolEnabled,
    resolveEmotionConfig, cfg, emotionStore, emotionKeyOf } = deps;
  // 时钟可注入：桥接不传就用真实时间；测试传固定毫秒，否则「until 与现在同一毫秒」这种边界永远测不准。
  const nowMs = deps.now ? deps.now() : Date.now();
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (req.headers['x-agent-token'] && !tokenCanReadSession(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (req.headers['x-agent-token'] && !v2ToolEnabled('socialState')) { sendJson({ ok: false, error: '工具未启用：qq_social_state' }, 403); return; }
  const st = getSocialV2State(key);
  sendJson({
    ok: true,
    key,
    wakeConfig: st.wakeConfig,
    wakeSafety: computeWakeSafetyV2(st.wakeConfig),
    unreadCount: st.unread.length,
    recentCount: st.recentMessages.length,
    lastWakeReason: st.lastWakeReason,
    lastAiReplyAt: st.lastAiReplyAt,
    // 禁言状态一起给出去：这是「为什么我说话没人看见」最直接的答案。
    mute: st.mute && Number(st.mute.until) > nowMs ? st.mute : null,
    muteText: muteStatusText(st.mute),
    // 此刻情绪（2026-10-30）：给模型自查用——它偶尔会想确认「我现在是什么状态」。
    // 也方便运维排查「为什么这句话回得这么冲」。
    emotion: (() => {
      try {
        const ecfg = resolveEmotionConfig(cfg);
        if (!ecfg.enabled) return null;
        const snap = emotionStore.snapshot(emotionKeyOf(key), ecfg);
        return { label: snap.label, mode: snap.modes, reason: snap.cause, values: snap.emotions };
      } catch { return null; }
    })()
  });
}

/** 只读：当前是否被禁言。force 是因为「她主动问时必须是最新结论」。 */
async function muteStatus(deps, req, url) {
  const { sendJson, refreshGroupMuteV2, muteStatusText, tokenCanReadSession,
    v2SessionAllowed, v2ToolEnabled } = deps;
  const nowMs = deps.now ? deps.now() : Date.now();
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (req.headers['x-agent-token'] && !tokenCanReadSession(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
  if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
  if (req.headers['x-agent-token'] && !v2ToolEnabled('muteStatus')) { sendJson({ ok: false, error: '工具未启用：qq_get_mute_status' }, 403); return; }
  // force：她主动问的时候必须是最新结论，不能拿 60 秒前的缓存糊弄她。
  const mute = await refreshGroupMuteV2(key, { force: true }).catch(() => null);
  // 只取一次时钟：muted 与 mute 用同一个 nowMs，避免两次 Date.now() 跨毫秒给出自相矛盾的答案。
  sendJson({
    ok: true,
    key,
    muted: !!(mute && Number(mute.until) > nowMs),
    mute: mute && Number(mute.until) > nowMs ? mute : null,
    text: muteStatusText(mute),
    scope: mute?.scope || ''
  });
}

const ROUTES = {
  'GET /api/socialV2/state': socialState,
  'GET /api/socialV2/mute-status': muteStatus,
};

/**
 * @param {object} deps 见 bridge.js 注入处（状态读取、唤醒安全水位、禁言缓存、情绪存储）
 * @returns {(ctx:{req:object,url:URL})=>Promise<boolean>} 返回 true 表示已处理
 */
export function createStateRoutes(deps) {
  return async function handleStateRoutes({ req, url }) {
    const fn = ROUTES[`${req.method} ${url.pathname}`];
    if (!fn) return false;
    await fn(deps, req, url);
    return true;
  };
}