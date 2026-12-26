// 自主创作 · Agnes 生图（2026-12-10）：把 draw 从 pollinations 免费端点切回本机账号池。
//
// 为什么换：
//   pollinations 免费额度耗尽后，任何新 prompt 全返 402 FREE_LIMIT（缓存命中仍 200），
//   是外部额度边界，不是 URL/编码问题。本机 dsh-agnes-multimodal 插件用的账号池
//   （~/.dsh/ag-multimodal.json，1 个可用账号 api.agnes-ai.cn）一直正常，桥接生图走它。
//   所以自主画画的真跑通道复用同一份账号池，跟 QQ 生图同源，不引第三方免费额度。
//
// 铁律：
//   1. 顶层零副作用、零网络、零读盘：import 不碰文件；账号池在执行时才读。
//   2. 密钥只进 Authorization 头与账号池文件，绝不写日志、不进产出 meta、不返回给调用方。
//   3. 可注入：fetchImpl / fsImpl / homeDir 全部参数化，测试用内存 fs + 假 fetch，不真烧额度。
//   4. 与 bridge.js 的 generateImageViaAgnes 同构：POST /images/generations，
//      body={model,prompt,size,extra_body:{response_format:'url'}}，url/b64 双取。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const AGNES_IMAGE_DEFAULTS = Object.freeze({
  model: 'agnes-image-2.5-flash',
  size: '1K',
  accountFile: 'ag-multimodal.json',
  timeoutMs: 360000,
  dlTimeoutMs: 120000,
  maxBytes: 20 * 1024 * 1024,
  maxChars: 80
});

export function resolveAgnesConfig(cfg = {}) {
  const raw = cfg?.autonomous?.creative?.draw?.agnes;
  const r = raw && typeof raw === 'object' ? raw : {};
  const mediaModel = cfg?.socialV2?.media?.imageModel;
  const modelStr = (m) => (m && typeof m === 'object' && m.model ? m.model : (typeof m === 'string' ? m : ''));
  return {
    model: String(r.model || modelStr(mediaModel) || AGNES_IMAGE_DEFAULTS.model).trim(),
    size: ['1K', '2K', '3K', '4K'].includes(r.size) ? r.size : AGNES_IMAGE_DEFAULTS.size,
    timeoutMs: Number.isFinite(r.timeoutMs) && r.timeoutMs > 0 ? r.timeoutMs : AGNES_IMAGE_DEFAULTS.timeoutMs,
    dlTimeoutMs: Number.isFinite(r.dlTimeoutMs) && r.dlTimeoutMs > 0 ? r.dlTimeoutMs : AGNES_IMAGE_DEFAULTS.dlTimeoutMs,
    maxBytes: Number.isFinite(r.maxBytes) && r.maxBytes > 0 ? r.maxBytes : AGNES_IMAGE_DEFAULTS.maxBytes
  };
}

function resolveHomeDir(homeDir) {
  return process.env.DSH_HOME || homeDir || path.join(os.homedir(), '.dsh');
}

/** 读账号池；只做可用性过滤，不打印 key。账号池为空/损坏时抛出可诊断错误。 */
export function loadAgnesAccounts({ cfg = {}, homeDir = null, fsImpl = fs } = {}) {
  const file = path.join(resolveHomeDir(homeDir), AGNES_IMAGE_DEFAULTS.accountFile);
  let accounts = [];
  try {
    const j = JSON.parse(fsImpl.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    accounts = (Array.isArray(j.accounts) ? j.accounts : [])
      .filter((a) => a && a.endpoint && a.key && a.disabled !== true);
  } catch (e) {
    throw new Error(`读取 Agnes 账号池失败（${file}）：${String(e?.message ?? e).slice(0, 120)}`);
  }
  if (!accounts.length) {
    throw new Error(`Agnes 账号池为空：请在 DSH 设置页「多模态配置」加账号（${file}）`);
  }
  return accounts;
}

/** 去边框：与桥接同口径——prompt 没明说要框时统一压掉 sticker 类风格诱发的边框。 */
export function applyNoBorder(prompt) {
  return /border|frame|边框|框/i.test(prompt) ? prompt : `${prompt}. no border, no frame, full-bleed composition`;
}

/**
 * 真出图：POST → 下载 → 返回 { buffer, meta }。
 * meta 只含模型/尺寸/字节数，绝不含 key / endpoint 全路径。
 */
export async function generateAgnesImage({
  prompt, cfg = {}, homeDir = null, fetchImpl = null, fsImpl = fs, at = Date.now(), cryptoImpl = null
} = {}) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new Error('出图 prompt 为空');
  if (typeof fetchImpl !== 'function') throw new Error('缺少 fetchImpl（默认不联网）');
  const conf = resolveAgnesConfig(cfg);
  const accounts = loadAgnesAccounts({ cfg, homeDir, fsImpl });
  const account = accounts[Math.abs(Math.floor(at)) % accounts.length];
  const body = {
    model: conf.model,
    prompt: applyNoBorder(text),
    size: conf.size,
    extra_body: { response_format: 'url' }
  };
  const url = String(account.endpoint).replace(/\/+$/, '') + '/images/generations';
  const resp = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${account.key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: conf.timeoutMs
  });
  if (!resp || resp.ok === false) {
    const code = resp && Number.isFinite(Number(resp.status)) ? Number(resp.status) : '?';
    throw new Error(`Agnes 生图请求失败 HTTP ${code}`);
  }
  const data = typeof resp.json === 'function' ? await resp.json() : (resp.data ?? null);
  const item = Array.isArray(data?.data) ? data.data[0] : undefined;
  if (!item) throw new Error('Agnes 生图返回格式异常（data 无结果）');
  let buf = null;
  if (item.url) {
    const dl = await fetchImpl(String(item.url), { method: 'GET', timeoutMs: conf.dlTimeoutMs });
    if (!dl || dl.ok === false) throw new Error(`生成图下载失败 HTTP ${dl?.status ?? '?'}`);
    buf = Buffer.from(await dl.arrayBuffer());
  } else if (item.b64_json) {
    buf = Buffer.from(String(item.b64_json), 'base64');
  }
  if (!buf || !buf.length) throw new Error('Agnes 生图未返回图片内容');
  if (buf.length > conf.maxBytes) throw new Error(`生成图超过 ${Math.round(conf.maxBytes / 1024 / 1024)}MB，已丢弃`);
  return { buffer: buf, meta: { model: conf.model, size: conf.size, bytes: buf.length, dryRun: false } };
}

export const DEFAULTS = AGNES_IMAGE_DEFAULTS;
