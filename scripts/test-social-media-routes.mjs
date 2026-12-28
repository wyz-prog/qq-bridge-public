// 「把图给模型看」两端点（sticker-image / self-image）行为测试。
// 盯的是四处「接口 200、模型却看不见图」的静默错：
//   ① 像素上限检查被挪到 base64 之后 → 巨图先吃内存再被拒
//   ② toModelMedia 返回 !ok 被当成成功 → 模型收到空 image
//   ③ sticker 字段用 ?? 而非 || → desc/localNote 变成 null，模型看到 "null"
//   ④ self-image 的 mime 兜底被省 → 浏览器/模型按错误格式解码
import assert from 'node:assert/strict';
import { createSocialMediaRoutes } from '../src/console-routes/console-routes-social-media.js';

let pass = 0;
async function okAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);

function mk(over = {}) {
  const calls = { send: [], fetched: [], media: [], dims: 0 };
  const d = {
    sendJson: (body, status) => calls.send.push({ body, status: status ?? 200 }),
    stickerEnabled: () => over.enabled !== false,
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (name) => !(over.tools && over.tools[name] === false),
    getStickerImageData: async (id) => {
      if (over.stickerMissing) throw new Error(`找不到表情 ${id}`);
      return { id, desc: over.desc, localNote: over.localNote, tags: over.tags, url: 'https://x/a.gif', md5: 'm', ...(over.entry || {}) };
    },
    safeFetchBuffer: async (url, max) => {
      calls.fetched.push([url, max]);
      if (over.fetchThrows) throw new Error('fetch boom');
      return { buffer: PNG };
    },
    getImageDimensions: () => {
      calls.dims += 1;
      return over.dims === undefined ? { width: 10, height: 10 } : over.dims;
    },
    toModelMedia: async (buf, mime) => {
      calls.media.push([buf, mime]);
      if (over.prepFail) return { ok: false, error: 'too many frames' };
      return { ok: true, mimeType: mime || 'image/png', buffer: PNG, ...(over.prep || {}) };
    },
    // 不能用 ?? 也不能用 ||：要能显式返回 null（模拟「探测不出」）
    mimeFromBuffer: () => (Object.hasOwn(over, 'mimeBuf') ? over.mimeBuf : 'image/png'),
    mimeFromUrl: () => 'image/gif',
    root: over.root || '/srv/\fake-root',
    maxMediaBytes: 5_000_000,
    maxMediaPixels: 40_000_000,
    readSelfImage: over.readSelfImage,
  };
  return { routes: createSocialMediaRoutes(d), calls };
}

const req = (method, path, headers = {}) => ({ req: { method, headers }, url: new URL(`http://localhost${path}`) });
const TOKEN = { 'x-agent-token': 'good' };

console.log('闸门');

await okAsync('表情体系关闭：sticker-image 403', async () => {
  const { routes, calls } = mk({ enabled: false });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s'));
  assert.equal(calls.send[0].status, 403);
  assert.equal(calls.fetched.length, 0);
});

await okAsync('缺 stickerId：400，不发起抓取', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.fetched.length, 0);
});

await okAsync('只有 key 空、stickerId 有：仍 400', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 400);
});

await okAsync('工具未启用：403 且报工具名', async () => {
  const { routes, calls } = mk({ tools: { getStickerImage: false } });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].body.error, '工具未启用：qq_get_sticker_image');
});

await okAsync('self-image 缺 key：400', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/self-image'](req('GET', '/api/socialV2/self-image', TOKEN));
  assert.equal(calls.send[0].status, 400);
});

await okAsync('self-image 会话不允许：403', async () => {
  const { routes, calls } = mk({ sessionAllowed: false });
  await routes['GET /api/socialV2/self-image'](req('GET', '/api/socialV2/self-image?key=k', TOKEN));
  assert.equal(calls.send[0].status, 403);
});

console.log('sticker-image 媒体出口');

await okAsync('像素超限：400，且像素检查发生在 toModelMedia 之前', async () => {
  const { routes, calls } = mk({ dims: { width: 9000, height: 9000 } });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.match(calls.send[0].body.error, /像素超限/);
  assert.equal(calls.media.length, 0);
});

await okAsync('取不到尺寸（null）：不因像素判断误拒，继续转换', async () => {
  const { routes, calls } = mk({ dims: null });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 200);
  assert.equal(calls.media.length, 1);
});

await okAsync('像素恰好等于上限：不拒（判据是「超限」不是「达到」）', async () => {
  const { routes, calls } = mk({ dims: { width: 5000, height: 8000 } }); // 4000 万 = maxMediaPixels
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 200);
  assert.equal(calls.media.length, 1);
});

await okAsync('像素超上限一个点：拒', async () => {
  const { routes, calls } = mk({ dims: { width: 5000, height: 8001 } }); // 4000.5 万
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.media.length, 0);
});

await okAsync('toModelMedia 失败：413 且把 prep.error 带出去', async () => {
  const { routes, calls } = mk({ prepFail: true });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 413);
  assert.match(calls.send[0].body.error, /too many frames/);
});

await okAsync('成功：image.data 是 base64，mime 取 buffer 探测值', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  const b = calls.send[0].body;
  assert.equal(b.ok, true);
  assert.equal(b.key, 'k');
  assert.equal(b.image.mimeType, 'image/png');
  assert.equal(b.image.data, PNG.toString('base64'));
});

await okAsync('buffer 探测不出 mime：回落到 URL 推断（gif）', async () => {
  const { routes, calls } = mk({ mimeBuf: null });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].body.image.mimeType, 'image/gif');
});

await okAsync('sticker 字段缺失时补空串/空数组，不是 null（模型会念出 "null"）', async () => {
  const { routes, calls } = mk({ desc: undefined, localNote: undefined, tags: undefined });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  const s = calls.send[0].body.sticker;
  assert.equal(s.desc, '');
  assert.equal(s.localNote, '');
  assert.deepEqual(s.tags, []);
});

await okAsync('prep 带 localPath / note 时才透传，不凭空塞空字段', async () => {
  const a = mk();
  await a.routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal('localPath' in a.calls.send[0].body.image, false);
  assert.equal('note' in a.calls.send[0].body, false);
  const b = mk({ prep: { localPath: '/tmp/x.png', note: '已降采样' } });
  await b.routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(b.calls.send[0].body.image.localPath, '/tmp/x.png');
  assert.equal(b.calls.send[0].body.note, '已降采样');
});

await okAsync('抓取抛错：500 且带原因', async () => {
  const { routes, calls } = mk({ fetchThrows: true });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.equal(calls.send[0].status, 500);
  assert.match(calls.send[0].body.error, /fetch boom/);
});

await okAsync('表情不存在：500（上游抛错走 catch），不是 404 也不是 200', async () => {
  const { routes, calls } = mk({ stickerMissing: true });
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=nope', TOKEN));
  assert.equal(calls.send[0].status, 500);
  assert.match(calls.send[0].body.error, /nope/);
});

await okAsync('抓取时带上 MAX_MEDIA_BYTES 上限（不能传 undefined）', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/sticker-image'](req('GET', '/api/socialV2/sticker-image?key=k&stickerId=s', TOKEN));
  assert.deepEqual(calls.fetched[0], ['https://x/a.gif', 5_000_000]);
});

console.log('self-image');

await okAsync('文件不存在：404', async () => {
  const { routes, calls } = mk({ readSelfImage: () => ({ missing: true }) });
  await routes['GET /api/socialV2/self-image'](req('GET', '/api/socialV2/self-image?key=k', TOKEN));
  assert.equal(calls.send[0].status, 404);
  assert.match(calls.send[0].body.error, /deepseek娘\.png/);
});

await okAsync('读取抛错：500', async () => {
  const { routes, calls } = mk({ readSelfImage: () => { throw new Error('EACCES'); } });
  await routes['GET /api/socialV2/self-image'](req('GET', '/api/socialV2/self-image?key=k', TOKEN));
  assert.equal(calls.send[0].status, 500);
  assert.match(calls.send[0].body.error, /EACCES/);
});

await okAsync('mime 探测不出时兜底 image/png（不能是 undefined）', async () => {
  const { routes, calls } = mk({ readSelfImage: () => ({ buffer: PNG }), mimeBuf: null });
  await routes['GET /api/socialV2/self-image'](req('GET', '/api/socialV2/self-image?key=k', TOKEN));
  assert.equal(calls.send[0].body.image.mimeType, 'image/png');
  assert.equal(calls.send[0].body.image.data, PNG.toString('base64'));
});

await okAsync('两条路由都注册了', async () => {
  const { routes } = mk();
  assert.deepEqual(Object.keys(routes).sort(), ['GET /api/socialV2/self-image', 'GET /api/socialV2/sticker-image']);
});

console.log(`\n${pass} 条通过`);