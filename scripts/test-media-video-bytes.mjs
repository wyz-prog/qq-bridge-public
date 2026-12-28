// test-media-video-bytes — 守「她真能取到 QQ 视频的字节」这条链上的两道门。
//
// 为什么要有：2026-12-24 用户报「群里有人发视频，她去私聊说看不到、让我替他看」。
// 查下来不是她不肯看，而是工具在册、ffmpeg 也在，一调就废——两道门叠着：
//   ① 入口鉴权：console-route-table.js 的 agentAllowed 没有 /api/video/，403「该接口仅控制台可用」；
//   ② 字节抓取：视频分支用了只认 PNG/JPEG/GIF/WebP 的 safeFetchBuffer，必抛
//      「抓取内容不是有效图片」，调用方只能落成「（视频获取失败）」。
// 这条用例是静态契约（bridge 不能当库 import，一 require 就起网关/起 MCP），
// 只读源码断言结构，防止将来有人把视频分支改回图片抓取口、或把白名单那条删掉。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readRouteChain } from './lib/bridge-source.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('safe-fetch 同时提供「校验图片」与「只抓字节」两个口子', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'safe-fetch.js')).href);
  assert.strictEqual(typeof mod.safeFetchBuffer, 'function', 'safeFetchBuffer 必须还在（图片路径靠它）');
  assert.strictEqual(typeof mod.safeFetchRawBuffer, 'function', 'safeFetchRawBuffer 是视频字节的唯一正路');
  const src = read('src/safe-fetch.js');
  // 图片校验只许留在 requireImage=true 的那一支；漏了这层，视频字节会被静默判成「不是有效图片」。
  assert.match(src, /fetchBufferGuarded\(urlString, maxBytes, options, false\)/, 'safeFetchRawBuffer 必须走 requireImage=false 的内芯');
  assert.match(src, /if \(requireImage && !looksLikeImageBuffer/, '图片格式校验必须挂在 requireImage 开关上');
});

test('视频分支不许再用只认图片的 safeFetchBuffer', () => {
  const src = read('src/bridge-onebot-image.js');
  const videoBlock = src.slice(src.indexOf("media.kind === 'video'"), src.indexOf("// 表情包"));
  assert.ok(videoBlock.length > 0, '找得到视频分支');
  // 2026-12-25（审查建议 32a4248）：判据从「先试哪个」改成「只认哪个」—— 原来那句
  // `deps.safeFetchRawBuffer || deps.safeFetchBuffer` 的意思是「缺了也能退回去」，
  // 而退回去的结果是视频被判成坏图，症状指向完全相反的地方。现在缺注入必须直接报错。
  assert.match(videoBlock, /const fetchRaw = deps\.safeFetchRawBuffer;/, '视频只走 safeFetchRawBuffer');
  assert.doesNotMatch(videoBlock, /deps\.safeFetchRawBuffer \|\| deps\.safeFetchBuffer/, '不许再静默回退到图片口');
  assert.doesNotMatch(videoBlock, /await safeFetchBuffer\(url, MAX_VIDEO_BYTES\)/, '不许退回裸 safeFetchBuffer');
  // 容器头自判：QQ 的直链后缀经常是 .mp4?xxx 或没有后缀，只能认字节。
  assert.match(videoBlock, /ftyp/, '必须按 ftyp 认 mp4');
});

test('依赖注入把 safeFetchRawBuffer 送到 fetchOneBotImage 手里', () => {
  const src = read('src/bridge-stage-15.js');
  assert.match(src, /safeFetchRawBuffer: scope\.safeFetchRawBuffer \|\| safeFetchRawBuffer/, 'createFetchOneBotImage 的参数表要带它');
  assert.match(src, /import \{[^}]*safeFetchRawBuffer[^}]*\} from '\.\/safe-fetch\.js'/, '并且要从 safe-fetch 导入');
});

test('agent 白名单放行 /api/video/（否则抽帧一调就 403）', () => {
  // 2026-12-27：派发链按语义段搬到 console-route-dispatch-*.js，agent 白名单段落在
  // dispatch-static 里，读单个调用表已找不到。改读整条派发链（readRouteChain 会剥掉各份 import）。
  const src = readRouteChain();
  const start = src.indexOf('const agentAllowed');
  const block = src.slice(start, src.indexOf('if (!agentAllowed)', start));
  assert.match(block, /url\.pathname === '\/api\/video\/frames' && req\.method === 'GET'/, '白名单必须精确放行 /api/video/frames（GET），不许用前缀整段放开');
  assert.match(block, /url\.pathname\.startsWith\('\/api\/images\/'\)/, '图片那条也不许被顺手删掉');
});

test('百炼两档生图实现可被调用（档位声明与实现同进）', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'autonomous', 'autonomous-bailian-image-lib.js')).href);
  assert.strictEqual(typeof mod.resolveBailianConfig, 'function');
  assert.strictEqual(typeof mod.generateBailianImage, 'function');
  const providers = await import(pathToFileURL(path.join(ROOT, 'src', 'autonomous', 'autonomous-image-providers-lib.js')).href);
  for (const id of ['bailian-turbo', 'bailian-plus']) {
    const row = providers.IMAGE_PROVIDERS.find((p) => p.id === id);
    assert.ok(row, `${id} 必须在 providers 表里`);
    assert.strictEqual(row.free, false, `${id} 是计费档，别标成免费`);
  }
});
