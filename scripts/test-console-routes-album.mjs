// 相册端点（/api/album、/api/album/image）搬出后的行为证明。
//
// 这个端点的风险在两处：① 图片接口走 res 二进制通道，content-type / content-length 错了
// 浏览器就是一片白；② 相册文件不存在、sqlite 打不开、坏 ref 坏 tags 都不许把整页拖垮。
// 断言围着这两件事写，不依赖真 sqlite（纯函数喂假 db）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAlbumRoutes, albumPhotos, photoById, imageHeaders } from '../src/console-routes/console-routes-album.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

function tmpWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'album-'));
  return dir;
}

// 真实只读库：图片路由走 openReadOnly，假 db 桩喂不进去，只能落一个真 sqlite 文件。
function seedRealAlbum(world, rows) {
  fs.mkdirSync(path.join(world, 'photos'), { recursive: true });
  const db = new DatabaseSync(path.join(world, 'photos', 'album.sqlite'));
  db.exec('CREATE TABLE photos (id TEXT, savedAt INTEGER, ref TEXT, description TEXT, tags TEXT, data BLOB)');
  const ins = db.prepare('INSERT INTO photos (id,savedAt,ref,description,tags,data) VALUES (?,?,?,?,?,?)');
  for (const r of rows) ins.run(r.id, r.savedAt, r.ref, r.description ?? '', r.tags ?? '[]', r.data);
  db.close();
}

function harness({ withFile = false, invalidSqlite = false, realDb = null } = {}) {
  const world = tmpWorld();
  if (realDb) {
    seedRealAlbum(world, realDb);
  } else if (withFile) {
    fs.mkdirSync(path.join(world, 'photos'), { recursive: true });
    const f = path.join(world, 'photos', 'album.sqlite');
    if (invalidSqlite) fs.writeFileSync(f, '不是 sqlite', 'utf8');
    else fs.writeFileSync(f, '', 'utf8');
  }
  const sent = [];
  const written = [];
  const res = {
    writeHead: (status, headers) => written.push({ status, headers }),
    end: (body) => written.push({ body }),
  };
  const route = createAlbumRoutes({
    sendJson: (b, s) => sent.push({ body: b, status: s || 200 }),
    SECURITY_HEADERS: { 'x-frame-options': 'DENY' },
    worldDir: () => world,
  });
  const run = (req = { method: 'GET' }, url = { pathname: '/api/album', searchParams: new URLSearchParams() }) => route({ req, url, res });
  return { run, sent, written, res };
}

console.log('【路由守卫】');
await ta('非 GET → false', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'POST' }), false);
  assert.equal(h.sent.length, 0);
});
await ta('别的路径 → false（前缀相同也不行）', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'GET' }, { pathname: '/api/album2', searchParams: new URLSearchParams() }), false);
});

console.log('【相册不存在】');
await ta('没有 album.sqlite → 200 + 空清单 + 说明，不抛', async () => {
  const h = harness();
  assert.equal(await h.run(), true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].body.ok, true);
  assert.deepEqual(h.sent[0].body.photos, []);
  assert.equal(h.sent[0].body.total, 0);
  assert.match(h.sent[0].body.note, /album\.sqlite/);
});

console.log('【sqlite 打不开】');
await ta('文件不是合法 sqlite → 500 且带「相册读取失败」', async () => {
  const h = harness({ withFile: true, invalidSqlite: true });
  assert.equal(await h.run(), true);
  assert.equal(h.sent[0].status, 500);
  assert.equal(h.sent[0].body.ok, false);
  assert.match(h.sent[0].body.error, /相册读取失败/);
});

console.log('【清单映射】');
await ta('正常行：ref/tags 解析成结构化字段', async () => {
  const db = {
    prepare: () => ({
      all: () => [{
        id: 'p1', savedAt: 123, description: '海边',
        ref: JSON.stringify({ width: 800, height: 600, bytes: 2048, mediaType: 'image/png' }),
        tags: JSON.stringify(['旅行']),
      }],
    }),
  };
  const photos = albumPhotos(db);
  assert.equal(photos.length, 1);
  assert.equal(photos[0].id, 'p1');
  assert.equal(photos[0].width, 800);
  assert.equal(photos[0].height, 600);
  assert.equal(photos[0].bytes, 2048);
  assert.equal(photos[0].mediaType, 'image/png');
  assert.equal(photos[0].description, '海边');
  assert.deepEqual(photos[0].tags, ['旅行']);
});
await ta('坏 ref / 坏 tags 单行降级：0 与空数组，不影响整本', async () => {
  const db = {
    prepare: () => ({
      all: () => [
        { id: 'a', savedAt: 1, ref: '{坏的', tags: '也不是数组', description: null },
        { id: 'b', savedAt: 2, ref: JSON.stringify({ width: '30' }), tags: JSON.stringify([]) },
      ],
    }),
  };
  const photos = albumPhotos(db);
  assert.equal(photos.length, 2);
  assert.equal(photos[0].width, 0);
  assert.equal(photos[0].bytes, 0);
  assert.equal(photos[0].mediaType, '');
  assert.equal(photos[0].description, '');
  assert.deepEqual(photos[0].tags, []);
  assert.equal(photos[1].width, 30);
});

console.log('【单张查询】');
await ta('id 为空 → undefined（不查库）', async () => {
  let called = 0;
  const db = { prepare: () => { called++; return { get: () => ({}) }; } };
  assert.equal(photoById(db, ''), undefined);
  assert.equal(called, 0);
});
await ta('id 有值 → 走预编译语句拿行', async () => {
  const db = { prepare: () => ({ get: (id) => ({ ref: '{}', data: Buffer.from([1]), id }) }) };
  assert.equal(photoById(db, 'p9').id, 'p9');
});

console.log('【图片响应头】');
await ta('ref 里的 mediaType 是 image/* 就用它', async () => {
  const h = imageHeaders({ ref: JSON.stringify({ mediaType: 'image/webp' }), data: Buffer.alloc(10) }, { 'x-frame-options': 'DENY' });
  assert.equal(h['content-type'], 'image/webp');
  assert.equal(h['content-length'], 10);
  assert.equal(h['cache-control'], 'private, max-age=120');
  assert.equal(h['x-frame-options'], 'DENY');
});
await ta('mediaType 不是 image/* / 坏 ref → 八位流', async () => {
  assert.equal(imageHeaders({ ref: JSON.stringify({ mediaType: 'text/html' }), data: Buffer.alloc(1) }, {})['content-type'], 'application/octet-stream');
  assert.equal(imageHeaders({ ref: '坏的', data: Buffer.alloc(1) }, {})['content-type'], 'application/octet-stream');
  assert.equal(imageHeaders({ ref: JSON.stringify({}), data: Buffer.alloc(1) }, {})['content-type'], 'application/octet-stream');
});

console.log('【图片路由 /api/album/image（真实只读 sqlite）】');
await ta('合法 id → 200 发图本身，content-type 取 ref.mediaType，body 是原二进制（75 行 ||→&& 存活体）', async () => {
  const data = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
  const h = harness({ realDb: [{
    id: 'p7', savedAt: 1700000000,
    ref: JSON.stringify({ mediaType: 'image/png', width: 10, height: 10, bytes: data.length }),
    description: '海边', tags: '["旅行"]', data,
  }] });
  await h.run({ method: 'GET' }, { pathname: '/api/album/image', searchParams: new URLSearchParams('id=p7') });
  assert.equal(h.written[0].status, 200);
  assert.equal(h.written[0].headers['content-type'], 'image/png');
  assert.equal(h.written[0].headers['content-length'], data.length);
  assert.ok(Buffer.from(h.written[1].body).equals(data), 'body 必须是原图字节');
});

await ta('id 缺失 → 404 且文案「相册里没有这张照片」', async () => {
  const h = harness({ realDb: [{ id: 'p7', savedAt: 1, ref: '{}', description: '', tags: '[]', data: Buffer.alloc(1) }] });
  await h.run({ method: 'GET' }, { pathname: '/api/album/image', searchParams: new URLSearchParams() });
  assert.equal(h.sent[0].status, 404);
  assert.equal(h.sent[0].body.error, '相册里没有这张照片');
});

await ta('id 不存在（库里没有这一行）→ 404 同一句文案', async () => {
  const h = harness({ realDb: [{ id: 'p7', savedAt: 1, ref: '{}', description: '', tags: '[]', data: Buffer.alloc(1) }] });
  await h.run({ method: 'GET' }, { pathname: '/api/album/image', searchParams: new URLSearchParams('id=999') });
  assert.equal(h.sent[0].status, 404);
  assert.equal(h.sent[0].body.error, '相册里没有这张照片');
});

await ta('清单路由走真实只读库：photos 列表与 total 一致', async () => {
  const h = harness({ realDb: [{ id: 'p7', savedAt: 1700000000, ref: JSON.stringify({ mediaType: 'image/png', width: 10 }), description: '海边', tags: '["旅行"]', data: Buffer.alloc(1) }] });
  await h.run({ method: 'GET' }, { pathname: '/api/album', searchParams: new URLSearchParams() });
  assert.equal(h.sent[0].body.ok, true);
  assert.equal(h.sent[0].body.total, 1);
  assert.equal(h.sent[0].body.photos[0].id, 'p7');
  assert.equal(h.sent[0].body.photos[0].description, '海边');
});

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);