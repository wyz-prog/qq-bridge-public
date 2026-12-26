// 从 src/bridge.js 第 14990-15044 行整段搬出（2026-12-13，人工搬：这个端点要走 res 二进制通道，
// 不是纯 sendJson，工具生成的接线签名应付不了）。
//
// 她的相册（控制台「小吉的日常生活 · 相册」页）：只读 dsh-world 自己的 photos/album.sqlite
// （她 keep_photo 收进来的图）。不带 id 返回清单（不含二进制）；带 id 返回那张图本身，
// 给 <img> 直接引用，令牌走 ?token=（bridge.js 里的鉴权已支持 query 参数）。
//
// 搬它的原因：并行线 0037ef7 把这 55 行直接写进了 bridge.js，撞架构棘轮
// （bridge 只留接线，新功能写新模块，ADR-0008），CI 红在「bridge.js 涨了 55 行」。

import fs from 'node:fs';
import path from 'node:path';

function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

// 动态引入：老 Node 没有 node:sqlite，不该因为相册让整个桥接起不来。
async function openReadOnly(albumFile) {
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(albumFile, { readOnly: true });
}

// 清单：一行的坏 ref / 坏 tags 不影响整本相册。
export function albumPhotos(db) {
  const rows = db.prepare('SELECT id,savedAt,ref,description,tags FROM photos ORDER BY rowid DESC').all();
  return rows.map((row) => {
    const ref = parseJson(row.ref, {});
    const tags = parseJson(row.tags, []);
    return {
      id: row.id,
      savedAt: row.savedAt,
      width: Number(ref.width) || 0,
      height: Number(ref.height) || 0,
      bytes: Number(ref.bytes) || 0,
      mediaType: typeof ref.mediaType === 'string' ? ref.mediaType : '',
      description: row.description || '',
      tags: Array.isArray(tags) ? tags : []
    };
  });
}

export function photoById(db, id) {
  return id ? db.prepare('SELECT ref,data FROM photos WHERE id=?').get(id) : undefined;
}

// 坏 ref 就按八位流发（浏览器会当下载，总比 500 好）。
export function imageHeaders(row, securityHeaders) {
  const ref = parseJson(row.ref, {});
  const mediaType = typeof ref.mediaType === 'string' && ref.mediaType.startsWith('image/')
    ? ref.mediaType
    : 'application/octet-stream';
  return {
    'content-type': mediaType,
    'content-length': row.data.length,
    'cache-control': 'private, max-age=120',
    ...securityHeaders,
  };
}

export function createAlbumRoutes(deps) {
  const { sendJson, SECURITY_HEADERS, worldDir } = deps;
  return async function handler({ req, url, res }) {
    if (!(req.method === 'GET' && (url.pathname === '/api/album' || url.pathname === '/api/album/image'))) return false;
    const wantImage = url.pathname === '/api/album/image';
    const albumFile = path.join(worldDir('default'), 'photos', 'album.sqlite');
    if (!fs.existsSync(albumFile)) {
      sendJson({ ok: true, photos: [], total: 0, note: '她的相册还没建出来（世界目录里没有 album.sqlite）' });
      return true;
    }
    let albumDb;
    try {
      albumDb = await openReadOnly(albumFile);
      if (wantImage) {
        const id = String(url.searchParams.get('id') || '').trim();
        const row = photoById(albumDb, id);
        if (!row) {
          sendJson({ ok: false, error: '相册里没有这张照片' }, 404);
          return true;
        }
        res.writeHead(200, imageHeaders(row, SECURITY_HEADERS));
        res.end(row.data);
        return true;
      }
      const photos = albumPhotos(albumDb);
      sendJson({ ok: true, photos, total: photos.length });
    } catch (error) {
      sendJson({ ok: false, error: `相册读取失败: ${error?.message ?? error}` }, 500);
    } finally {
      try { albumDb?.close(); } catch { /* 关不掉不影响本次响应 */ }
    }
    return true;
  };
}