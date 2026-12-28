// 真图局部裁切+放大（2026-12-05，社区 crop/zoom 组合拳落地）
//
// 为什么：地基已夯实（vision_describe 读落盘原图字节，真视觉后端看像素），
// 但整图 4000×3000 压到几百 token 时小字/小目标丢失 —— 社区成熟结论是
// 「紧凑裁剪比整图高清更有效」：ViCrop（ICLR2025 免训练注意力裁切）、
// ZoomLynx（zoom_and_super_resolve 返无损裁片+2×/4× 超分）。
// 本脚本把 crops 变成确定性动作：给归一化 region，裁出原始像素再放大，
// 落到 media-cache，返回新 localPath 交给 vision_describe 读——复用同一条真看图链路。
//
// 安全/预算：
//   - 只吃 cacheRoot（media-cache）内的源图，输出也落 cacheRoot，fs.resolve 不越界（11-14 案例）；
//   - region 必须 0~1 且 x1>x0/y1>y0，zoom 1~4（防无限无意义放大，社区反例）；
//   - 输出最长边封顶 4096（超分放大后别把显存/token 撑爆）；
//   - 内容寻址命名：crop-<sha256 前 20>(region+zoom+源哈希).png，同参数复用不重写。
//
// 当库 import：cropAndZoom(srcAbs, {region,zoom}, cacheRoot) -> {outPath,width,height,region,zoom,cached}
// 当 CLI：node scripts/image-crop.mjs <src> --region x0,y0,x1,y1 --zoom 2 --cache-root <dir>
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_EDGE = 4096;
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

function parseRegion(region) {
  if (region == null || region === '') return [0, 0, 1, 1];
  const p = String(region).split(',').map((x) => Number(x.trim()));
  if (p.length !== 4 || !p.every((v) => Number.isFinite(v))) {
    throw new Error('region 格式应为 "x0,y0,x1,y1"（0-1 归一化）');
  }
  const [x0, y0, x1, y1] = p;
  if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || x0 >= x1 || y0 >= y1) {
    throw new Error(`region 越界或倒置: ${region}（需 0<=x0<x1<=1, 0<=y0<y1<=1）`);
  }
  return [x0, y0, x1, y1];
}

function parseZoom(zoom) {
  const z = zoom == null ? 2 : Number(zoom);
  if (!Number.isFinite(z) || z < MIN_ZOOM || z > MAX_ZOOM) {
    throw new Error(`zoom 必须在 ${MIN_ZOOM}~${MAX_ZOOM}: ${zoom}`);
  }
  return z;
}

function assertInside(child, root) {
  const rootReal = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
  const childReal = fs.existsSync(child) ? fs.realpathSync(child) : path.resolve(child);
  if (!(childReal === rootReal || childReal.startsWith(rootReal + path.sep))) {
    throw new Error(`只允许操作 cacheRoot(${root}) 内的文件: ${child}`);
  }
  return childReal;
}

export async function cropAndZoom(srcAbs, opts = {}, cacheRoot) {
  if (!cacheRoot) throw new Error('cropAndZoom 必须传 cacheRoot');
  const src = assertInside(srcAbs, cacheRoot);
  if (!fs.existsSync(src)) throw new Error(`找不到源图: ${src}`);
  const [x0, y0, x1, y1] = parseRegion(opts.region ?? opts.regionArg ?? '');
  const zoom = parseZoom(opts.zoom);

  const img = sharp(src, { failOn: 'error' });
  const meta = await img.metadata();
  const W = meta.width, H = meta.height;
  const left = Math.max(0, Math.round(x0 * W));
  const top = Math.max(0, Math.round(y0 * H));
  const cw = Math.max(1, Math.min(W - left, Math.round((x1 - x0) * W)));
  const ch = Math.max(1, Math.min(H - top, Math.round((y1 - y0) * H)));

  let tw = Math.max(1, Math.round(cw * zoom));
  let th = Math.max(1, Math.round(ch * zoom));
  const scale = Math.min(1, MAX_EDGE / Math.max(tw, th));
  tw = Math.max(1, Math.round(tw * scale));
  th = Math.max(1, Math.round(th * scale));

  const key = createHash('sha256')
    .update(`${path.basename(src)}|${x0},${y0},${x1},${y1}|${zoom}|${cw}x${ch}`)
    .digest('hex').slice(0, 20);
  const outPath = path.join(path.resolve(cacheRoot), `crop-${key}.png`);
  const cached = fs.existsSync(outPath);
  if (!cached) {
    await sharp(src)
      .extract({ left, top, width: cw, height: ch })
      .resize(tw, th, { kernel: 'lanczos3', withoutEnlargement: false })
      .png({ compressionLevel: 6 })
      .toFile(outPath);
  }
  return {
    outPath, width: tw, height: th,
    region: [x0, y0, x1, y1], zoom, cached,
    source: `${W}x${H}`, crop: `${cw}x${ch}`
  };
}

// CLI 入口（手动验收用；被 import 时不执行）
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const arg = (k, d = '') => {
    const i = process.argv.indexOf(k);
    return i >= 0 ? (process.argv[i + 1] ?? d) : d;
  };
  (async () => {
    try {
      const src = process.argv[2];
      const cacheRoot = arg('--cache-root') || path.join(ROOT, 'state', 'agents', 'media-cache');
      const r = await cropAndZoom(src, { region: arg('--region'), zoom: arg('--zoom', '2') }, cacheRoot);
      console.log(JSON.stringify(r));
    } catch (e) {
      console.error(`裁切失败: ${e.message}`);
      process.exit(1);
    }
  })();
}
