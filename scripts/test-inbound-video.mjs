// 2026-12-24：入站视频「她看不了」的回归测试。
// 以前三处各断一截：段落抽取不收 video、归一化把 video 拍平成 image、取数口拿 mp4 走图片管线。
// 这里逐段钉死，任何一处被改回去都会红。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { extractMediaFromSegments } from '../src/message-segments.js';
import { createFetchMediaData } from '../src/bridge-media-fetch.js';
import { createFetchOneBotImage } from '../src/bridge-onebot-image.js';

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  ✅ ${name}`); } else { fail += 1; console.log(`  ❌ ${name}${detail ? `（${detail}）` : ''}`); }
}

// ── 1) 段落抽取：video 段必须进 media，且 file/url/fileSize 都留 ─────────────────
console.log('\n[1] 入站段落抽取');
const media = extractMediaFromSegments([
  { type: 'text', data: { text: '看这个' } },
  { type: 'video', data: { file: 'abc123.mp4', url: 'https://multimedia.nt.qq.com.cn/x/abc123.mp4?term=2', file_size: '5242880' } },
]);
check('视频段进了 media', media.length === 1, JSON.stringify(media));
check('kind 是 video（不是被吞掉）', media[0]?.kind === 'video');
check('保留 url（取数口靠它直下）', String(media[0]?.url || '').startsWith('https://'));
check('保留 file 引用', media[0]?.file === 'abc123.mp4');
check('保留 fileSize', String(media[0]?.fileSize) === '5242880');

// ── 2) 取数：视频原样直通，绝不进图片管线 ─────────────────────────────────────
console.log('\n[2] 取数直通');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42', 'latin1'), Buffer.alloc(64, 1)]);
let toModelMediaCalls = 0;
const fetchMediaData = createFetchMediaData({
  fetchFaceMedia: async () => null,
  toModelMedia: async () => { toModelMediaCalls += 1; return { ok: false, error: '不该被调' }; },
  fetchOneBotImage: async (m) => (m.kind === 'video' ? { buffer: MP4, mimeType: 'video/mp4' } : null),
  MAX_MEDIA_COUNT: 10,
  MAX_MEDIA_BYTES: 2 * 1024 * 1024,
});
const out = await fetchMediaData([{ kind: 'video', url: 'https://e/x.mp4', fileSize: '5242880' }]);
check('视频走专分支，不进 toModelMedia', toModelMediaCalls === 0, `toModelMedia 被调 ${toModelMediaCalls} 次`);
check('返回 kind=video 且带 data', out[0]?.kind === 'video' && !!out[0]?.data);
check('data 能还原成原字节', Buffer.from(String(out[0]?.data), 'base64').equals(MP4));
check('mimeType 是 video/mp4', out[0]?.mimeType === 'video/mp4');
check('不再是「获取失败」文案', !String(out[0]?.text || '').includes('获取失败'), String(out[0]?.text || ''));
// 视频不受「一条消息内联总预算」限制（那个预算按图片设计，几 MB 就满）
const outBig = await fetchMediaData([{ kind: 'video', url: 'https://e/big.mp4' }]);
check('视频不被总预算挡掉', !!outBig[0]?.data);

// 2026-12-26（审查建议 0098058）：可选字段由四行展开改成一表驱动后，行为得一样——
// 有值就原样透传（String 化），没值就不留空键。
const outFields = await fetchMediaData([{
  kind: 'video', url: 'https://e/f.mp4', file: 'f.mp4', fileSize: '123', summary: '一段视频',
}]);
check('可选字段 file/fileSize/summary 原样透传', outFields[0]?.file === 'f.mp4'
  && outFields[0]?.fileSize === '123' && outFields[0]?.summary === '一段视频');
check('没有的可选字段不出现空键', !('file' in (outBig[0] || {})) && !('summary' in (outBig[0] || {})));

// ── 3) 取数口：只认视频容器头，不认后缀 ───────────────────────────────────────
console.log('\n[3] 容器头校验');
const mk = (fetched) => createFetchOneBotImage({
  emojiIdFromFileName: () => '',
  emojiCdnCandidates: () => [],
  // 2026-12-25（审查建议 32a4248）：图片口在这里故意返回 null，模拟「只认图片容器」；
  // 视频真路是 safeFetchRawBuffer。实现若偷偷回退到图片口，下面几条会直接红。
  safeFetchBuffer: async () => null,
  safeFetchRawBuffer: async () => ({ buffer: fetched }),
  mimeFromUrl: () => 'application/octet-stream',
  isProbablySafeImageFileRef: () => false,
  base64FromMaybe: () => null,
  log: () => {},
  fs,
  acceptImageBuffer: () => null,
  isSafeLocalMediaPath: () => false,
  isSafeSelfMediaPath: () => false,
  MAX_MEDIA_BYTES: 1024 * 1024,
  bot: { getImage: async () => ({}) },
});
const gotMp4 = await mk(MP4)({ kind: 'video', url: 'https://e/a' });
check('mp4 头放行', !!gotMp4?.buffer && gotMp4.mimeType === 'video/mp4');
const gotJunk = await mk(Buffer.from('<html>404</html>')).call(null, { kind: 'video', url: 'https://e/a' });
check('HTML 冒充视频被拒，带原因返回', !!gotJunk?.error, JSON.stringify(gotJunk));
const noUrl = await mk(MP4)({ kind: 'video', file: 'abc.mp4' });
check('只有 file 引用（无可直下 URL）带原因返回而不是乱取', noUrl?.error === 'QQ 只给了 file 引用，没有可直下的 URL', JSON.stringify(noUrl));

// ── 4) 源码级防回退（三处任一被改回去就红）────────────────────────────────────
console.log('\n[4] 源码级防回退');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const segSrc = fs.readFileSync(path.join(ROOT, 'src', 'message-segments.js'), 'utf8');
check('message-segments 有 video 分支', /seg\.type === 'video'/.test(segSrc));
const domainSrc = fs.readFileSync(path.join(ROOT, 'src', 'social', 'social-media-domain.js'), 'utf8');
check('归一化保留 video 这个 kind', domainSrc.includes("m?.kind === 'video' ? 'video'"));
check('归一化保留 fileSize', domainSrc.includes('item.fileSize'));
const fetchSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-media-fetch.js'), 'utf8');
check('取数有 video 直通分支', fetchSrc.includes("media.kind === 'video'"));
const imgSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge-onebot-image.js'), 'utf8');
check('取图口认 ftyp 容器头', imgSrc.includes("=== 'ftyp'"));
check('视频单独卡 16MB', imgSrc.includes('16 * 1024 * 1024'));
const inspectSrc = fs.readFileSync(path.join(ROOT, 'src', 'console-routes', 'console-routes-media-inspect.js'), 'utf8');
check('抽帧口仍按 data 取字节', inspectSrc.includes('Buffer.from(String(item.data), \'base64\')'));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
assert.ok(fail === 0, `有 ${fail} 条失败`);
process.exit(fail ? 1 : 0);
