// 本地文字识别（2026-11-29）
//
// 为什么需要这一层：视觉模型读小字极不稳定 —— 实测同一张 1080 宽截图，免费视觉档
// 要么把数字念错、要么干脆 120 秒不给结果。文字识别本来就是「专用模型 > 通用视觉模型」
// 的活，所以交给本地 OCR：PP-OCRv6 小模型，ONNX 推理，离线、零额度、不联网。
//
// 实测（2026-11-29 本机）：14px 中文截图 5 行全对、置信 1.00，首张 2.6s（含预热），
// 之后约 0.9~2.6s；涂鸦/手写字识别不出时干净返回空（不会瞎编）。
//
// 模型不是本仓库产物，首次调用自动下载到 models/ocr（可用 RAPIDOCR_MODEL_DIR 覆盖）。
// 设计原则同人物检测：这是「辅助信息」，不是主链路。模型缺失 / 推理报错 / 超时，
// 一律返回 null，调用方据此跳过，绝不影响正常看图。

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withTimeoutUnref as withTimeout } from './shared-utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_DIR = process.env.RAPIDOCR_MODEL_DIR || path.join(__dirname, '..', 'models', 'ocr');

const MAX_EDGE = 1600;        // 超过这个尺寸先缩，OCR 速度会快一倍以上，小字仍可读
const MIN_CONF = 0.45;        // 低于此置信的行不报，避免把涂鸦当文字
const MAX_LINES = 30;         // 最多报 30 行
const MAX_CHARS = 1200;       // 文本总长上限（拼进提示词，别把上下文撑爆）
const OCR_TIMEOUT_MS = 8000;

let ocrPromise = null;
let canvasPromise = null;
// 同一张图被反复发（群里的梗图/截图）时不要重复跑 OCR：1~2 秒也是钱。
const resultCache = new Map(); // sha1 -> { result, at }
const CACHE_TTL_MS = 30 * 60_000;
const CACHE_MAX = 100;



async function getOcr() {
  if (!ocrPromise) {
    ocrPromise = (async () => {
      const { RapidOCR } = await import('rapidocr-node');
      return await RapidOCR.create({ modelDirectory: MODEL_DIR });
    })().catch((error) => {
      ocrPromise = null; // 不缓存失败，下次可重试
      throw error;
    });
  }
  return ocrPromise;
}

/** 长边超限就等比缩一下，OCR 对输入尺寸很敏感（大图慢一倍以上）。 */
async function maybeDownscale(buffer) {
  try {
    if (!canvasPromise) canvasPromise = import('@napi-rs/canvas');
    const canvas = await canvasPromise;
    const img = await canvas.loadImage(buffer);
    const longEdge = Math.max(img.width, img.height);
    if (!longEdge || longEdge <= MAX_EDGE) return buffer;
    const scale = MAX_EDGE / longEdge;
    const c = canvas.createCanvas(Math.max(2, Math.round(img.width * scale)), Math.max(2, Math.round(img.height * scale)));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toBuffer('image/jpeg', 92);
  } catch {
    return buffer;
  }
}

/**
 * 识别图中的文字。
 * @param {Buffer} buffer 图片字节
 * @returns {Promise<null | {lines:string[], chars:number}>}
 */
export async function recognizeText(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
  const hash = createHash('sha1').update(buffer).digest('hex');
  const cached = resultCache.get(hash);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result;
  try {
    const ocr = await getOcr();
    const input = await maybeDownscale(buffer);
    const result = await withTimeout(ocr.recognize(input), OCR_TIMEOUT_MS, '本地OCR');
    const lines = [];
    let chars = 0;
    if (result?.type === 'ocr' && Array.isArray(result.lines)) {
      for (const line of result.lines) {
        const text = String(line?.text ?? '').trim();
        if (!text) continue;
        if (Number(line?.confidence ?? 0) < MIN_CONF) continue;
        if (chars + text.length > MAX_CHARS) break;
        lines.push(text);
        chars += text.length;
        if (lines.length >= MAX_LINES) break;
      }
    }
    // 没有文字的结果也缓存：群里的梗图会反复出现，不能每次都白跑 1~2 秒。
    const out = lines.length ? { lines, chars } : null;
    resultCache.set(hash, { result: out, at: Date.now() });
    if (resultCache.size > CACHE_MAX) resultCache.delete(resultCache.keys().next().value);
    return out;
  } catch {
    return null;
  }
}

/**
 * 生成给模型看的文字旁注。识别不出文字时返回空串。
 * @param {null | {lines:string[], chars:number}} result
 * @returns {string}
 */
export function formatTextHint(result) {
  if (!result?.lines?.length) return '';
  return `【本地文字识别】图中文字按阅读顺序如下（OCR 结果，问「写了什么」以此为准，不要自己猜字形）：\n${result.lines.map((t, i) => `${i + 1}. ${t}`).join('\n')}`;
}

export function ocrReady() {
  try {
    return fs.existsSync(MODEL_DIR);
  } catch {
    return false;
  }
}
