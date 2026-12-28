// 整函数搬出：extractImageUrlsFromHtml（32 行，原 src/bridge.js L4344~L4375）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createExtractImageUrlsFromHtml(deps) {
  const MEME_IMG_NOISE_RE = deps.MEME_IMG_NOISE_RE;
  const MEME_IMG_EXT_RE = deps.MEME_IMG_EXT_RE;

  function extractImageUrlsFromHtml(html, baseUrl) {
    const text = String(html || '');
    // 分两档：明确带图片扩展名 / og:image 算强候选；无扩展名的图床链接（img.xxx.com/abc123）
    // 不是废票，只是排后面——真假最终由下载时的魔数校验决定，不在这里一刀切掉。
    const strong = [];
    const weak = [];
    const push = (raw, tier = 'weak', allowNoise = false) => {
      let s = String(raw ?? '').trim();
      if (!s) return;
      s = s.replace(/&amp;/g, '&');
      if (/^(data:|javascript:|blob:|#)/i.test(s)) return;
      let abs;
      let u;
      try { u = new URL(s, baseUrl); abs = u.toString(); } catch { return; }
      if (!/^https?:$/i.test(u.protocol)) return;
      if (!allowNoise && MEME_IMG_NOISE_RE.test(abs)) return;
      if (strong.includes(abs) || weak.includes(abs)) return;
      (tier === 'strong' ? strong : weak).push(abs);
    };
    for (const m of text.matchAll(/<meta[^>]+(?:property|name)\s*=\s*["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>/gi)) {
      const c = /content\s*=\s*["']([^"']+)["']/i.exec(m[0]);
      if (c) push(c[1], 'strong', true);
    }
    for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
      const tag = m[0];
      for (const attr of ['data-original', 'data-src', 'data-lazy-src', 'data-echo', 'src']) {
        const v = new RegExp(attr + '\\s*=\\s*["\']([^"\']+)["\']', 'i').exec(tag);
        if (v) { push(v[1], MEME_IMG_EXT_RE.test(v[1]) ? 'strong' : 'weak'); break; }
      }
    }
    return [...strong, ...weak];
  }

  return extractImageUrlsFromHtml;
}
