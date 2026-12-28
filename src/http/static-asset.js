// 静态资源（大文件、带 ETag 的那类）共用的两个纯函数。
// 2026-12-25 从 console-route-table.js 搬出来：那个文件已到 826 行上限，
// 而这两段逻辑本来就被两个静态资源路由各复制了一份。
//   · ifNoneMatchHits：If-None-Match 是列表，必须逐项比（原来用全等，304 走不到，1.1MB 每次重下）
//   · staticSecHeaders：SECURITY_HEADERS 自带 no-store，静态资源必须剔掉，否则 ETag/缓存全白做

/**
 * HTTP 的 If-None-Match 判定。
 * @param {string|undefined} headerValue 请求头原值，可能是 `"a", "b"` 或 `*`
 * @param {string} etag 我们算出的 ETag
 * @returns {boolean} 命中则该回 304
 */
export function ifNoneMatchHits(headerValue, etag) {
  const raw = String(headerValue || '').trim();
  if (!raw) return false;
  for (const part of raw.split(',')) {
    const t = part.trim();
    if (!t) continue;
    if (t === '*' || t === etag) return true;
  }
  return false;
}

const _secCache = new WeakMap(); // 同一个 SECURITY_HEADERS 对象 → 剔除 cache-control 的副本

/**
 * 去掉 Cache-Control 的安全头（大小写不敏感地删）。
 * @param {object} securityHeaders ctx 传进来的 SECURITY_HEADERS
 * @returns {object} 可直接展开进 writeHead 的头集合
 */
export function staticSecHeaders(securityHeaders) {
  const src = securityHeaders && typeof securityHeaders === 'object' ? securityHeaders : null;
  if (!src) return {};
  const hit = _secCache.get(src);
  if (hit) return hit;
  const out = {};
  for (const k of Object.keys(src)) {
    if (k.toLowerCase() !== 'cache-control') out[k] = src[k];
  }
  _secCache.set(src, out);
  return out;
}
