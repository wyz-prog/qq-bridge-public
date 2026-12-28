// 「把图片字节交给模型」的两条端点：sticker-image（收藏表情）/ self-image（AI 形象）。
// （2026-12-14 从 bridge.js 搬出，第二十七刀）
//
// 为什么是一族：这两条是仅有的两个「返回体里必须带 image.data（base64）」的 GET，
// 它们不是给人看的，是给模型看的。搬出时必须保住三件事，任何一件丢了模型就「看不见图」而接口仍 200：
//   ① 像素上限检查放在编码前（dims.width * dims.height > MAX_MEDIA_PIXELS），
//      先拦再转 base64，否则一张巨图会先吃掉内存再被拒；
//   ② 走 toModelMedia 而不是自己拼字符串：动图要拼成一张静帧、超限要降采样，
//      这些规则只在 toModelMedia 里；直接 base64 会让模型收到「描述」而不是图；
//   ③ prep.ok 为假要报 413 并把 prep.error 带出去，不能静默返回 ok:true。
// self-image 是唯一不经过 toModelMedia 的（本地 PNG 本来就小），但 mimeType 兜底不能省。
import fs from 'node:fs';
import path from 'node:path';

export function createSocialMediaRoutes(d) {
  const routes = {};

  routes['GET /api/socialV2/sticker-image'] = async ({ req, url }) => {
    if (!d.stickerEnabled()) { d.sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return; }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const stickerId = String(url.searchParams.get('stickerId') ?? '').trim();
    if (!key || !stickerId) { d.sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getStickerImage')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_sticker_image' }, 403); return; }
    try {
      const entry = await d.getStickerImageData(stickerId);
      const fetched = await d.safeFetchBuffer(entry.url, d.maxMediaBytes);
      const dims = d.getImageDimensions(fetched.buffer);
      if (dims && dims.width * dims.height > d.maxMediaPixels) {
        d.sendJson({ ok: false, error: `表情图片像素超限（${dims.width}x${dims.height}），已拒绝` }, 400);
        return;
      }
      const mimeType = d.mimeFromBuffer(fetched.buffer) || d.mimeFromUrl(entry.url);
      // 这是「把图字节交给工具」的出口（返回体里必须有 image.data），
      // 和 fetchMediaData 同理：动图保持拼图，不能换成没有 buffer 的文字转述。
      const prep = await d.toModelMedia(fetched.buffer, mimeType, `收藏表情 ${entry.id}`, { video: false });
      if (!prep.ok) {
        d.sendJson({ ok: false, error: `表情图片无法提供给模型：${prep.error}` }, 413);
        return;
      }
      d.sendJson({
        ok: true,
        key,
        sticker: {
          id: entry.id,
          desc: entry.desc || '',
          localNote: entry.localNote || '',
          tags: entry.tags || [],
          url: entry.url,
          md5: entry.md5
        },
        image: {
          mimeType: prep.mimeType,
          data: prep.buffer.toString('base64'),
          ...(prep.localPath ? { localPath: prep.localPath } : {})
        },
        ...(prep.note ? { note: prep.note } : {})
      });
    } catch (error) {
      d.sendJson({ ok: false, error: `获取表情图片失败：${error?.message ?? error}` }, 500);
    }
  };

  routes['GET /api/socialV2/self-image'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getSelfImage')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_self_image' }, 403); return; }
    const selfPath = path.join(d.root, 'assets', 'deepseek娘.png');
    try {
      // readSelfImage 可注入：不注入时就是「existsSync 判 404、readFileSync 读字节」原行为。
      // 抽成注入点的唯一理由是单元测试不该依赖仓库里真有一张 assets/deepseek娘.png——
      // 那张图缺失时测出来的「404 正确」是假绿。
      const got = d.readSelfImage
        ? d.readSelfImage(selfPath)
        : (() => (fs.existsSync(selfPath) ? { buffer: fs.readFileSync(selfPath) } : { missing: true }))();
      if (got.missing) { d.sendJson({ ok: false, error: '未找到 AI 形象图片 assets/deepseek娘.png' }, 404); return; }
      const mimeType = d.mimeFromBuffer(got.buffer) || 'image/png';
      d.sendJson({ ok: true, key, image: { mimeType, data: got.buffer.toString('base64') } });
    } catch (error) {
      d.sendJson({ ok: false, error: `读取 AI 形象图片失败：${error?.message ?? error}` }, 500);
    }
  };

  return routes;
}