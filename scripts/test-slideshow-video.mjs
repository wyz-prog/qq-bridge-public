// test-slideshow-video.mjs — slideshow 视频合成链路的静态契约 + 真实合成测试。
// 守的是 2026-12-02「补视频缺陷」这条链：seedance 视频接口没接进来时，
// 用文生图分镜 + ffmpeg 合成 mp4→GIF，不烧积分、不依赖 Agnes 视频队列。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAllSrc } from './_src-all.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, ok) => results.push({ name, pass: !!ok });

// 2026-12-16：generateVideoGifV2 的委托已随 console 路由搬到 src/console-routes-media-send.js，
// 只读 bridge.js 会报「委托 slideshow / 记配额 / 释放 pending」三条假红。接线核对扫全 src。
const bridgeSrc = readAllSrc();
const slideSrc = fs.readFileSync(path.join(ROOT, 'src/slideshow-video.js'), 'utf8');
// 2026-12-23（审查挑出）：config.json 不入库，干净检出/CI 上读不到 → 以前直接 JSON.parse 抛错，
// 整个文件假红。改成读不到就按「未启用」处理并记一条 SKIP，config 相关的断言不参与判定。
const cfg = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { return null; }
})();
const vg = cfg?.socialV2?.media?.videoGen || {};

// A. 模块结构
check('slideshow-video.js 导出 imagesToVideo', /export async function imagesToVideo/.test(slideSrc));
check('用 xfade 交叉溶解', /xfade=transition=fade/.test(slideSrc));
check('用 zoompan 缓慢推镜', /zoompan=z=/.test(slideSrc));
check('失败清理临时目录（finally rmSync）', /finally\s*\{[^}]*rmSync\(dir/.test(slideSrc));
check('校验最少分镜数', /minImages/.test(slideSrc) && /至少需要/.test(slideSrc));
check('输出 H.264 + yuv420p', /libx264/.test(slideSrc) && /yuv420p/.test(slideSrc));

// B. 桥接接线
check('bridge.js import slideshow 模块', /import \{ imagesToVideo \} from '\.\/slideshow-video\.js'/.test(bridgeSrc));
check('VIDEO_GEN 读 engine 字段', /engine:\s*\(m\.engine === 'slideshow'/.test(bridgeSrc));
check('generateSlideshowGifV2 函数存在', /async function generateSlideshowGifV2/.test(bridgeSrc));
check('generateVideoGifV2 委托 slideshow', /VIDEO_GEN\.engine === 'slideshow'/.test(bridgeSrc));
check('委托成功记配额 recentV.push', /recentV\.push\(nowV\);\s*return result;/.test(bridgeSrc));
check('委托 finally 释放 pending', /videoGenPending\.get\(key\) \|\| 1\) - 1/.test(bridgeSrc));
check('mp4 落盘保留 videoFile', /videoFile:\s*mp4File/.test(bridgeSrc));
check('img2img 逐帧保持角色一致', /same character, same scene, same camera/.test(bridgeSrc));

// C. 默认引擎仍是 agnes（不配就零变化）
check('缺省 engine 回落 agnes', /m\.engine === 'slideshow' \? 'slideshow' : 'agnes'/.test(bridgeSrc));
if (cfg) check('config 当前启用 slideshow', vg.engine === 'slideshow');
else results.push({ name: 'SKIP config 当前启用 slideshow（没有 config.json，干净检出常态）', pass: true });

// 真实合成测试（造 3 张纯色图 → mp4 → 校验 ftyp 头），不依赖 Agnes、不烧积分
if (!process.argv.includes('--static-only')) {
  const { spawn } = await import('node:child_process');
  const { imagesToVideo } = await import('../src/slideshow-video.js');
  const { resolveFfmpeg } = await import('../src/video-frames.js');
  const os = await import('node:os');
  const ffmpeg = await resolveFfmpeg();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-slide-test-'));
  try {
    const imgs = [];
    for (const [i, color] of ['red', 'green', 'blue'].entries()) {
      const f = path.join(dir, `t${i}.png`);
      await new Promise((r) => {
        const p = spawn(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x288:d=1`, '-frames:v', '1', f], { windowsHide: true });
        p.on('close', r);
      });
      imgs.push(fs.readFileSync(f));
    }
    for (const transition of [0.2, 0]) {
      const { buffer, meta } = await imagesToVideo(imgs, { secondsPerImage: 1, width: 160, height: 288, transition, zoom: 0.02, timeoutMs: 30000 });
      check(`真实合成 mp4 有效 (transition=${transition})`, buffer.toString('ascii', 4, 8) === 'ftyp' && buffer.length > 1000 && meta.seconds > 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pass = results.filter((r) => r.pass).length;
const fail = results.length - pass;
console.log(`test-slideshow-video：${pass} PASS / ${fail} FAIL`);
if (fail) for (const r of results.filter((x) => !x.pass)) console.log(`  ❌ ${r.name}`);
process.exitCode = fail ? 1 : 0;
