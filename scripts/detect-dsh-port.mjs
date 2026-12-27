#!/usr/bin/env node
// detect-dsh-port.mjs — 从 DeepSeek Harness.exe 的监听端口反查 API 地址并回写 config.json
// 用法: node scripts/detect-dsh-port.mjs [--wait]
//   --wait: 循环重试（开机自启场景，DSH 可能还没起完），最长 120 秒
import { execFileSync } from 'node:child_process';
import { EXE } from './lib-exe.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');
const EXCLUDE = new Set([3000, 3001, 3100, 5099]); // SnowLuma / 桥接控制台 / SnowLuma WebUI
const WAIT = process.argv.includes('--wait');
const MAX_MS = 120000, STEP_MS = 3000;

function dshPids() {
  try {
    const out = execFileSync(EXE('tasklist'), ['/fo', 'csv', '/fi', 'imagename eq DeepSeek Harness.exe'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    return [...out.matchAll(/"DeepSeek Harness\.exe","(\d+)"/g)].map(m => m[1]);
  } catch { return []; }
}

function listeningPorts(pids) {
  if (!pids.length) return [];
  try {
    const out = execFileSync(EXE('netstat'), ['-ano', '-p', 'TCP'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const set = new Set();
    for (const m of out.matchAll(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/gim)) {
      const [, host, port, pid] = m;
      if (pids.includes(pid) && host === '127.0.0.1' && !EXCLUDE.has(Number(port))) set.add(Number(port));
    }
    return [...set];
  } catch { return []; }
}

function detectOncePorts() {
  return listeningPorts(dshPids());
}

/**
 * 2026-11-14 02:25：`/v1/models` 是唯一稳定判据（与 dsh-port-watchdog.mjs 同口径）。
 * 真 API 口回 200 + {"object":"list","data":[...]}；其余端口（中继口 8326、
 * 内部服务口 57466/67/68、Web 口 7788）在同一时刻一律非 200。
 * `/api/` 的文本判据会随启动阶段漂移，只能当回退。
 */
async function isDshApiPortStrict(port, timeoutMs = 1500) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: ctrl.signal });
    const text = await res.text().catch(() => '');
    clearTimeout(t);
    if (res.status !== 200) return false;
    const js = JSON.parse(text);
    return js !== null && js.object === 'list' && Array.isArray(js.data);
  } catch {
    return false;
  }
}

// 2026-10-31：同一进程会同时监听两个口（实测 7788 + 64385），其中只有一个是 API，
// 另一个对 /api/ 回 404 —— 连它只会「连上就断、一帧没有」。
// 所以不能取 ports[0]，必须逐个探活，选真的会回应 API 请求的那个。
async function pickApiPort(ports) {
  // ① 强判据优先（2026-11-14）：/v1/models 命中即定案。
  const strict = (await Promise.all(
    ports.map(async (p) => ((await isDshApiPortStrict(p)) ? p : null)),
  )).filter((p) => p !== null);
  if (strict.length) return strict[0];

  // ② 回退：/api/ 文本判据（DSH 启动早期 /v1/models 尚不可用时）。
  const probes = [];
  for (const port of ports) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(`http://127.0.0.1:${port}/api/`, { signal: ctrl.signal });
      const ctype = String(res.headers.get('content-type') || '');
      const body = (await res.text().catch(() => '')).trim().slice(0, 32);
      clearTimeout(t);
      if (res.status !== 404) probes.push({ port, status: res.status, ctype, body });
    } catch { /* 下一个 */ }
  }
  // 2026-11-13 修：dsh-our-free-model 插件的渠道中继默认占 127.0.0.1:8326（src/chan-relay.js
  // 写死的默认口），对 /api/ 回 OpenAI 风格 401（application/json + {"error":{...invalid API key}}）。
  // 旧判据「非 404 即 API 口」会选中它 → 桥接连上后 0 帧、/api 全报 invalid_api_key。
  // 内核口（实测 62302）的特征是：401 + 无 content-type + 裸文本 "unauthorized"。
  // 新判据：先认内核签名（401 且 body 恰为 unauthorized），再退化到「非 404」。
  const kernel = probes.find(p => p.status === 401 && p.body === 'unauthorized');
  if (kernel) return kernel.port;
  // 2026-11-13 22:35 修（与 src/dsh-client.js#resolveDshApiPort 同口径）：
  // 「401 + application/json」是 DSH 的**其它内部服务口**，不是 API 口。实测同一时刻：
  //   58331 API 口   → /api/ 401 裸文本 unauthorized，/v1/chat/completions 200
  //   58332 内部口   → /api/ 401 JSON，/v1/ 回 401 "missing or invalid Authorization bearer"
  //   8326  中继口   → /api/ 401 JSON "Missing or invalid API key"
  // 旧版 `find(p => p.status !== 404)` 会挑中 58332，把 baseUrl 写成它，
  // 模型链探针随即拿到 Authorization bearer 错误 → router 被误封 24 小时。
  const fallback = probes.find(p => p.status !== 404 && !(p.status === 401 && p.ctype.includes('application/json')));
  if (fallback) return fallback.port;
  // 2026-11-04 修：以前兜底返回 ports[0]，但 DSH 启动瞬间 Web 口（如 7788，/api/=404）
  // 先开、API 口（如 54705，/api/=401）还没监听 → 会把 Web 口写进 config.json。
  // 实测后果：桥靠自身端口发现才没哑，但其它脚本会连错端口。
  // 宁可返回 null 让 --wait 继续等下一轮，绝不写未经探活的端口。
  return null;
}

let port = null;
{
  const cands = detectOncePorts();
  if (cands.length) port = await pickApiPort(cands);
}
if (!port && WAIT) {
  const deadline = Date.now() + MAX_MS;
  while (!port && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, STEP_MS));
    const cands = detectOncePorts();
    if (cands.length) port = await pickApiPort(cands);
  }
}

if (!port) {
  console.error('[detect-dsh-port] 未找到 DeepSeek Harness.exe 的监听端口（进程未运行？）');
  process.exit(1);
}

const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
const next = `http://127.0.0.1:${port}`;
const prev = cfg.dsh?.baseUrl; // 先存旧值，否则写盘后日志会打印成「新值 -> 新值」
if (prev === next) {
  console.log(`[detect-dsh-port] baseUrl 无变化: ${next}`);
} else {
  cfg.dsh.baseUrl = next;
  fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2));
  console.log(`[detect-dsh-port] baseUrl 已更新: ${prev ?? '(旧值)'} -> ${next}`);
}
