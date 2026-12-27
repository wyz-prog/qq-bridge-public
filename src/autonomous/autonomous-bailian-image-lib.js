// 自主创作 · 阿里百炼 通义万相 生图（2026-12-24）：第 4、5 档（快/精两条）。
// 为什么加这两档：agnes / modelscope / zhipu 全是免费额度路线，一家挂了整条 draw 就断；
// 百炼是**计费**路线（走本机已有 BAILIAN_API_KEY，阿里云账户余额），定位是"免费额度都挂了时的保底"。
// 协议：异步任务制——POST 提交拿 task_id → 轮询 /tasks/{id} 到 SUCCEEDED → 下载 results[0].url。
// 铁律同 zhipu：顶层零副作用、可注入 fetch/fs/homeDir/env；key 只进请求头，绝不写日志或 meta。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BAILIAN_DEFAULTS = Object.freeze({
  endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis',
  taskBase: 'https://dashscope.aliyuncs.com/api/v1/tasks',
  size: '1024*1024',
  pollMs: 3000,
  timeoutMs: 180000,
  // 两档：turbo 快而便宜，plus 慢一点但细节好。
  models: Object.freeze({
    'bailian-turbo': 'wanx2.1-t2i-turbo',
    'bailian-plus': 'wanx2.1-t2i-plus'
  })
});

const KEY_ENV = 'BAILIAN_API_KEY';

export function resolveBailianConfig(cfg = {}, tier = 'bailian-turbo') {
  const raw = cfg?.autonomous?.creative?.draw?.bailian ?? {};
  const models = raw.models && typeof raw.models === 'object' ? raw.models : BAILIAN_DEFAULTS.models;
  const pickNum = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    endpoint: typeof raw.endpoint === 'string' && raw.endpoint.trim() ? raw.endpoint.trim() : BAILIAN_DEFAULTS.endpoint,
    taskBase: typeof raw.taskBase === 'string' && raw.taskBase.trim() ? raw.taskBase.trim() : BAILIAN_DEFAULTS.taskBase,
    model: typeof models[tier] === 'string' && models[tier].trim() ? models[tier].trim() : BAILIAN_DEFAULTS.models[tier],
    size: typeof raw.size === 'string' && raw.size.trim() ? raw.size.trim() : BAILIAN_DEFAULTS.size,
    pollMs: pickNum(raw.pollMs, BAILIAN_DEFAULTS.pollMs),
    timeoutMs: pickNum(raw.timeoutMs, BAILIAN_DEFAULTS.timeoutMs)
  };
}

/** env 优先，再读 ~/.dsh/.credentials.yaml；只返 key，不打印。 */
export function readBailianKey({ fsImpl = fs, homeDir = os.homedir(), env = process.env } = {}) {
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

const shortDetail = (j) => String(j?.message ?? j?.output?.message ?? j?.error?.message ?? j?.code ?? '').slice(0, 120);

export async function generateBailianImage({
  prompt, tier = 'bailian-turbo', cfg = {}, at = Date.now(), fetchImpl, fsImpl = fs, homeDir, env, sleepImpl
} = {}) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new Error('百炼生图缺少 prompt');
  if (typeof fetchImpl !== 'function') throw new Error('百炼生图缺少 fetchImpl');

  const key = readBailianKey({ fsImpl, homeDir, env });
  if (!key) throw new Error('百炼 KEY 不可用（BAILIAN_API_KEY 环境变量与 .credentials.yaml 都没有）');

  const c = resolveBailianConfig(cfg, tier);
  const wait = typeof sleepImpl === 'function' ? sleepImpl : (ms) => new Promise((r) => setTimeout(r, ms));

  const submit = await fetchImpl(c.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' },
    body: JSON.stringify({
      model: c.model,
      input: { prompt: text },
      parameters: { size: c.size, n: 1 }
    }),
    timeoutMs: 60000
  });
  if (!submit.ok) {
    let detail = '';
    try { detail = shortDetail(await submit.json()); } catch { /* 非 JSON 忽略 */ }
    throw new Error(`百炼生图提交失败 HTTP ${submit.status}${detail ? ' ' + detail : ''}`);
  }
  const submitted = await submit.json();
  const taskId = submitted?.output?.task_id;
  if (!taskId) {
    const why = shortDetail(submitted);
    throw new Error(`百炼生图未拿到 task_id${why ? '：' + why : ''}`);
  }

  const deadline = Date.now() + c.timeoutMs;
  let url = null;
  let lastStatus = 'PENDING';
  while (Date.now() < deadline) {
    await wait(c.pollMs);
    const q = await fetchImpl(`${c.taskBase}/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      timeoutMs: 30000
    });
    if (!q.ok) throw new Error(`百炼任务查询失败 HTTP ${q.status}`);
    const qb = await q.json();
    lastStatus = String(qb?.output?.task_status ?? '');
    if (lastStatus === 'SUCCEEDED') { url = qb?.output?.results?.[0]?.url ?? null; break; }
    if (lastStatus === 'FAILED' || lastStatus === 'CANCELED' || lastStatus === 'UNKNOWN') {
      throw new Error(`百炼生图任务 ${lastStatus}${shortDetail(qb) ? '：' + shortDetail(qb) : ''}`);
    }
  }
  if (!url) throw new Error(`百炼生图超时（最后状态 ${lastStatus || '未知'}）`);

  const img = await fetchImpl(url, { method: 'GET', timeoutMs: 120000 });
  if (!img.ok) throw new Error(`百炼图片下载失败 HTTP ${img.status ?? '?'}`);
  const buffer = Buffer.from(await img.arrayBuffer());

  const format = buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpeg'
    : buffer.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : 'unknown';
  // meta 只放非敏感字段，绝不放 key 或完整 url。
  return {
    buffer,
    meta: { provider: tier, model: c.model, size: c.size, bytes: buffer.length, format, at }
  };
}
