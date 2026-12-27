// 图片落盘通道回归用例（2026-11-14）
//
// 守护对象：案例 20261114-private-image-projection-placeholder
// —— 私聊里模型看不见图，根因是 DSH 的工具结果投影把 image block 换成占位符。
//    修法是「归一化后落盘 + 把绝对路径写进工具文本 + 指引 vision_describe 去读」。
//
// 为什么不 import 真代码：src/bridge.js 一 require 就会起网关/读 config，不能当库引入；
// src/mcp-snowluma-safe.js 是 MCP server 进程入口，同理。所以本用例是【静态契约测试】——
// 它守的是「修复的四处关键结构还在、顺序还对」，不替代真机链路验证
// （真机验证见案例正文的验证表：接口回 localPath → MCP 文本带路径 → 视觉后端能读出画面）。
//
// 它挡得住的那类重犯：bridge.js 有 1.6MB，这段逻辑被后来重写/合并时「顺手删掉」或
// 「把落盘挪到归一化之前」（顺序反了就是另一张图），跑一遍这里就会红。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAllSrc } from './_src-all.mjs';
import { listSrcFiles } from './lib/src-files.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

// 2026-12-16：图片落盘与「本地路径」指引已随 console 路由/视觉模块搬家，
// 只读 bridge.js 会四条全红。静态契约按原意扫全 src。
const bridge = readAllSrc();
// 2026-12-16：MCP 工具实现已拆到 src/mcp-snowluma-tools-*.mjs（media/memes/voice…），
// 只读 mcp-snowluma-safe.js 会漏掉「本地路径」标记与 localPaths/framePaths 三处出口。
// 这里读「mcp-snowluma 全家族」，语义与原断言一致。
const mcp = listSrcFiles(path.join(ROOT, 'src'))
  .filter((p) => /mcp-snowluma.*\.(js|mjs)$/.test(path.basename(p)))
  .map((p) => fs.readFileSync(p, 'utf8'))
  .join('\n');

/* ---------------------------------------------------------------- bridge.js */
console.log('\n【bridge：落盘位置与命名】');
check('存在 MEDIA_CACHE_DIR 常量', /const MEDIA_CACHE_DIR\s*=/.test(bridge));
check('落在 STATE_DIR 下的 agents/media-cache',
  // 【2026-12-19】常量已搬进 src/bridge-stage-05.js 且带 scope. 前缀，正则放宽到可选 scope.。
  /(?:scope\.)?MEDIA_CACHE_DIR\s*=\s*path\.join\(\s*(?:scope\.)?STATE_DIR\s*,\s*'agents'\s*,\s*'media-cache'\s*\)/.test(bridge),
  '目录必须留在 QQ 会话 cwd 内，否则 vision_describe 的 fs.resolve 会越界');
check('用 sha256 做内容寻址', /createHash\('sha256'\)/.test(bridge));
check('文件名取哈希前 32 位', /digest\('hex'\)\.slice\(0,\s*32\)/.test(bridge));
check('同尺寸已存在则直接复用（不重写盘）',
  /statSync\(abs\)\.size\s*===\s*buffer\.length/.test(bridge));

console.log('\n【bridge：归一化必须先于落盘】');
const iNorm = bridge.indexOf('normalizeImageForModel(buffer, mimeType');
const iCache = bridge.indexOf('cacheModelMedia(out.buffer, out.mimeType)');
check('toModelMedia 里确实调了 normalizeImageForModel', iNorm > 0);
check('toModelMedia 里确实调了 cacheModelMedia(out.buffer…)', iCache > 0);
check('落盘发生在归一化之后（动图已是抽帧网格、大图已缩放）',
  iNorm > 0 && iCache > 0 && iCache > iNorm,
  `归一化@${iNorm} 落盘@${iCache}`);
// 失败分支是单行短路，按「位置」判而不是按换行判：失败返回必须出现在落盘之前。
const iFail = bridge.indexOf('if (!out.ok)');
check('归一化失败时直接返回、不落盘',
  iFail > 0 && iCache > iFail && bridge.slice(iFail, iCache).includes('return out;'),
  `失败分支@${iFail} 落盘@${iCache}`);

console.log('\n【bridge：localPath 透传到各出口】');
// 2026-12-27：透传写法已从「三处内联展开」收成一个本地 helper（src/bridge-media-fetch.js:11
// `const localPathOf = (prep) => (prep.localPath ? { localPath: prep.localPath } : {})`），
// 原断言只数内联展开 → 误判成「三处变一处」。这里按原意「每个出口都把 localPath 交出去」判：
// 内联展开 + helper 调用都算，并要求 helper 定义本身在（防它被删掉只剩空 spread）。
const inlineSpreads = (bridge.match(/\.\.\.\(prep\.localPath \? \{ localPath: prep\.localPath \} : \{\}\)/g) || []).length;
const helperSpreads = (bridge.match(/\.\.\.localPathOf\(prep\)/g) || []).length;
const spreads = inlineSpreads + helperSpreads;
check('fetchMediaData 三处返回都带 localPath（≥3）', spreads >= 3, `实际 ${spreads} 处（内联 ${inlineSpreads} + helper ${helperSpreads}）`);
check('localPath helper 定义仍在（透传不是被删空）',
  /const localPathOf = \(prep\) => \(prep\.localPath \? \{ localPath: prep\.localPath \} : \{\}\)/.test(bridge),
  'helper 缺失时上一条可能靠内联侥幸过 3，实际有出口丢了路径');
const iFrames = bridge.indexOf('frameCount: 8');
check('视频帧逐帧落盘', iFrames > 0 && bridge.slice(iFrames, iFrames + 800).includes('cacheModelMedia'));
check('超限分支保留路径并提示可单独查看',
  /超限，未内联\$\{prep\.localPath \? '；已落盘，可用本地路径单独查看' : ''\}/.test(bridge));

console.log('\n【bridge：缓存不会无限长】');
check('存在 pruneMediaCache', /function pruneMediaCache\s*\(/.test(bridge));
check('落盘后触发清理', /writeFileSync\(abs, buffer\);[\s\S]{0,120}pruneMediaCache\(\)/.test(bridge));
check('有 TTL 常量', /MEDIA_CACHE_MAX_AGE_MS\s*=/.test(bridge));
check('有数量上限常量', /MEDIA_CACHE_MAX_FILES\s*=/.test(bridge));

/* --------------------------------------------------- mcp-snowluma-safe.js */
console.log('\n【MCP：三处出口都把路径交给模型】');
check('文本里出现「本地路径」标记', mcp.includes('（本地路径：'));
check('图片：收集 localPaths 并在有路径时才追加指引',
  /const localPaths = images\.map\(\(img\) => img\?\.localPath\)\.filter\(Boolean\)/.test(mcp));
// 2026-12-15：vision_describe 已弃用——主通道改成 qq_get_message_images 直接把原图给模型看，
// 局部靠 qq_image_crop、兜底靠 qq_image_scan。断言改成「点名下一位该调的工具」，不锁死具体名。
check('图片：指引里点名下一位该调的工具', /localPaths\.length[\s\S]{0,400}(qq_get_message_images|qq_image_crop|qq_image_scan)/.test(mcp));
// 按语义断言，不锁死具体措辞：2026-11-17 文案改成「别急着说看不见」（先把 qq_image_scan 摆前面），
// 旧的字面匹配就误报了。要守的是「指引里明确禁止把看不见甩给用户」这一条。
check('图片：明令别对用户说看不清/看不见', /别[^。\n]{0,8}(看不清|看不见)/.test(mcp));
check('视频帧：收集 framePaths 并指引下一位工具',
  /const framePaths = frames\.map\(\(fr\) => fr\?\.localPath\)\.filter\(Boolean\)/.test(mcp)
  && /framePaths\.length[\s\S]{0,400}(qq_get_message_images|qq_image_crop|qq_image_scan)/.test(mcp));
check('表情图：指引带上该图的 localPath',
  /data\.image\.localPath[\s\S]{0,200}(qq_get_message_images|qq_image_crop|qq_image_scan)/.test(mcp));
check('工具描述本身也写了这条路（模型最先读描述）',
  /本地路径[\s\S]{0,200}(qq_get_message_images|qq_image_crop|qq_image_scan)/.test(mcp));

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
