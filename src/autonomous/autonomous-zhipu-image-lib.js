// 自主创作 · 智谱 CogView 生图（2026-12-10）：第 3 条实装路线。
// 复用桥接同一份 ZHIPU_API_KEY（~/.dsh/.credentials.yaml，视频生成与摘要链一直在用），不新增凭据。
// 同步 OpenAI 兼容协议：POST /images/generations → data[0].url → 当场下载（图链非永久）。
// 顶层零副作用、可注入 fetch/fs/homeDir/env；密钥只进请求头，绝不写日志或 meta。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ZHIPU_DEFAULTS = Object.freeze({
  endpoint: 'https://open.bigmodel.cn/api/paas/v4/images/generations',
  model: 'cogview-3-flash', // 官方免费模型
  size: '1024x1024',
  timeoutMs: 120000
});

const KEY_ENV = 'ZHIPU_API_KEY';

export function resolveZhipuConfig(cfg = {}) {
  const raw = cfg?.autonomous?.creative?.draw?.zhipu ?? {};
  const n = Number(raw.timeoutMs);
  return {
    endpoint: typeof raw.endpoint === 'string' && raw.endpoint.trim() ? raw.endpoint.trim() : ZHIPU_DEFAULTS.endpoint,
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : ZHIPU_DEFAULTS.model,
    size: typeof raw.size === 'string' && raw.size.trim() ? raw.size.trim() : ZHIPU_DEFAULTS.size,
    timeoutMs: Number.isFinite(n) && n > 0 ? n : ZHIPU_DEFAULTS.timeoutMs
  };
}

/** 与桥接 readCredential 同款：env 优先，再读 ~/.dsh/.credentials.yaml；只返 key，不打印。 */
export function readZhipuKey({ fsImpl = fs, homeDir = os.homedir(), env = process.env } = {}) {
  const fromEnv = String(env?.[KEY_ENV] ?? '').trim();
  if (fromEnv) return fromEnv;
  try {
    const txt = fsImpl.readFileSync(path.join(homeDir, '.dsh', '.credentials.yaml'), 'utf8');
    const m = txt.match(new RegExp(`^\\s*${KEY_ENV}:\\s*(.+)$`, 'm'));
    if (!m) return '';
    return m[1].trim().replace(/^['"]|['"]$/g, '');
  } catch {
    return '';
  }
}

/** 智谱返回 data:[{url}]；兼容 b64_json 与常见别名。 */
export function extractZhipuUrl(json) {
  const d = json?.data ?? json?.result ?? json;
  const first = Array.isArray(d) ? d[0] : (d?.images?.[0] ?? d);
  if (!first) return null;
  if (typeof first === 'string') return first;
  return first.url ?? first.image_url ?? first.imageUrl ?? null;
}

export async function generateZhipuImage({
  prompt, cfg = {}, at = Date.now(), fetchImpl, fsImpl = fs, homeDir, env
} = {}) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new Error('智谱生图缺少 prompt');
  if (typeof fetchImpl !== 'function') throw new Error('智谱生图缺少 fetchImpl');

  const key = readZhipuKey({ fsImpl, homeDir, env });
  if (!key) throw new Error('智谱 KEY 不可用（ZHIPU_API_KEY 环境变量与 .credentials.yaml 都没有）');

  const c = resolveZhipuConfig(cfg);
  const submit = await fetchImpl(c.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: c.model, prompt: text, size: c.size }),
    timeoutMs: c.timeoutMs
  });
  if (!submit.ok) {
    const status = submit.status ?? '?';
    let detail = '';
    try {
      const j = await submit.json();
      detail = String(j?.message ?? j?.error?.message ?? '').slice(0, 120);
    } catch { /* 响应非 JSON，忽略 */ }
    throw new Error(`智谱生图请求失败 HTTP ${status}${detail ? ' ' + detail : ''}`);
  }

  const json = await submit.json();
  const url = extractZhipuUrl(json);
  if (!url) throw new Error('智谱生图未返回图片地址');

  const img = await fetchImpl(url, { method: 'GET', timeoutMs: c.timeoutMs });
  if (!img.ok) throw new Error(`智谱图片下载失败 HTTP ${img.status ?? '?'}`);
  const buffer = Buffer.from(await img.arrayBuffer());

  // 智谱可能返回 JPEG（本机脚本亦如此）；按 magic bytes 标格式，避免审计记录写成 png 却存 jpeg。
  const format = buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpeg'
    : buffer.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : 'unknown';
  // meta 只放非敏感字段：provider/model/size/bytes/format，绝不放 key 或完整 url。
  return {
    buffer,
    meta: { provider: 'zhipu', model: c.model, size: c.size, bytes: buffer.length, format, at }
  };
}
