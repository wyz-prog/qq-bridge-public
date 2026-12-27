// 表情库四端点：sticker-note / sticker-remark / sticker-list(GET) / sticker-list(POST)
// （2026-12-14 从 bridge.js 搬出，第二十六刀）
//
// 为什么是一族：四条都先过同一套闸——表情体系开关 → key 校验 → 会话绑定 → 模式准入 → 工具开关，
// 然后才动表情库。任一道漏掉都是「她能改别的会话的表情」或「关掉后还能取列表」。
//
// 两处刻意保留的取舍，搬的时候不能顺手「优化」掉：
//   ① GET 上不支持 refresh：强制同步会拉 OneBot 收藏表情并落盘（写操作），挂在 GET 上会绕开
//      「非 GET 必须 application/json + 同源 Origin」的 CSRF 防护。要同步走 POST。
//   ② POST 的 agent 令牌限 10 秒一次：用 tryReserveForceSync 注入而不是传时间戳。
//      时间戳在 bridge 里是模块级 let，按值传会把限流钉成搬出那一刻的快照——限流静默失效。
export function createSocialStickerRoutes(d) {
  const routes = {};

  routes['POST /api/socialV2/sticker-note'] = async ({ req }) => {
    if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const stickerId = String(body.stickerId ?? '').trim();
    if (!key || !stickerId) { d.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('stickerNote')) { d.sendJson({ ok: false, error: '工具未启用：qq_sticker_note' }, 403); return; }
    const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
    const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
    const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
    const entry = d.applyStickerNoteV2(stickerId, note, tags, usage);
    if (!entry) { d.sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404); return; }
    d.log(`[sticker] 更新表情本地认知 ${key}: ${entry.id}`);
    d.sendJson({ ok: true, key, sticker: entry });
  };

  routes['POST /api/socialV2/sticker-remark'] = async ({ req }) => {
    if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const stickerId = String(body.stickerId ?? '').trim();
    if (!key || !stickerId) { d.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('setStickerRemark')) { d.sendJson({ ok: false, error: '工具未启用：qq_set_sticker_remark' }, 403); return; }
    try {
      const entry = await d.setStickerRemarkV2(stickerId, String(body.remark ?? ''));
      d.log(`[sticker] 修改 QQ 收藏表情备注 ${key}: ${entry.id} -> ${entry.desc}`);
      d.sendJson({ ok: true, key, sticker: entry });
    } catch (error) {
      d.sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, 500);
    }
  };

  routes['GET /api/socialV2/sticker-list'] = async ({ req, url }) => {
    if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    const maxCount = Math.max(1, Number(d.getCfg().socialV2?.sticker?.maxListCount) || 100);
    const count = Math.min(500, Math.max(1, Math.min(Number(url.searchParams.get('count')) || 48, maxCount)));
    // GET 上不支持 refresh：强制同步是有副作用的写操作（拉 OneBot 收藏表情并落盘），
    // 挂在 GET 上会绕开「非 GET 必须 application/json + 同源 Origin」的 CSRF 防护。
    const force = false;
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('listStickers')) { d.sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return; }
    try {
      const synced = await d.syncStickerLibrary(force);
      const list = d.formatStickerList(synced?.entries ?? d.stickerEntries, query, count);
      d.sendJson({ ok: true, key, ...list, syncedAt: synced?.syncedAt ?? d.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
    } catch (error) {
      d.sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
    }
  };

  routes['POST /api/socialV2/sticker-list'] = async ({ req }) => {
    if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const query = String(body.query ?? '').trim();
    const maxCount = Math.max(1, Number(d.getCfg().socialV2?.sticker?.maxListCount) || 100);
    const count = Math.min(500, Math.max(1, Math.min(Number(body.count) || 48, maxCount)));
    let force = body.refresh === true;
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('listStickers')) { d.sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return; }
    // AI 强制刷新加最小间隔，避免反复调用 OneBot 表情接口造成限频/负载。
    if (req.headers['x-agent-token'] && force) force = d.tryReserveForceSync();
    try {
      const synced = await d.syncStickerLibrary(force);
      const list = d.formatStickerList(synced?.entries ?? d.stickerEntries, query, count);
      d.sendJson({ ok: true, key, ...list, syncedAt: synced?.syncedAt ?? d.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
    } catch (error) {
      d.sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
    }
  };

  return routes;
}