// 视频理解管线回归用例（2026-11-14）
//
// 守护对象：案例 20261110-video-understanding（原先误绑 scripts/video-frames-browser.mjs ——
// 那是个要 `--video <绝对路径>` 的浏览器抽帧 CLI，不是用例，一跑就红，等于「有用例守着」是假话）。
//
// 为什么是【静态契约测试】而不是 import 真代码：src/bridge.js 一 require 就起网关/读 config，
// src/mcp-snowluma-safe.js 是 MCP server 进程入口，都不能当库引入；src/video-frames.js 虽可 import，
// 但真跑抽帧要 ffmpeg 二进制 + 一个真视频，做回归门太重且依赖环境（本机就可能没装/被截断）。
// 所以这里守的是「管线的结构与顺序还在」，不替代真机验证。
//
// 它挡得住的那类重犯：
//   ① ffmpeg 候选顺序被改乱（先查 PATH → 机器上一堆毒 ffmpeg，抽帧静默变成黑帧）；
//   ② 帧不再落盘 → DSH 把 image block 投影成占位符时，模型又变成「看不见视频」；
//   ③ 抽帧失败被改成静默返回空数组 → 消息里 [视频] 永远没人知道为什么看不到。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const frames = fs.readFileSync(path.join(ROOT, 'src', 'video-frames.js'), 'utf8');
const understand = fs.readFileSync(path.join(ROOT, 'src', 'video-understand.js'), 'utf8');
// 2026-12-19：/api/video/frames 端点随路由拆分搬进了 src/console-routes-media-inspect.js，
// 只读 bridge.js 就切不到（9 条假红）。改成「bridge.js + 该路由模块」拼源，断言本身不变。
const bridge = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8')
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-media-inspect.js'), 'utf8');
// 2026-12-15 修：视频工具的实现在 refactor 时拆到了 mcp-snowluma-tools-media.mjs，
// 只读 safe.js 会切不到 getVideoFrames 的定义块（7 条假红）。两个文件拼起来查，顺序保持 safe 在前。
const mcp = fs.readFileSync(path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js'), 'utf8')
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'mcp/mcp-snowluma-tools-media.mjs'), 'utf8');

/* ------------------------------------------------------------ video-frames.js */
console.log('\n【抽帧：ffmpeg 从哪来（顺序即优先级）】');
const iVendored = frames.indexOf("path.resolve(__dirname, '..', '.bin', projName)");
const iStatic = frames.indexOf("await import('ffmpeg-static')");
const iPath = frames.indexOf("candidates.push('ffmpeg')");
check('项目内投放在第一优先', iVendored > 0, `vendored@${iVendored}`);
check('ffmpeg-static 第二优先', iStatic > iVendored, `static@${iStatic}`);
check('系统 PATH 最后兜底', iPath > iStatic, `PATH@${iPath}`);
check('vendored 文件名按平台取（win32 才带 .exe）',
  /process\.platform === 'win32' \? 'ffmpeg\.exe' : 'ffmpeg'/.test(frames));
check('探活必须真跑 -version，而不是只看文件存在',
  /execFileP\(c, \['-version'\]/.test(frames),
  '2026-11-10 踩过「有 MZ 头但 Windows 报不是有效应用程序」的截断 exe，看文件头会误判成好的');
check('探活结果必须真解析出 ffmpeg 横幅',
  /\/ffmpeg version n\?\(\\d\+\)/.test(frames) && /reason: 'not-executable'/.test(frames));
check('版本底线是能力底线（>=6）而不是写死 9.0.2',
  /export const FFMPEG_MIN_MAJOR = 6;/.test(frames),
  '写死精确版本会让「升级」变成「体检报错」');
check('找不到 ffmpeg 时抛错并给可安装指引，不静默失败',
  /export async function requireFfmpeg\(\)/.test(frames) && /VideoFramesError\(/.test(frames)
  && /\.bin\/ffmpeg\.exe/.test(frames) && /npm i ffmpeg-static/.test(frames));
check('体检入口对全项目可用（probeFfmpeg / probeFfmpegExecutable）',
  /export async function probeFfmpeg\(/.test(frames) && /export async function probeFfmpegExecutable\(/.test(frames));

console.log('\n【抽帧：均匀采样与元数据】');
// 签名改成多行（加 tokenBudget/maxEdge/minEdge/singlePassMaxSec），断言放宽成"跨行找 count = 8"
check('extractFrames 导出且默认 8 帧', /export async function extractFrames\(videoPath, \{[^}]*\bcount = 8\b/s.test(frames));
check('拒绝相对路径（临时目录清理会误删）',
  /if \(!path\.isAbsolute\(videoPath\)/.test(frames));
check('元数据解析时长/宽高/音轨', /durationSec/.test(frames) && /hasAudio/.test(frames));

/* ---- token 预算 / 抽帧策略（11-26 加）---- */
check('视觉 token 口径可计算（32×32 像素 = 1 token）',
  /export function estimateVisionTokens\(/.test(frames) && /Math\.ceil\(h \/ 32\) \* Math\.ceil\(w \/ 32\) \+ 2/.test(frames));
check('帧尺寸由 token 预算反推，不是硬编码宽度',
  /export function planFrameSize\(/.test(frames) && /tokenBudget/.test(frames));
check('缩放不再只限宽（竖屏 1080×1920 会被真缩）',
  !/scale='min\(1280,iw\)'/.test(frames) && /trunc\(iw\*/.test(frames));
check('短视频一次抽帧（不等同逐帧串行）', /fps=fps=\$\{/.test(frames) && /start_time=/.test(frames));
check('已弃用的 -vsync 不再出现（ffmpeg 9 会直接退出 8）', !/'-vsync'/.test(frames));
check('帧输出 JPEG（PNG 无损，-q:v 对它无效）',
  /'mjpeg'/.test(frames) && !/\.png'/.test(frames));

/* --------------------------------------------------------- video-understand.js */
console.log('\n【转换：帧 → image 部件（与图片同 shape）】');
check('videoMediaToImageParts 默认 frameCount = 8',
  /export async function videoMediaToImageParts\(\{[^}]*\bframeCount = 8\b/s.test(understand));
check('空字节直接抛错，不返回空数组',
  /throw new VideoFramesError\('视频字节为空，无法抽帧'\)/.test(understand));
check('走共享抽帧模块（含场景切点/音轨）而不是另造 vision 调用',
  /import \{[^}]*extractFrames[^}]*detectSceneCuts[^}]*extractAudio[^}]*\} from '\.\/video-frames\.js'/.test(understand));
// 11-26：帧格式 PNG → JPEG（PNG 无损、-q:v 无效，30 帧体积白涨 1.29MB 且不省 token）
check('帧作为 image/jpeg 部件进已有视觉管线',
  /mimeType: 'image\/jpeg'/.test(understand) && /kind: 'video-frame'/.test(understand));
check('抽帧方案随部件带出，便于核对 token 账',
  /tokenEstimate: plan\?\.tokenPerFrame/.test(understand));
check('部件带 index 与 name（模型按时间顺序理解，名字带时间戳）',
  /index: i \+ 1/.test(understand) && /name: `视频帧#\$\{i \+ 1\}@\$\{all\[i\]\.time/.test(understand));
check('三路证据包：场景切点补帧 + 音轨转写部件（11-26）',
  /detectSceneCuts\(src/.test(understand) && /extractFramesAtTimes\(src/.test(understand)
  && /kind: 'video-transcript'/.test(understand) && /transcribeAudioBuffer\(/.test(understand));
check('长视频音轨分段转写并带时间区间（11-26）',
  /extractAudioChunks\(src/.test(understand) && /mmss\(c\.start\)/.test(understand) && /mmss\(c\.end\)/.test(understand));
check('音轨转写失败静默降级、不阻断视频主链路',
  // 11-26 音轨升级成「ASR 转写 + omni 听感」两路并行后，catch 覆盖范围变大，
  // 日志文案从「转写降级」改成「处理降级」；这里两种写法都认，守的是"有降级分支"这件事。
  /视频音轨(转写|处理)降级/.test(understand) && /场景检测降级为纯均匀抽帧/.test(understand));
const cleanups = (understand.match(/fs\.promises\.rm\(tmp, \{ recursive: true, force: true \}\)/g) || []).length;
check('临时目录成功/失败两路都清理', cleanups >= 2, `实际 ${cleanups} 处`);
check('挑视频媒体优先 kind==="video"，再按扩展名兜底',
  /export function pickBestVideoMedia\(/.test(understand) && /mp4\|webm\|mov\|m4v\|avi/.test(understand));

console.log('\n【提示词：引导主动看，而不是猜】');
check('有 buildVideoNudge 且点名工具',
  /export function buildVideoNudge\(/.test(understand) && /qq_get_message_video_frames/.test(understand));
check('明令不许猜内容、也不许让人重发',
  /别猜内容/.test(understand) && /别让人重发/.test(understand));

/* --------------------------------------------------------------- bridge.js */
console.log('\n【bridge：端点 /api/video/frames】');
check('端点存在', /url\.pathname === '\/api\/video\/frames'/.test(bridge));
check('key 必须匹配 group:数字 / private:数字',
  // 2026-12-19：校验从「端点内联正则」提成了模块级常量 KEY_RE = /^(group|private):(\d+)$/，
  // 判据改成两种形态都认（内联正则 或 常量 + 被端点用上），守的仍是「只收 group:N / private:N」。
  /\^\(group\|private\):\\d\+\$/.test(bridge)
  || (/const KEY_RE = \/\^\(group\|private\):\(\\d\+\)\$\/;/.test(bridge) && /KEY_RE\.exec\(key\)/.test(bridge)));
check('端点显式传 frameCount: 8（不靠默认值）',
  /videoMediaToImageParts\(\{ videoBuffer, log, frameCount: 8 \}\)/.test(bridge));

console.log('\n【bridge：帧必须落盘（缺这条模型就又看不见视频）】');
const iRaw = bridge.indexOf('videoMediaToImageParts({ videoBuffer, log, frameCount: 8 })');
const iCache = bridge.indexOf('cacheModelMedia(Buffer.from(String(f.data), \'base64\'), f.mimeType)');
check('逐帧调 cacheModelMedia', iCache > 0, `落盘@${iCache}`);
check('落盘发生在抽帧之后', iRaw > 0 && iCache > iRaw, `抽帧@${iRaw} 落盘@${iCache}`);
check('localPath 合并回帧对象交给模型',
  /return localPath \? \{ \.\.\.f, localPath \} : f;/.test(bridge));
check('没有视频时不报错、给出可判读的 note',
  /note: '该消息没有可读取的视频'/.test(bridge));
check('抽帧失败只降级不阻断（返回 isError 之外的失败响应）',
  /视频抽帧失败 \$\{key\} \$\{messageId\}/.test(bridge) && /sendJson\(\{ ok: false, error: `视频抽帧失败/.test(bridge));
// 11-26：转写/听感是文本证据，混进 frames 会被 MCP 当图片处理并标成「获取失败」，
// 等于白跑一次 ASR。端点必须单独用 notes 字段带出去。
check('音轨证据单独走 notes 字段，不混进 frames',
  /sendJson\(\{ ok: true, messageId, frames, notes \}\)/.test(bridge)
  && /kind !== 'video-frame' && p\.text/.test(bridge));

/* ------------------------------------------------------ mcp-snowluma-safe.js */
console.log('\n【MCP：qq_get_message_video_frames】');
check('受 socialV2.tools.getVideoFrames 开关控制',
  /cfg\.socialV2\?\.tools\?\.getVideoFrames !== false/.test(mcp));
check('工具描述说明何时该调（[视频] / 【最近有视频】）',
  mcp.includes('[视频]') && mcp.includes('【最近有视频】'));
check('工具描述说明失败时如实说，别编画面', /不要编造画面/.test(mcp));
check('文本里带每帧本地路径',
  /const where = fr\?\.localPath \? `（本地路径：\$\{fr\.localPath\}）` : '';/.test(mcp));
check('收集 framePaths 并在有路径时才追加指引',
  /const framePaths = frames\.map\(\(fr\) => fr\?\.localPath\)\.filter\(Boolean\)/.test(mcp));
check('指引点名下一位工具（scan/crop）并给出首个路径示例',
  /framePaths\.length[\s\S]{0,400}(qq_image_scan|qq_image_crop)/.test(mcp) && /framePaths\[0\]/.test(mcp));
check('MCP 把音轨证据转交给模型并明说不用再调 ASR',
  /data\?\.notes/.test(mcp) && /【音轨证据】/.test(mcp));

/* --------------------------------------------------- 真跑：token 预算不变量 */
// 静态正则守不住"算出来的数对不对"，这里真调函数验核心承诺：
// 「不管几帧、多大片，视觉 token 总量不超预算」。
console.log('\n【真跑：planFrameSize 预算不变量】');
{
  const { planFrameSize, estimateVisionTokens } = await import('../src/video-frames.js');
  const sources = [[1080, 1920], [720, 1280], [1920, 1080], [540, 960], [3840, 2160]];
  let worst = 0; let bad = [];
  for (const [w, h] of sources) {
    for (const n of [8, 15, 30, 40, 48]) {
      const p = planFrameSize(w, h, n, { tokenBudget: 15000 });
      if (p.width == null) { bad.push(`${w}x${h} n=${n} 无尺寸`); continue; }
      const total = p.tokenPerFrame * n;
      if (total > 15000) { bad.push(`${w}x${h} n=${n} 超预算 ${total}`); worst = Math.max(worst, total); }
      // 只缩不放 + 尺寸偶数 + 长边不超上限
      if (p.width > w || p.height > h) bad.push(`${w}x${h} n=${n} 被放大了`);
      if (p.width % 2 || p.height % 2) bad.push(`${w}x${h} n=${n} 尺寸非偶数`);
      if (Math.max(p.width, p.height) > 1280) bad.push(`${w}x${h} n=${n} 超长边上限`);
      // 口径自洽：单帧 token 必须等于按像素重算的值
      if (estimateVisionTokens(p.width, p.height) !== p.tokenPerFrame) bad.push(`${w}x${h} n=${n} token 口径不自洽`);
    }
  }
  check('任意源尺寸 × 任意帧数，视觉 token 总量都不超 15,000', bad.length === 0,
    bad.slice(0, 3).join('; ') || `最大 ${worst || '未超'}`);
  // reserveFrames：规划名额必须把"稍后补的切点帧"算进去
  const p30 = planFrameSize(1080, 1920, 38, { tokenBudget: 15000 });
  check('预留切点名额后总量仍在预算内（38 名额）', p30.tokenPerFrame * 38 <= 15000,
    `${p30.tokenPerFrame * 38}`);
  check('帧数越多每帧越小（总量守恒的直接结果）',
    planFrameSize(1080, 1920, 10, { tokenBudget: 15000 }).tokenPerFrame
    > planFrameSize(1080, 1920, 40, { tokenBudget: 15000 }).tokenPerFrame);
}

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
