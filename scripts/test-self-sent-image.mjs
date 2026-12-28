// test-self-sent-image.mjs —— 她自己发出去的图，她自己能不能再看（2026-12-24）
//
// 现场：她在群里发了一张 AI 生成图，过一会儿想「我刚才发的那张」，调
// qq_get_message_images(自己的 messageId) 拿到「该消息没有可读取的图片/表情元数据」。
// 根因两层：
//   ① 写：bridge-deliver-generated-image-v2.js 与 console-routes-media-send.js 的自述气泡
//      都是 media: [] / hasMedia: false，只留一句「[图片:AI生成]」；
//   ② 读：bridge-onebot-image.js 的 fetchOneBotImage 根本不认识本机路径，
//      只认入站缓存（snowluma homeDir）。
// 修法：写侧记 {kind:'image', localPath}，读侧先按白名单 roots 读本机文件。
// 这个测试锁三件事：白名单外一律拒绝、白名单内真能读出来、写侧真的带上了本地路径。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIsSafeSelfMediaPath } from '../src/bridge-is-safe-local-media-path.js';
import { createFetchOneBotImage } from '../src/bridge-onebot-image.js';

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// 真 png（1x1），避免 acceptImageBuffer 判成「不是有效图片」
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'self-media-'));
const generatedDir = path.join(tmpRoot, 'generated');
const albumDir = path.join(tmpRoot, 'album-out');
const outsideDir = path.join(tmpRoot, 'outside');
for (const d of [generatedDir, albumDir, outsideDir]) fs.mkdirSync(d, { recursive: true });
const inGenerated = path.join(generatedDir, 'img-abc.png');
const inAlbum = path.join(albumDir, 'photo-1.png');
const outside = path.join(outsideDir, 'secret.png');
for (const f of [inGenerated, inAlbum, outside]) fs.writeFileSync(f, PNG_1PX);

const isSafeSelfMediaPath = createIsSafeSelfMediaPath({
  fs, path, roots: [generatedDir, albumDir],
});

// 1) 白名单语义
check('生成图目录内的图放行', isSafeSelfMediaPath(inGenerated) === true);
check('相册目录内的图放行', isSafeSelfMediaPath(inAlbum) === true);
check('白名单外的路径一律拒绝', isSafeSelfMediaPath(outside) === false);
check('不存在的路径拒绝（不抛错）', isSafeSelfMediaPath(path.join(generatedDir, 'nope.png')) === false);
check('空值拒绝', isSafeSelfMediaPath('') === false && isSafeSelfMediaPath(null) === false);
check('目录本身也命中（只拿来判文件，真读目录会 EISDIR 回落网关）',
  isSafeSelfMediaPath(generatedDir) === true, '目录 realpath 等于 root，按 startsWith 规则算命中');

// 1b) 2026-12-25 老大选了 A 案：她的 playground 也进白名单（截屏要能发到 QQ）。
// 但那个目录里还躺着 29 个她自己的 .md 便签/日志——只按目录放行等于把笔记也变成可外发。
// 这里锁死：加了 allowExt 之后，图出得去，md 出不去。
const playDir = path.join(tmpRoot, 'playground');
fs.mkdirSync(playDir, { recursive: true });
const shotPng = path.join(playDir, 'shot-1.png');
const noteMd = path.join(playDir, 'note-1.md');
fs.writeFileSync(shotPng, PNG_1PX);
fs.writeFileSync(noteMd, '# 她自己的便签\n');
const withPlayground = createIsSafeSelfMediaPath({
  fs, path,
  roots: [generatedDir, albumDir, playDir],
  allowExt: '\\.(png|jpe?g|gif|webp|bmp)$',
});
check('playground 里的截图能发', withPlayground(shotPng) === true);
check('playground 里的便签 md 发不出去', withPlayground(noteMd) === false);
check('没加 allowExt 时保持老行为（只判目录）', isSafeSelfMediaPath(shotPng) === false,
  '老实例的 roots 里没有 playground，所以照样拒');
const dirOnly = createIsSafeSelfMediaPath({ fs, path, roots: [playDir] });
check('不传 allowExt 时不看后缀（向后兼容）', dirOnly(noteMd) === true);

// 1c) 后缀闸必须按 realpath 判：软链 shot-fake.png -> note-1.md 不能靠名字混过去。
const fakeLink = path.join(playDir, 'shot-fake.png');
let linkMade = false;
try { fs.symlinkSync(noteMd, fakeLink); linkMade = true; } catch { linkMade = false; }
if (linkMade) {
  check('软链改后缀也绕不过（按 realpath 判后缀）', withPlayground(fakeLink) === false);
} else {
  // 建不了软链就不算一条通过——skip 记成 pass 会把测试数虚报。
  console.log('- 软链用例跳过（当前环境不允许建符号链接），不计入通过数');
}

// 2) 读侧：带 localPath 的 self media 真能读出来，且不碰网关
const botCalls = [];
const fetchOneBotImage = createFetchOneBotImage({
  emojiIdFromFileName: () => '',
  emojiCdnCandidates: () => [],
  safeFetchBuffer: async () => { throw new Error('不该走网络'); },
  mimeFromUrl: () => 'image/png',
  isProbablySafeImageFileRef: () => true,
  base64FromMaybe: () => null,
  log: () => {},
  fs,
  acceptImageBuffer: (buf, label = '') => (buf && buf.length > 8 && buf[1] === 0x50
    ? { buffer: buf, mimeType: 'image/png', label }
    : null),
  isSafeLocalMediaPath: () => false,
  isSafeSelfMediaPath,
  MAX_MEDIA_BYTES: 4 * 1024 * 1024,
  bot: { getImage: async (args) => { botCalls.push(args); return {}; } },
});

const got = await fetchOneBotImage({ kind: 'image', localPath: inGenerated });
check('自己的生成图能取回字节', !!got && got.buffer && got.buffer.equals(PNG_1PX));
check('取回时没去打网关 get_image', botCalls.length === 0, `get_image 调用 ${botCalls.length} 次`);

const gotAlbum = await fetchOneBotImage({ kind: 'image', localPath: inAlbum });
check('自己的相册图也能取回', !!gotAlbum && gotAlbum.buffer && gotAlbum.buffer.equals(PNG_1PX));

const gotOutside = await fetchOneBotImage({ kind: 'image', localPath: outside });
check('白名单外的本地路径不会被读（回落网关且未取到）', gotOutside === null, String(gotOutside));

// 3) 写侧：自述气泡真的带上了本地路径（源码级守卫，防有人把 media 改回空数组）
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const genSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-deliver-generated-image-v2.js'), 'utf8');
check('生成图气泡记了 localPath', genSrc.includes('localPath: String(sentImg.file)'));
check('生成图气泡 hasMedia 跟着文件走', genSrc.includes('hasMedia: !!sentImg.file'));
const routeSrc = fs.readFileSync(path.join(ROOT, 'src', 'console-routes', 'console-routes-media-send.js'), 'utf8');
// 2026-12-28：pushSelfBubble 等四个公共件搬到了 console-routes/media-send-shared.js（主文件 787/800 行）。
// 断言关心的仍是「这个契约在不在」，所以跟着搬：只改读取的锚点文件，判据不变。
const sharedSrc = fs.readFileSync(path.join(ROOT, 'src', 'console-routes', 'media-send-shared.js'), 'utf8');
check('相册图发出后也记历史（带 localPath）', routeSrc.includes("localPath: String(sentPhoto.path)"));
check('pushSelfBubble 支持 media 入参', /function pushSelfBubble\(d, st, \{ messageId, text, sticker, media \}\)/.test(sharedSrc));

fs.rmSync(tmpRoot, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
