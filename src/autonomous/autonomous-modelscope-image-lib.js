// 自主创作 · 魔搭 ModelScope 生图（2026-12-10）：第 2 条实装路线。
//
// 为什么接它：与 agnes 同为免费循环额度，互为降级；用户已有三个可用账号（ms1/ms2/ms3，
// 见 state/ms-pool.json + src/ms-pool.js），凭据已同步、永久有效（expiresAt≈2125），无需重配。
//
// 协议要点（异步任务制，与 agnes 的同步返回不同）：
//   1. POST /v1/images/generations，头 X-ModelScope-Async-Mode: true，body 带 model/prompt/size；
//      返回 task_id（不是直接出图）。
//   2. GET /v1/tasks/{task_id} 轮询，直到 status=SUCCEEDED/FAILED；成功后从结果里取图片 URL。
//   3. 下载 URL 存盘——魔搭图链同样非永久，必须立即落本地。
//
// 铁律：
//   1. 顶层零副作用、零网络、零读盘：import 不碰文件；账号池在执行时才读。
//   2. 密钥只进 Authorization 头：从 ms-pool 的 readPool() 取 token，不写日志、不进 meta、不返回。
//   3. 可注入：fetchImpl / fsImpl / poolReader / sleepImpl 全参数化，测试用内存假数据不真烧额度。
//   4. 账号轮换：按 at 确定性挑账号；失败抛出带 provider 标记，供上层路由冷却降级。
import fs from 'node:fs';

export const MS_IMAGE_DEFAULTS = Object.freeze({
  base: 'https://api-inference.modelscope.cn/v1',
  model: 'Qwen/Qwen-Image-2.1',
  size: '1024x1024',
  submitTimeoutMs: 60000,
  pollTimeoutMs: 120000,
  pollIntervalMs: 5000,      // 官方示例每 5s 轮询；实测排队 61–537s，轮询密度不影响耗时
  maxPolls: 180,             // 5s × 180 = 15min 上限，覆盖免费池排队峰值
  dlTimeoutMs: 120000,
  maxBytes: 20 * 1024 * 1024,
  maxChars: 80
});

export function resolveMSConfig(cfg = {}) {
  const raw = cfg?.autonomous?.creative?.draw?.modelscope;
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = MS_IMAGE_DEFAULTS;
  return {
    base: typeof r.base === 'string' && r.base.trim() ? r.base.trim() : d.base,
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : d.model,
    size: typeof r.size === 'string' && r.size.trim() ? r.size.trim() : d.size,
    submitTimeoutMs: Number.isFinite(r.submitTimeoutMs) && r.submitTimeoutMs > 0 ? r.submitTimeoutMs : d.submitTimeoutMs,
    pollTimeoutMs: Number.isFinite(r.pollTimeoutMs) && r.pollTimeoutMs > 0 ? r.pollTimeoutMs : d.pollTimeoutMs,
    pollIntervalMs: Number.isFinite(r.pollIntervalMs) && r.pollIntervalMs > 0 ? r.pollIntervalMs : d.pollIntervalMs,
    maxPolls: Number.isFinite(r.maxPolls) && r.maxPolls > 0 ? Math.min(300, Math.floor(r.maxPolls)) : d.maxPolls,
    dlTimeoutMs: Number.isFinite(r.dlTimeoutMs) && r.dlTimeoutMs > 0 ? r.dlTimeoutMs : d.dlTimeoutMs,
    maxBytes: Number.isFinite(r.maxBytes) && r.maxBytes > 0 ? r.maxBytes : d.maxBytes
  };
}

/** 从 ms-pool 取可用 token；只回 {key, token}，绝不打印 token。 */
export function pickAccount({ cfg = {}, at = Date.now(), poolReader = null } = {}) {
  const read = typeof poolReader === 'function' ? poolReader : null;
  if (!read) throw new Error('ModelScope 需要注入 poolReader（默认不读盘）');
  const pool = read();
  const accounts = pool && typeof pool.accounts === 'object' ? Object.values(pool.accounts) : [];
  const usable = accounts.filter((a) => a && a.token && a.state !== 'disabled' && a.disabled !== true);
  if (!usable.length) throw new Error('ModelScope 账号池为空或全不可用（state/ms-pool.json）');
  const a = usable[Math.abs(Math.floor(at)) % usable.length];
  return { key: String(a.key ?? 'ms'), token: String(a.token) };
}

/** 从轮询结果里挖图片 URL / b64，兼容多种返回形状。 */
export function extractImage(result) {
  const data = result?.data ?? result?.result ?? result;
  if (!data) return null;
  const candidates = [
    data.url, data.image_url, data.imageUrl, data.image,
    data.b64_json || data.b64 ? { b64: data.b64_json || data.b64 } : null,
    // 魔搭异步任务的真实结果字段：output_images 是字符串 URL 数组。
    Array.isArray(data.output_images) ? data.output_images[0] : null,
    Array.isArray(data.images) ? data.images[0] : null,
    Array.isArray(data) ? data[0] : null
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (typeof c === 'string') return { url: c };
    if (typeof c === 'object') {
      if (c.url) return { url: c.url };
      if (c.b64_json || c.b64) return { b64: c.b64_json || c.b64 };
    }
  }
  return null;
}

/** 解析提交/轮询状态；成功=SUCCEED/SUCCESS/COMPLETED，失败=FAILED/ERROR/CANCELLED。
 *  注意：提交响应里的 task_status=SUCCEED 不可信（实测失败任务也回 SUCCEED），
 *  唯一可信信号是轮询终态；调用方只在轮询阶段用本函数判终态。 */
export function taskStatus(result) {
  const data = result?.data ?? result?.result ?? result ?? {};
  const s = String(data.task_status ?? data.status ?? data.state ?? '').toUpperCase();
  if (!s) return 'UNKNOWN';
  if (/SUCCEED|SUCCESS|COMPLET|FINISH|DONE/.test(s)) return 'SUCCEEDED';
  if (/FAIL|ERROR|CANCEL|REJECT/.test(s)) return 'FAILED';
  return 'PENDING';
}

/**
 * 真出图：提交异步任务 → 轮询 → 下载 → 返回 { buffer, meta }。
 */
export async function generateMSImage({
  prompt, cfg = {}, at = Date.now(), fetchImpl = null, poolReader = null,
  sleepImpl = null, fsImpl = fs
} = {}) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new Error('出图 prompt 为空');
  if (typeof fetchImpl !== 'function') throw new Error('缺少 fetchImpl（默认不联网）');
  const conf = resolveMSConfig(cfg);
  const acct = pickAccount({ cfg, at, poolReader });
  const headers = { Authorization: `Bearer ${acct.token}`, 'content-type': 'application/json' };
  const submit = await fetchImpl(conf.base + '/images/generations', {
    method: 'POST',
    headers: { ...headers, 'X-ModelScope-Async-Mode': 'true' },
    body: JSON.stringify({ model: conf.model, prompt: text, size: conf.size, n: 1 }),
    timeoutMs: conf.submitTimeoutMs
  });
  if (!submit || submit.ok === false) {
    throw new Error(`ModelScope 提交失败 HTTP ${submit?.status ?? '?'}`);
  }
  const submitted = typeof submit.json === 'function' ? await submit.json() : (submit.data ?? null);
  const taskId = submitted?.task_id ?? submitted?.taskId ?? submitted?.data?.task_id ?? submitted?.id;
  if (!taskId) throw new Error('ModelScope 提交未返回 task_id');

  const sleep = typeof sleepImpl === 'function' ? sleepImpl : (ms) => new Promise((r) => setTimeout(r, ms));
  let image = null;
  for (let i = 0; i < conf.maxPolls; i++) {
    await sleep(conf.pollIntervalMs);
    const pr = await fetchImpl(`${conf.base}/tasks/${encodeURIComponent(String(taskId))}`, {
      method: 'GET',
      // 轮询必带 X-ModelScope-Task-Type，缺了报 task not found + FAILED（假失败）。
      headers: { ...headers, 'X-ModelScope-Task-Type': 'image_generation' },
      timeoutMs: conf.pollTimeoutMs
    });
    if (!pr || pr.ok === false) throw new Error(`ModelScope 轮询失败 HTTP ${pr?.status ?? '?'}`);
    const j = typeof pr.json === 'function' ? await pr.json() : (pr.data ?? null);
    const st = taskStatus(j);
    if (st === 'FAILED') {
      const msg = String(j?.data?.message ?? j?.message ?? j?.error ?? '').slice(0, 120);
      throw new Error(`ModelScope 任务失败${msg ? '：' + msg : ''}`);
    }
    if (st === 'SUCCEEDED') { image = extractImage(j); break; }
  }
  if (!image) throw new Error('ModelScope 任务超时未出图');

  let buf;
  if (image.b64) {
    buf = Buffer.from(String(image.b64), 'base64');
  } else {
    const dl = await fetchImpl(image.url, { method: 'GET', timeoutMs: conf.dlTimeoutMs });
    if (!dl || dl.ok === false) throw new Error(`生成图下载失败 HTTP ${dl?.status ?? '?'}`);
    buf = Buffer.from(await dl.arrayBuffer());
  }
  if (!buf || !buf.length) throw new Error('ModelScope 未返回图片内容');
  if (buf.length > conf.maxBytes) throw new Error(`生成图超过 ${Math.round(conf.maxBytes / 1024 / 1024)}MB，已丢弃`);
  return { buffer: buf, meta: { model: conf.model, size: conf.size, bytes: buf.length, dryRun: false, account: acct.key } };
}

export const DEFAULTS = MS_IMAGE_DEFAULTS;
