// 第 82 刀：fetchMemeV2（98 行）从 src/bridge.js 整段搬出。
// 原位置 L4897~L4994。函数体逐字保留（含全部历史注释），只改一处接线：
//   memeFetchTimes 由「重新赋值」改为「原地更新」—— 按引用注入后，换数组只会改到局部变量，
//   外层每分钟窗口永远不收缩，取图限流会静默失效（这条不是风格问题，是功能正确性）。
export function createFetchMemeV2(deps) {
  const {
    safeFetch,
    safeFetchBuffer,
    memeEnabled,
    memeFetchCfg,
    memeCollectCfg,
    acceptImageBuffer,
    persistMemeBuffer,
    extractImageUrlsFromHtml,
    MEME_FETCH_MAX_PER_MIN,
    MEME_FETCH_PAGE_MAX_CHARS,
    memeFetchTimes,
  } = deps;

  async function fetchMemeV2(key, options = {}) {
    if (!memeEnabled()) throw new Error('本地表情库已关闭（socialV2.memes.enabled = false）');
    const fcfg = memeFetchCfg();
    if (fcfg.enabled === false) throw new Error('AI 联网取表情已关闭（socialV2.memes.fetch.enabled = false）');
    if (memeCollectCfg().enabled === false) throw new Error('AI 收藏表情已关闭（socialV2.memes.collect.enabled = false）');

    const raw = String(options.url ?? '').trim();
    if (!raw) throw new Error('url 不能为空');
    let parsed;
    try { parsed = new URL(raw); } catch { throw new Error('url 不是合法地址'); }
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('只允许 http / https 地址');

    const now = Date.now();
    // 第 82 刀：原地更新，保持数组引用不变（外部窗口才能真正收缩）
    const freshTimes = memeFetchTimes.filter((t) => now - t < 60000);
    memeFetchTimes.length = 0;
    memeFetchTimes.push(...freshTimes);
    if (memeFetchTimes.length >= MEME_FETCH_MAX_PER_MIN) {
      throw new Error(`取图太频繁了（每分钟最多 ${MEME_FETCH_MAX_PER_MIN} 次），等一下再试`);
    }
    memeFetchTimes.push(now);

    const maxBytes = Number(fcfg.maxBytes) || Number(memeCollectCfg().maxBytes) || 8388608;
    const failures = [];

    // 带 Referer 下载：国内图站普遍做防盗链，裸请求图片 URL 会 403，补上「从哪个页来的」就正常
    // （实测 img.soutula.com：不带 Referer → HTTP 403，带 fabiaoqing.com 作 Referer → 200）。
    // 只透传 Referer 一项，不开放 Cookie/Authorization，safe-fetch 里做了白名单。
    const download = async (u, referer) => {
      const r = await safeFetchBuffer(u, maxBytes, referer ? { referer } : null);
      const accepted = acceptImageBuffer(r.buffer, '网络图片 ');
      if (!accepted) throw new Error('不是有效图片');
      if (accepted.buffer.length > maxBytes) {
        throw new Error(`${(accepted.buffer.length / 1048576).toFixed(1)}MB，超过上限`);
      }
      return { buffer: accepted.buffer, mimeType: accepted.mimeType, url: r.url };
    };

    // ① 先按图片直链下（能给到 .gif/.png 就是一步到位）。Referer 用同域根地址，
    //    这也是浏览器从同站打开的默认行为；不行再裸试一次（有站点恰好相反）。
    let directOrigin = '';
    try { directOrigin = new URL(parsed.toString()).origin + '/'; } catch {}
    for (const ref of [directOrigin, '']) {
      try {
        const img = await download(parsed.toString(), ref);
        return await persistMemeBuffer(key, {
          buffer: img.buffer,
          mimeType: img.mimeType,
          category: options.category,
          label: options.label,
          note: options.note,
          source: '网络',
          sourceUrl: img.url
        });
      } catch (error) {
        failures.push(`直链${ref ? '（带Referer）' : '（裸请求）'}：${error?.message ?? error}`);
      }
    }

    // ② 不是图片就当作网页，从页面里挑图；Referer 用页面自己的地址（防盗链最认这个）。
    let html = '';
    let pageUrl = parsed.toString();
    try {
      const page = await safeFetch(parsed.toString(), MEME_FETCH_PAGE_MAX_CHARS);
      html = page.body || '';
      pageUrl = page.url || pageUrl;
    } catch (error) {
      throw new Error(`这个地址既不是图片也抓不到网页：${failures.join('；')}；页面错误 ${error?.message ?? error}`);
    }
    if (!html) throw new Error(`页面内容为空，可能被反爬拦截了（${failures.join('；')}）`);
    const candidates = extractImageUrlsFromHtml(html, pageUrl).slice(0, 6);
    if (!candidates.length) {
      throw new Error(`页面里没找到可用的图片地址（${failures.join('；')}）；可能是 JS 动态加载、需要登录，或站点限制了抓取——换一个页面，或直接给图片直链`);
    }
    // 总预算：一个候选要试「带 Referer / 裸请求」两遍，6 个候选最坏能拖几分钟。
    // 超过预算就停，宁可直接报失败，也不让 AI 那边干等到超时（它看到的是没有信息量的超时错误）。
    const startedAt = Date.now();
    const FETCH_BUDGET_MS = 90000;
    for (const u of candidates) {
      for (const ref of [pageUrl, '']) {
        if (Date.now() - startedAt > FETCH_BUDGET_MS) {
          throw new Error(`取图超时（已尝试 ${failures.length} 次）：${failures.slice(-2).join('；')}——这个站可能太慢或有反爬，换一个来源`);
        }
        try {
          const img = await download(u, ref);
          return await persistMemeBuffer(key, {
            buffer: img.buffer,
            mimeType: img.mimeType,
            category: options.category,
            label: options.label,
            note: options.note,
            source: '网络',
            sourceUrl: img.url
          });
        } catch (error) {
          failures.push(`${u.slice(0, 80)}${ref ? '（带Referer）' : '（裸请求）'} → ${error?.message ?? error}`);
        }
      }
    }
    throw new Error(`页面里找到 ${candidates.length} 张图，但都下载失败：${failures.slice(-3).join('；')}`);
  }

  return fetchMemeV2;
}
