// 本地表情库三条端点：memes（列/挑）/ save-meme（从消息里收）/ fetch-meme（从 URL 收）。
// （2026-12-14 从 bridge.js 搬出，第二十八刀）
//
// 为什么这三条是一族、而 send-meme 不在这批：这三条只「读索引 / 往库里写」，
// 不碰发消息链路；send-meme 走 sendBurstToQQ + 发送预算 + 出口清洗，依赖 27 个且有真实外发副作用，
// 单独一刀做（漏一个闸的后果是「她乱发表情」，比漏一个读闸严重得多）。
//
// 搬的时候容易丢的四处：
//   ① memes 的闸只有「体系开关 + 工具开关」两条，没有 agentTokenOk / v2SessionAllowed——
//      因为它不改任何状态、也不发消息。别「补齐」成四条，那是改行为。
//   ② save/fetch 的 key 格式校验在体系开关**之后**、token 校验**之前**：
//      先报「已关闭」再报「key 格式」是刻意的顺序（关闭时不该泄露 key 校验细节）。
//   ③ save/fetch 的 catch 一律 400 而不是 500：上游（saveMemeV2/fetchMemeV2）用 throw 表达
//      「这张图取不到/不合规」，是输入问题不是服务端故障。
//   ④ memes 的 pick=1 分支要在空库检查之后：库为空时 pick 也没有可挑的，报 404 让调用方去建索引。
export function createSocialMemeRoutes(d) {
  const routes = {};

  routes['GET /api/socialV2/memes'] = async ({ req, url }) => {
    if (!d.memeEnabled()) { d.sendJson({ ok: false, error: '本地表情库已关闭' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('listMemes')) { d.sendJson({ ok: false, error: '工具未启用：qq_list_memes' }, 403); return; }
    const category = String(url.searchParams.get('category') || '').trim();
    const query = String(url.searchParams.get('query') || '').trim();
    const limit = Number(url.searchParams.get('limit')) || (Number(d.getCfg().socialV2?.memes?.listLimit) || 30);
    const wantPick = String(url.searchParams.get('pick') || '').trim() === '1';
    const idx = d.loadMemeIndex();
    if (!idx.total) {
      d.sendJson({ ok: false, error: '本地表情库为空：请先运行 node scripts/build-meme-index.mjs 生成索引' }, 404);
      return;
    }
    // pick=1：服务端直接挑一张（随机 + 避开最近发过的），给 qq_send_meme 自动选图用。
    if (wantPick) {
      const picked = d.pickMeme({ category, query });
      if (!picked) {
        d.sendJson({ ok: false, error: `没有匹配「${category || ''}${query ? '/' + query : ''}」且可发送的表情，请换关键词或分类` }, 404);
        return;
      }
      d.sendJson({
        ok: true,
        total: idx.total,
        categories: idx.categories || {},
        counts: idx.counts || {},
        matched: 1,
        picked: d.memePublicView(picked),
        memes: [d.memePublicView(picked)]
      });
      return;
    }
    const result = d.searchMemes({ category, query, limit });
    d.sendJson({
      ok: true,
      total: idx.total,
      packCount: (idx.packs || []).length,
      categories: idx.categories || {},
      counts: idx.counts || {},
      matched: result.total,
      truncated: result.truncated,
      memes: result.items
    });
  };

  routes['POST /api/socialV2/save-meme'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const messageId = String(body.messageId ?? '').trim();
    if (!key || !messageId) { d.sendJson({ ok: false, error: 'key 和 messageId 不能为空' }, 400); return; }
    if (!d.memeEnabled()) { d.sendJson({ ok: false, error: '本地表情库已关闭' }, 403); return; }
    if (!/^(group|private):\d+$/.test(key)) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('saveMeme')) { d.sendJson({ ok: false, error: '工具未启用：qq_save_meme' }, 403); return; }
    try {
      const saved = await d.saveMemeV2(key, {
        messageRef: messageId,
        category: body.category,
        label: body.label,
        note: body.note
      });
      d.sendJson({ ok: true, key, duplicated: saved.duplicated, meme: saved.meme, message: saved.message });
    } catch (error) {
      d.log(`[meme] 收藏表情失败 ${key}: ${error?.message ?? error}`);
      d.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
    }
  };

  routes['POST /api/socialV2/fetch-meme'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const targetUrl = String(body.url ?? '').trim();
    if (!key || !targetUrl) { d.sendJson({ ok: false, error: 'key 和 url 不能为空' }, 400); return; }
    if (!d.memeEnabled()) { d.sendJson({ ok: false, error: '本地表情库已关闭' }, 403); return; }
    if (!/^(group|private):\d+$/.test(key)) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('fetchMeme')) { d.sendJson({ ok: false, error: '工具未启用：qq_fetch_meme' }, 403); return; }
    try {
      const saved = await d.fetchMemeV2(key, {
        url: targetUrl,
        category: body.category,
        label: body.label,
        note: body.note
      });
      d.sendJson({ ok: true, key, duplicated: saved.duplicated, meme: saved.meme, message: saved.message });
    } catch (error) {
      d.log(`[meme] 网络取图失败 ${key}: ${error?.message ?? error}`);
      d.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
    }
  };

  return routes;
}