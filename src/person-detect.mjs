// 人物检测旁注（2026-11-29）
//
// 为什么需要这一层：通用视觉模型（尤其免费小档）在「多人图」上数不清人数、分不清谁是谁。
// 社区实测（GroundCount 等）证明：把「画面里有几个人、各自在什么位置」以结构化文本
// 跟图一起喂给模型，计数准确率能提升 6~7 个百分点，且只多一次本地推理、不换模型、
// 不废 prompt 缓存。
//
// 模型：YOLOv10n（onnx-community/yolov10n 导出的 ONNX，Ultralytics 系，AGPL-3.0，仅自用不分发）。
// 输入固定 640x640（letterbox），输出 [1,300,6] = x1,y1,x2,y2,score,class，已做过端到端去重。
// 只取 COCO 的 person 类（class 0）。
//
// 试过但弃用：Xenova/yolos-tiny——多种输入尺寸/归一化下都只输出 no-object，导出模型不可用。
//
// 设计原则：这是「辅助信息」，不是主链路。模型缺失 / onnxruntime 没装 / 推理报错 /
// 超时，一律返回 null，调用方据此跳过，绝不影响正常看图。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withTimeoutUnref as withTimeout } from './shared-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_PATH = process.env.PERSON_MODEL_PATH
  || path.join(__dirname, '..', 'models', 'yolov10n.onnx');

const INPUT_SIZE = 640;
const PERSON_CLASS = 0;          // COCO 类别 0 = person
const SCORE_THRESHOLD = 0.40;    // 低于此值不当人，宁可少数也不瞎报
const MAX_PERSONS = 8;           // 超过 8 个只报前 8 个，避免文本过长
const INFER_TIMEOUT_MS = 8000;

let sessionPromise = null;
let canvasPromise = null;



async function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      if (!fs.existsSync(MODEL_PATH)) throw new Error(`模型不存在：${MODEL_PATH}`);
      const mod = await import('onnxruntime-node');
      const ort = mod.default ?? mod;
      return await ort.InferenceSession.create(MODEL_PATH, {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'all',
        intraOpNumThreads: 2
      });
    })().catch((error) => {
      // 不要缓存失败，下次调用可以重试（比如刚把模型放好）
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

async function getCanvas() {
  if (!canvasPromise) canvasPromise = import('@napi-rs/canvas');
  return canvasPromise;
}

// 把归一化坐标翻译成人能读的位置（九宫格），模型据此描述「左边那个人」不会指错。
function zoneOf(cx, cy) {
  const col = cx < 1 / 3 ? '左' : (cx > 2 / 3 ? '右' : '中');
  const row = cy < 1 / 3 ? '上' : (cy > 2 / 3 ? '下' : '中');
  return `${col}${row}`;
}

/**
 * 检测人物。
 * @param {Buffer} buffer 图片字节（jpg/png/webp）
 * @returns {Promise<null | {count:number, persons:Array<{score:number,cx:number,cy:number,w:number,h:number,zone:string}>}>}
 */
export async function detectPersons(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
  try {
    const [session, canvas] = await Promise.all([getSession(), getCanvas()]);
    const img = await canvas.loadImage(buffer);
    const srcW = img.width;
    const srcH = img.height;
    if (!srcW || !srcH) return null;

    // letterbox：保持比例缩到 640 内，灰边补齐（YOLO 标准做法，拉伸会改变人物比例）
    const scale = Math.min(INPUT_SIZE / srcW, INPUT_SIZE / srcH);
    const drawW = Math.max(1, Math.round(srcW * scale));
    const drawH = Math.max(1, Math.round(srcH * scale));
    const padX = Math.floor((INPUT_SIZE - drawW) / 2);
    const padY = Math.floor((INPUT_SIZE - drawH) / 2);

    const c = canvas.createCanvas(INPUT_SIZE, INPUT_SIZE);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#727272';
    ctx.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
    ctx.drawImage(img, padX, padY, drawW, drawH);

    const rgba = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
    const plane = INPUT_SIZE * INPUT_SIZE;
    const chw = new Float32Array(3 * plane);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p += 1) {
      chw[p] = rgba[i] / 255;
      chw[plane + p] = rgba[i + 1] / 255;
      chw[2 * plane + p] = rgba[i + 2] / 255;
    }

    const mod = await import('onnxruntime-node');
    const ort = mod.default ?? mod;
    const tensor = new ort.Tensor('float32', chw, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    const inputName = session.inputNames[0];
    const outputs = await withTimeout(
      session.run({ [inputName]: tensor }),
      INFER_TIMEOUT_MS,
      '人物检测推理'
    );

    const outName = session.outputNames[0];
    const result = outputs[outName];
    if (!result?.data) return null;
    const data = result.data;
    const rows = result.dims[1];

    const persons = [];
    for (let i = 0; i < rows && persons.length < MAX_PERSONS; i += 1) {
      const base = i * 6;
      const score = data[base + 4];
      if (!(score >= SCORE_THRESHOLD)) continue;
      if (Math.round(data[base + 5]) !== PERSON_CLASS) continue;
      // 640 letterbox 坐标 → 原图归一化坐标（除以缩放后的绘制尺寸，再减掉灰边）
      const x1 = Math.max(0, Math.min(1, (data[base] - padX) / drawW));
      const y1 = Math.max(0, Math.min(1, (data[base + 1] - padY) / drawH));
      const x2 = Math.max(0, Math.min(1, (data[base + 2] - padX) / drawW));
      const y2 = Math.max(0, Math.min(1, (data[base + 3] - padY) / drawH));
      const w = Math.max(0, x2 - x1);
      const h = Math.max(0, y2 - y1);
      if (w <= 0 || h <= 0) continue;
      const cx = x1 + w / 2;
      const cy = y1 + h / 2;
      persons.push({
        score: Math.round(score * 100) / 100,
        cx: Math.round(cx * 1000) / 1000,
        cy: Math.round(cy * 1000) / 1000,
        w: Math.round(w * 1000) / 1000,
        h: Math.round(h * 1000) / 1000,
        zone: zoneOf(cx, cy)
      });
    }

    return { count: persons.length, persons };
  } catch {
    return null;
  }
}

/**
 * 生成给模型看的旁注文本。只在 2 人及以上时返回，单人图不值得多花 token。
 *
 * 2026-11-29 实测修正：第一版只写「检出 N 个人」，模型（kilo 免费档）会先注意到
 * 那个被遮挡的人、再以「我看不清」为由把总数改回 N-1，前后自相矛盾。
 * 所以这里做三件事：①总数前后钉死，明说「以检测为准、不要改少」；
 * ②置信 <0.55 的标「疑似」，不硬说成人；③补上人物框宽度，让两个同在「中上」的人能区分开。
 * @param {null | {count:number, persons:any[]}} result
 * @returns {string}
 */
export function formatPersonHint(result) {
  if (!result || result.count < 2) return '';
  const list = result.persons
    .map((p, i) => `#${i + 1} ${p.zone}(框宽约${Math.round(p.w * 100)}%${p.score >= 0.55 ? '' : '，疑似被遮挡'})`)
    .join('、');
  return `【本地检测】画面里共 ${result.count} 个人：${list}。人数以检测结果为准，不要因为某个人看不清就把总数改少；回答时先报总数，再按「第1人/第2人…」逐个说明外貌、衣着、动作和位置。位置以检测结果为准，看不清的部位直说看不清，不要靠常识补全。`;
}
