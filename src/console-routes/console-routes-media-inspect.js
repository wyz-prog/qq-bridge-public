// 媒体检查端点：GET /api/images/message（按需取图）+ GET /api/video/frames（视频抽帧）
//
// 2026-12-15 第六刀从 startConsoleServer 整段搬出，逻辑零改动；返回 true = 已处理。
//
// 两块共用同一条鉴权链，但这链上每一条的**错误文案都不一样**（图片说「图片」，视频说「视频」），
// 而且顺序是语义的一部分（先格式、再模式、再 token、最后工具开关）。所以刻意不抽公共函数：
// 重复 20 行换「零偏差」，比拼一个带 label 参数的抽象划算 —— 那份抽象一旦把顺序改错，
// 表现就是某个模式下的 403 变成了 400，测试很难覆盖到。
//
// cfg / currentMode 传的是 getter 而不是值拷贝：控制台切模式后必须立刻读到新值。
const KEY_RE = /^(group|private):(\d+)$/;

async function handleImagesMessage(deps, req, url) {
  const { sendJson, log, v2ToolEnabled, agentTokenOk, modeAllowed, getCfg, getCurrentMode } = deps;
  const key = String(url.searchParams.get('key') ?? '').trim();
  const messageId = String(url.searchParams.get('messageId') ?? '').trim();
  const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
  const keyMatch = KEY_RE.exec(key);
  if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  if (!messageId) { sendJson({ ok: false, error: 'messageId 不能为空' }, 400); return; }
  const currentMode = getCurrentMode();
  if (currentMode === 'reserved2' && !agentToken) {
    sendJson({ ok: false, error: 'reserved2 模式读取图片必须携带 agent token' }, 403);
    return;
  }
  if (currentMode === 'chat' || currentMode === 'reserved') {
    sendJson({ ok: false, error: '一代 chat/reserved 模式图片已自动内联，按需图片工具仅 reserved2 模式可用' }, 403);
    return;
  }
  if (agentToken && !agentTokenOk(key, agentToken)) {
    sendJson({ ok: false, error: 'agent token 无效' }, 403);
    return;
  }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, getCfg(), currentMode)) {
    sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
    return;
  }
  if (agentToken && !v2ToolEnabled('getImages')) {
    sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
    return;
  }
  if (!agentToken && currentMode === 'closed-agent' && !v2ToolEnabled('getImages')) {
    sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
    return;
  }
  const media = deps.findMessageMedia(key, messageId);
  if (!media.length) {
    sendJson({ ok: true, messageId, media: [], images: [], note: '该消息没有可读取的图片/表情元数据' });
    return;
  }
  try {
    const images = await deps.fetchMediaData(media);
    // 2026-12-11 方案A兜底：她主动调工具看图时也自动落盘（幂等去重，重复看不重复记）。
    deps.autoRememberViewed({ images, key, messageRef: messageId });
    sendJson({ ok: true, messageId, media, images });
  } catch (error) {
    log(`图片查询失败 ${key} ${messageId}: ${error?.message ?? error}`);
    sendJson({ ok: false, error: `图片查询失败：${error?.message ?? error}` }, 500);
  }
}

async function handleVideoFrames(deps, req, url) {
  const { sendJson, log, v2ToolEnabled, agentTokenOk, modeAllowed, getCfg, getCurrentMode } = deps;
  const key = String(url.searchParams.get('key') ?? '').trim();
  const messageId = String(url.searchParams.get('messageId') ?? '').trim();
  const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
  const keyMatch = KEY_RE.exec(key);
  if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
  if (!messageId) { sendJson({ ok: false, error: 'messageId 不能为空' }, 400); return; }
  const currentMode = getCurrentMode();
  if (currentMode === 'reserved2' && !agentToken) {
    sendJson({ ok: false, error: 'reserved2 模式读取视频必须携带 agent token' }, 403);
    return;
  }
  if (currentMode === 'chat' || currentMode === 'reserved') {
    sendJson({ ok: false, error: '一代 chat/reserved 模式不支持按需视频工具，仅 reserved2 可用' }, 403);
    return;
  }
  if (agentToken && !agentTokenOk(key, agentToken)) {
    sendJson({ ok: false, error: 'agent token 无效' }, 403);
    return;
  }
  const vKind = keyMatch[1];
  const vId = Number(keyMatch[2]);
  if (!Number.isFinite(vId) || vId <= 0 || !modeAllowed(key, vKind, vId, getCfg(), currentMode)) {
    sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
    return;
  }
  if (agentToken && !v2ToolEnabled('getVideoFrames')) {
    sendJson({ ok: false, error: '工具未启用：qq_get_message_video_frames' }, 403);
    return;
  }
  if (!agentToken && currentMode === 'closed-agent' && !v2ToolEnabled('getVideoFrames')) {
    sendJson({ ok: false, error: '工具未启用：qq_get_message_video_frames' }, 403);
    return;
  }
  const vMedia = deps.findMessageMedia(key, messageId);
  const videoMedia = deps.pickBestVideoMedia(vMedia);
  if (!videoMedia) {
    sendJson({ ok: true, messageId, frames: [], note: '该消息没有可读取的视频' });
    return;
  }
  try {
    const fetched = await deps.fetchMediaData([videoMedia]);
    const item = fetched && fetched[0];
    if (!item || !item.data) {
      sendJson({ ok: false, error: `视频字节获取失败：${item?.text || '无数据'}` }, 500);
      return;
    }
    const videoBuffer = Buffer.from(String(item.data), 'base64');
    const rawParts = await deps.videoMediaToImageParts({ videoBuffer, log, frameCount: 8 });
    const rawFrames = (Array.isArray(rawParts) ? rawParts : []).filter((p) => (p?.kind || 'video-frame') === 'video-frame');
    // 转写/听感是文本证据，不能混进 frames：MCP 侧按 image 处理会把它们标成
    // 「获取失败」，等于白跑一次 ASR（11-26 实测）。单独走 notes 字段。
    const notes = (Array.isArray(rawParts) ? rawParts : [])
      .filter((p) => p?.kind && p.kind !== 'video-frame' && p.text)
      .map((p) => ({ kind: p.kind, name: p.name || '', text: String(p.text) }));
    // 帧和图片走同一条兜底通道：DSH 若把 image block 投影成占位符，
    // 模型还能用 vision_describe 读这里的本地路径看到真实画面。
    const frames = rawFrames.map((f) => {
      const localPath = f?.data ? deps.cacheModelMedia(Buffer.from(String(f.data), 'base64'), f.mimeType) : null;
      return localPath ? { ...f, localPath } : f;
    });
    sendJson({ ok: true, messageId, frames, notes });
  } catch (error) {
    log(`视频抽帧失败 ${key} ${messageId}: ${error?.message ?? error}`);
    sendJson({ ok: false, error: `视频抽帧失败：${error?.message ?? error}` }, 500);
  }
}

export function createMediaInspectRoutes(deps) {
  return async ({ req, url }) => {
    if (req.method === 'GET' && url.pathname === '/api/images/message') {
      await handleImagesMessage(deps, req, url);
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/video/frames') {
      await handleVideoFrames(deps, req, url);
      return true;
    }
    return false;
  };
}