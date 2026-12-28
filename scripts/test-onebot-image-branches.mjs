// test-onebot-image-branches.mjs —— onebot 取图四条路径的分支直测（2026-12-27）
//
// 背景：createFetchOneBotImage 里那个 148 行的内联入口按「自己发过的本地图 / 视频 URL 直下 /
// 表情 CDN / 网关 get_image」拆成 5 个模块级函数后，覆盖率棘轮报 bridge-onebot-image.js 96%→83%
// —— 拆细后未走到的错误分支占比放大。这些分支全是现场踩过的坑（视频被当成坏图、
// get_image 的 base64 撑爆内存、本地文件超限静默跳过），本来就该有直测，只是以前埋在大函数里没人量到。
//
// 纯本地：全用桩，不连网、不起服务、不写库。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFetchOneBotImage } from '../src/bridge-onebot-image.js';

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const isPng = (buf) => !!buf && buf.length > 8 && buf[1] === 0x50;
const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]);
const MKV_HEAD = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(12)]);
const AVI_HEAD = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI '), Buffer.alloc(4)]);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onebot-image-'));
const bigFile = path.join(tmpRoot, 'big.png');
fs.writeFileSync(bigFile, Buffer.concat([PNG_1PX, Buffer.alloc(64)]));
const notImageFile = path.join(tmpRoot, 'note.png');
fs.writeFileSync(notImageFile, Buffer.from('这不是图片'));

function mkDeps(over = {}) {
  const logs = [];
  const calls = { getImage: [], safeFetchBuffer: [], safeFetchRawBuffer: [] };
  const deps = {
    emojiIdFromFileName: (file) => (String(file ?? '').startsWith('emoji') ? 'e1' : ''),
    emojiCdnCandidates: () => [],
    safeFetchBuffer: async (url) => {
      calls.safeFetchBuffer.push(url);
      if (String(url).includes('bad')) throw new Error('取不到');
      if (String(url).includes('notimage')) return { buffer: Buffer.from('xxxx') };
      return { buffer: PNG_1PX };
    },
    mimeFromUrl: () => 'image/png',
    isProbablySafeImageFileRef: () => true,
    base64FromMaybe: () => null,
    log: (...args) => logs.push(args.join(' ')),
    fs,
    acceptImageBuffer: (buf, label = '') => (isPng(buf) ? { buffer: buf, mimeType: 'image/png', label } : null),
    isSafeLocalMediaPath: () => false,
    isSafeSelfMediaPath: () => false,
    MAX_MEDIA_BYTES: 32,
    bot: {
      getImage: async (args) => {
        calls.getImage.push(args);
        return {};
      },
    },
    ...over,
  };
  return { deps, logs, calls };
}

// ── ① 她自己发过的本地图 ───────────────────────────────────────────────
{
  const { deps, logs } = mkDeps({
    isSafeSelfMediaPath: (p) => String(p).startsWith(tmpRoot),
    MAX_MEDIA_BYTES: 16,
  });
  const fetchIt = createFetchOneBotImage(deps);
  check('本地图超限 → 记日志并回落（不返回字节）',
    (await fetchIt({ kind: 'image', localPath: bigFile })) === null
      && logs.some((l) => l.includes('本地图片文件超限')));

  const { deps: d2, logs: l2 } = mkDeps({
    isSafeSelfMediaPath: (p) => String(p).startsWith(tmpRoot),
    MAX_MEDIA_BYTES: 4 * 1024 * 1024,
  });
  check('本地图不是有效图片 → 记日志走网关',
    (await createFetchOneBotImage(d2)({ kind: 'image', localPath: notImageFile })) === null
      && l2.some((l) => l.includes('不是有效图片，改走网关')));

  const { deps: d3, logs: l3 } = mkDeps({
    isSafeSelfMediaPath: () => true,
    MAX_MEDIA_BYTES: 4 * 1024 * 1024,
  });
  const missing = path.join(tmpRoot, 'gone', 'x.png');
  check('本地图读不出来 → 记日志不抛',
    (await createFetchOneBotImage(d3)({ kind: 'image', localPath: missing })) === null
      && l3.some((l) => l.includes('读取失败')));
}

// ── ② 视频段：只走 URL 直下 + 容器头判定 ───────────────────────────────
{
  const { deps } = mkDeps();
  const fetchIt = createFetchOneBotImage(deps);
  const noUrl = await fetchIt({ kind: 'video', file: 'abc' });
  check('视频只有 file 引用 → 带原因返回', noUrl?.error?.includes('没有可直下的 URL'), JSON.stringify(noUrl));

  const { deps: d2 } = mkDeps({ safeFetchRawBuffer: undefined });
  const noPort = await createFetchOneBotImage(d2)({ kind: 'video', url: 'https://x/v.mp4' });
  check('缺 safeFetchRawBuffer → 明确报注入缺失（不退化成图片口）',
    noPort?.error?.includes('safeFetchRawBuffer'), JSON.stringify(noPort));

  const mkRaw = (buf, throwMsg) => async () => {
    if (throwMsg) throw new Error(throwMsg);
    return { buffer: buf };
  };
  const { deps: d3 } = mkDeps({ safeFetchRawBuffer: mkRaw(Buffer.alloc(0)) });
  check('视频下回来是空字节', (await createFetchOneBotImage(d3)({ kind: 'video', url: 'https://x/v.mp4' }))?.error?.includes('空字节'));

  const { deps: d4, logs: l4 } = mkDeps({ safeFetchRawBuffer: mkRaw(Buffer.alloc(64)), MAX_VIDEO_BYTES: 32 });
  const over = await createFetchOneBotImage(d4)({ kind: 'video', url: 'https://x/v.mp4' });
  check('视频超限 → 报 MB 上限并记日志',
    over?.error?.includes('上限') && l4.some((l) => l.includes('视频超限')), JSON.stringify(over));

  const { deps: d5 } = mkDeps({ safeFetchRawBuffer: mkRaw(Buffer.from('not a video at all')) });
  const bad = await createFetchOneBotImage(d5)({ kind: 'video', url: 'https://x/v.mp4' });
  check('容器头不符 → 拒绝并报头部', bad?.error?.includes('不是视频容器'), JSON.stringify(bad));

  const cases = [
    [MP4_HEAD, 'video/mp4'],
    [MKV_HEAD, 'video/x-matroska'],
    [AVI_HEAD, 'video/x-msvideo'],
  ];
  for (const [head, mime] of cases) {
    const { deps: dv } = mkDeps({ safeFetchRawBuffer: mkRaw(head) });
    const got = await createFetchOneBotImage(dv)({ kind: 'video', url: 'https://x/v.mp4' });
    check(`容器头认出 ${mime}`, got?.mimeType === mime && got?.buffer?.length === head.length, String(got?.mimeType));
  }

  const { deps: d6 } = mkDeps({ safeFetchRawBuffer: mkRaw(null, '网络断了') });
  const threw = await createFetchOneBotImage(d6)({ kind: 'video', url: 'https://x/v.mp4' });
  check('视频下载抛错 → 转成 error 返回', threw?.error?.includes('下载失败'), JSON.stringify(threw));
}

// ── ③④ 表情 / 图片：URL 与 get_image 两条路 ─────────────────────────────
{
  const { deps, calls } = mkDeps();
  const got = await createFetchOneBotImage(deps)({ kind: 'image', url: 'https://x/a.png' });
  check('非表情先走 get_image、再回落 URL：URL 命中即返回字节',
    !!got?.buffer && calls.safeFetchBuffer.length === 1, JSON.stringify(calls));

  const { deps: d2 } = mkDeps({
    emojiCdnCandidates: () => ['https://cdn/emoji.png'],
  });
  const sticker = await createFetchOneBotImage(d2)({ kind: 'sticker', emojiId: 'e1' });
  check('表情优先走 CDN（URL 一步命中）', !!sticker?.buffer);

  const { deps: d3, logs: l3 } = mkDeps({
    base64FromMaybe: (v) => (typeof v === 'string' ? v : null),
    bot: { getImage: async () => ({ data: Buffer.concat([Buffer.alloc(64), PNG_1PX]).toString('base64') }) },
    MAX_MEDIA_BYTES: 8,
  });
  const viaBase64 = await createFetchOneBotImage(d3)({ kind: 'image', file: 'srv://a.png' });
  check('get_image 的 base64 超限 → 跳过并记日志（不 Buffer.from 撑爆内存）',
    viaBase64 === null && l3.some((l) => l.includes('base64 超限')), String(viaBase64));

  const { deps: d4 } = mkDeps({
    base64FromMaybe: (v) => (typeof v === 'string' ? v : null),
    bot: { getImage: async () => ({ data: PNG_1PX.toString('base64') }) },
    MAX_MEDIA_BYTES: 4 * 1024 * 1024,
  });
  const ok64 = await createFetchOneBotImage(d4)({ kind: 'image', file: 'srv://b.png' });
  check('get_image 的 base64 在限额内 → 命中', !!ok64?.buffer);

  const { deps: d5 } = mkDeps({
    bot: { getImage: async () => ({ url: 'https://gw/x.png' }) },
  });
  const viaUrl = await createFetchOneBotImage(d5)({ kind: 'image', file: 'srv://c.png' });
  check('get_image 只给 url → 走 safeFetchBuffer 取回', !!viaUrl?.buffer);

  const { deps: d6, logs: l6 } = mkDeps({
    bot: { getImage: async () => ({ file: bigFile }) },
    isSafeLocalMediaPath: () => true,
    MAX_MEDIA_BYTES: 8,
  });
  const localBig = await createFetchOneBotImage(d6)({ kind: 'image', file: 'srv://d.png' });
  check('get_image 给本地文件且超限 → 跳过并记日志',
    localBig === null && l6.some((l) => l.includes('本地图片文件超限')), String(localBig));

  const { deps: d7, logs: l7 } = mkDeps({
    bot: { getImage: async () => { throw new Error('网关炸了'); } },
  });
  const boom = await createFetchOneBotImage(d7)({ kind: 'image', file: 'srv://e.png' });
  check('get_image 抛错 → 收进 failures、最终返回 null 并记失败摘要',
    boom === null && l7.some((l) => l.includes('获取失败')), String(boom));

  const { deps: d8, calls: c8 } = mkDeps();
  const kindless = await createFetchOneBotImage(d8)({ kind: 'audio', url: 'https://x/a.mp3' });
  check('kind 既不是 image 也不是 sticker → 不进 get_image',
    c8.getImage.length === 0 && !!kindless?.buffer, `getImage ${c8.getImage.length} 次`);

  const { deps: d9 } = mkDeps({ emojiCdnCandidates: () => ['https://cdn/bad.png'] });
  const badSticker = await createFetchOneBotImage(d9)({ kind: 'sticker', emojiId: 'e1' });
  check('表情 CDN 失败 → failures 有记录、返回 null（不再回网关拿）', badSticker === null);
}

fs.rmSync(tmpRoot, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
