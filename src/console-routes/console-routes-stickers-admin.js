// 管理端表情库四端点（控制台）：GET /api/stickers · POST /api/stickers/sync · note · remark
// 从 bridge.js 整族搬出（2026-12-14，第四十二刀）。
//
// 三个状态在 bridge 里都是 let：
//   stickerEntries（数组会被整体重赋值）、stickerStoreWritable（盘不可写时翻 false）、
//   stickerSyncedAt（每次同步更新）。
// 所以一律走 getter 读当下值——按值注入会让列表永远停在上一次同步、写保护永远显示可写。
export function createStickersAdminRoutes(d) {
  return {
    'GET /api/stickers': (ctx) => H0(d, ctx),
    'POST /api/stickers/sync': (ctx) => H1(d, ctx),
    'POST /api/stickers/note': (ctx) => H2(d, ctx),
    'POST /api/stickers/remark': (ctx) => H3(d, ctx),
  };
}

const H0 = async (d, ctx) => {
  const { url } = ctx;
  const cfg = d.getCfg();
  const query = String(url.searchParams.get('query') ?? '').trim();
  const maxCount = Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100);
  const count = Math.min(500, Math.max(1, Math.min(Number(url.searchParams.get('count')) || 48, maxCount)));
  // GET 不再触发强制同步（写副作用不能挂在读接口上）：请用 POST /api/stickers/sync。
  try {
    const synced = await d.syncStickerLibrary(false);
    const list = d.formatStickerList(synced?.entries ?? d.getStickerEntries(), query, count);
    d.sendJson({ ok: true, ...list, syncedAt: synced?.syncedAt ?? d.getStickerSyncedAt(), fromCache: synced?.fromCache ?? false, writable: d.getStickerStoreWritable() });
  } catch (error) {
    d.sendJson({ ok: false, error: `获取表情失败：${error?.message ?? error}` }, 500);
  }
};

const H1 = async (d) => {
  try {
    const synced = await d.syncStickerLibrary(true);
    d.sendJson({ ok: true, total: synced?.entries?.length ?? d.getStickerEntries().length, syncedAt: synced?.syncedAt ?? d.getStickerSyncedAt() });
  } catch (error) {
    d.sendJson({ ok: false, error: `同步表情失败：${error?.message ?? error}` }, 500);
  }
};

const H2 = async (d) => {
  const body = await d.readBody();
  const stickerId = String(body.stickerId ?? '').trim();
  const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
  const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
  const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
  if (!stickerId) { d.sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return; }
  const entry = d.applyStickerNoteV2(stickerId, note, tags, usage);
  if (!entry) { d.sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404); return; }
  d.sendJson({ ok: true, sticker: entry });
};

const H3 = async (d) => {
  const body = await d.readBody();
  const stickerId = String(body.stickerId ?? '').trim();
  if (!stickerId) { d.sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return; }
  try {
    const entry = await d.setStickerRemarkV2(stickerId, String(body.remark ?? ''));
    d.sendJson({ ok: true, sticker: entry });
  } catch (error) {
    d.sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, 500);
  }
};