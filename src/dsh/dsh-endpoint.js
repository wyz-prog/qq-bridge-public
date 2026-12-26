// dsh-endpoint：DSH 端点发现与浏览器会话鉴权（2026-12-11 从 dsh-client.js 逐字节搬出）
// 为什么要独立：这块只依赖操作系统与 DSH home 目录，和 RPC 客户端没有关系；
// 混在一起时 dsh-client 长到 1,178 行，成了"上帝文件"，改端口探测也要读 RPC 协议。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import YAML from 'js-yaml';

/** DSH home：凭据文件与（历史）启动日志都在这里。 */
export function resolveDshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

/**
 * 探测 DSH 桌面版当前真正在监听的回环端口（同步、约 60~120ms）。
 *
 * 为什么需要：DSH 桌面版每次重启/重载都会**新开一个随机端口**的 server 子进程，
 * 而 baseUrl 是写在 config.json 里的一次性快照。端口一漂，桥接就会看着一个
 * 已经没人监听的地址反复重连 —— 现象正是 2026-10-31 晚上那 40 分钟：
 * 「连上 → 0 帧 → 断」每 30 秒一条，所有唤醒卡在「等待 DSH 恢复后补投」，
 * 私聊直接 fetch failed。
 *
 * 关键：Cookie 名与签名载荷都绑在 `host:port`（authority）上，
 * 所以**端口变了必须连 cookie 一起重铸**，否则即使连上新端口也是 401。
 * 调用方拿到新地址后要同时 `invalidateAuth()`，见 bridge 的 resyncDshBaseUrl()。
 *
 * 探测方式与 scripts/detect-dsh-port.mjs 一致：先按镜像名捞 PID，
 * 再在 netstat 里找这些 PID 的 127.0.0.1 LISTENING 端口。
 * 用绝对路径调 Windows 内置命令：裸 `tasklist`/`netstat` 会被 MSYS 版抢占。
 */
const DSH_PROCESS_IMAGE = 'DeepSeek Harness.exe';
// 这些端口属于周边服务（SnowLuma / 桥接控制台），绝不能当 DSH 端口。
const DSH_PORT_EXCLUDE = new Set([3000, 3001, 3100, 5099]);

export function detectDshListeningPort() {
  const ports = listDshListeningPorts();
  return ports.length ? ports[0] : null;
}

/**
 * 列出 DSH 进程在 127.0.0.1 上的**全部**监听端口。
 *
 * 为什么要"全部"而不是第一个（2026-10-31 踩坑）：
 * DSH 桌面版重启后同一个 server 进程会同时监听两个端口
 * （实测 22:55 是 7788 + 64385），其中只有一个是 API —— 另一个对 `/`、`/api/`、
 * `/api/remote.mux` 一律回 404，连上去就是「连上 → 0 帧 → 断」，
 * 和端口写死时一模一样。只看「有没有端口」分不出这两个，必须逐个探活。
 */
export function listDshListeningPorts() {
  const sys = process.env.SystemRoot || 'C:\\Windows';
  let pids = [];
  try {
    const out = execFileSync(path.join(sys, 'System32', 'tasklist.exe'),
      ['/fo', 'csv', '/fi', `imagename eq ${DSH_PROCESS_IMAGE}`],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    pids = [...out.matchAll(new RegExp(`"${DSH_PROCESS_IMAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}","(\\d+)"`, 'g'))]
      .map((m) => m[1]);
  } catch {
    return [];
  }
  if (pids.length === 0) return [];
  try {
    const out = execFileSync(path.join(sys, 'System32', 'netstat.exe'), ['-ano', '-p', 'TCP'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const ports = [];
    for (const m of out.matchAll(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/gim)) {
      const [, host, port, pid] = m;
      if (host === '127.0.0.1' && pids.includes(pid) && !DSH_PORT_EXCLUDE.has(Number(port))) {
        if (!ports.includes(Number(port))) ports.push(Number(port));
      }
    }
    return ports;
  } catch {
    return [];
  }
}

/**
 * 选真正对外的 DSH API 端口（异步、带探活）。
 *
 * 判据是**它的回答**，不是它存不存在：
 *   · 401 / 200 → 是 DSH API（要鉴权或已经放行）；
 *   · 404 → 是桌面版的其它内部服务，连它只会 0 帧。
 * 都探不到就返回 null，让调用方保留当前地址（宁可不动，也不要瞎切）。
 *
 * 2026-11-13 修：「非 404 即 API」这条旧判据在装了 dsh-our-free-model 之后失效了。
 * 该插件的渠道中继（src/chan-relay.js）默认监听 127.0.0.1:8326，对 /api/ 回
 * OpenAI 风格 401（application/json + {"error":{...invalid API key}}），于是
 * alive = [8326, 62302]，按 ports 顺序取第一个就选中了中继口 ——
 * 现象：桥接「连上 8326 → 立即断开」，日志里 [mux] 把 baseUrl 改写成 8326，
 * 随后 /api/session/modelCatalog 全报 HTTP 401（invalid_api_key），dshReady 永远 false。
 *
 * 新判据：先认内核签名 —— DSH 内核口对 /api/ 是
 * 401 + 无 content-type + 裸文本恰好 `unauthorized`；
 * 中继口则是 401 + application/json + JSON 错误体。二者可稳定区分。
 * 认不出内核签名时再退化到旧的「非 404」，保持向后兼容。
 */
export async function resolveDshApiPort({ timeoutMs = 1500, ports: injectedPorts = null } = {}) {
  const ports = injectedPorts || listDshListeningPorts();
  if (ports.length === 0) return null;

  // ① 2026-11-14 02:25 治本：`/v1/models` 强判据优先。
  //    `/api/` 的文本判据会随启动阶段漂移（DSH 刚起、鉴权中间件未挂时可能回 200 空体，
  //    于是中继口 8326 被下面的 ② open 分支认成 API 口，mux 把 baseUrl 改写成它，
  //    之后 /api/session/modelCatalog 全报 invalid_api_key）。实测 01:46 与 02:04 两轮复发。
  //    稳定特征只有一个：真 API 口在 /v1/models 上回 200 + {"object":"list","data":[...]}，
  //    同进程其余口（中继 8326、内部 57466/67/68、Web 7788）一律非 200。
  const strict = (await Promise.all(ports.map(async (port) => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: ctrl.signal });
      const text = await res.text().catch(() => '');
      clearTimeout(timer);
      if (res.status !== 200) return null;
      const js = JSON.parse(text);
      return js !== null && js.object === 'list' && Array.isArray(js.data) ? port : null;
    } catch {
      return null;
    }
  }))).filter((p) => p !== null);
  if (strict.length) return strict[0];

  // ② 回退：/api/ 文本判据（DSH 启动早期 /v1/models 尚未就绪时仍可用）。
  const probe = async (port) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/`, { signal: ctrl.signal });
      const body = (await res.text().catch(() => '')).trim().slice(0, 32);
      if (res.status === 404) return null;
      return { port, status: res.status, body };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const results = await Promise.all(ports.map(probe));
  const alive = results.filter((p) => p !== null);
  if (alive.length === 0) return null;
  // ① 内核签名优先：401 + 裸文本 "unauthorized"（中继口是 JSON 错误体，骗不过这一关）
  const kernel = alive.find((p) => p.status === 401 && p.body === 'unauthorized');
  if (kernel) return kernel.port;
  // ② 200 且不是 JSON 错误体：已经放行过的内核口
  const open = alive.find((p) => p.status === 200 && !p.body.startsWith('{'));
  if (open) return open.port;
  // ③ 退化：仍按「非 404」取第一个（兼容未来内核改文案的情况）。
  //
  // ⚠️ 2026-11-13 22:35 治本：退化前必须踢掉「401 + JSON 错误体」。
  // 这类端口是 DSH 的**其它内部服务**，不是 API 口 —— 实测同一时刻存在三个：
  //   · 58331 = API 口：/api/ 401 + 裸文本 unauthorized，/v1/chat/completions 200
  //   · 58332 = 内部口：/api/ 401 + JSON，/v1/ 回 401 "missing or invalid Authorization bearer"
  //   · 8326  = dsh-our-free-model 中继口：401 + JSON "Missing or invalid API key"
  // 旧版 alive[0] 会挑中 58332，mux 把 baseUrl 改写过去，随后的模型链探针拿到
  // "missing or invalid Authorization bearer" → 判成账号级故障 → router 被锁 24 小时，
  // 私聊链首 loomy-glm 整晚不上班（2026-11-13 现场）。
  // 认不出内核签名时宁可返回 null（保留当前地址），也绝不把内部口当前端。
  const rest = alive.filter((p) => !(p.status === 401 && p.body.startsWith('{')));
  if (rest.length) return rest[0].port;
  return null;
}


/**
 * 自动发现 DSH 的进程启动 token（新版 DSH 把它打印在 `dsh web` 的 URL 上）。
 *
 * 注意：0.1.7 的启动 token 由 processLaunchToken() 现场生成（32 字节随机数，
 * 只存在内存 WeakMap 里，**不落盘、不可推导**），所以「读日志」这条路只有
 * 在启动器把 `dsh web` 的 stdout 重定向到文件时才成立。guard 退役后
 * boot-guard.ps1 不再写 ~/.dsh/guard/logs/server-*.out.log，日志里剩下的是
 * **旧进程的陈旧 token**，拿它换 Cookie 只会得到 401。
 * 因此这里只是最后的兜底，主路径是 {@link discoverDshSessionCookie}。
 *
 * 查找顺序：环境变量 DSH_LAUNCH_TOKEN → DSH_HOME/logs（新启动器）→
 * DSH_HOME/guard/logs（guard 时代的历史日志，按时间从新到旧）。
 */
export function discoverDshLaunchToken() {
  const fromEnv = process.env.DSH_LAUNCH_TOKEN;
  if (typeof fromEnv === 'string' && /^[A-Za-z0-9_-]{16,}$/.test(fromEnv)) return fromEnv;
  const home = resolveDshHome();
  // DSH_HOME/logs 是退役 guard 之后约定的启动日志位置；guard/logs 保留兼容。
  const dirs = [path.join(home, 'logs'), path.join(home, 'guard', 'logs')];
  for (const logsDir of dirs) {
    let files;
    try {
      files = fs.readdirSync(logsDir)
        .filter((name) => /^server-.*\.(?:out\.)?log$/.test(name))
        .map((name) => ({ name, mtime: fs.statSync(path.join(logsDir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
    } catch {
      continue;
    }
    for (const { name } of files) {
      try {
        const text = fs.readFileSync(path.join(logsDir, name), 'utf8');
        const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
        if (match) return match[1];
      } catch {
        // 单个日志文件可能正被 DSH 占用/轮转，跳过继续看更早的日志。
      }
    }
  }
  return '';
}

// ── 浏览器会话 Cookie 铸造（不依赖进程启动 token）────────────────────────────
// 背景：进程启动 token 是现生成、只在内存里的随机数，进程一重启就失效，且只有
// 「启动器记了 stdout 日志」时才能被发现——DSH 每升一次级、启动方式每变一次，
// 这条链路就要重新适配一次。
//
// DSH 另有一份**持久化**的会话签名密钥：credentials 里的
// `client-connection/browser-session`（32 字节，首次生成后长期不变）。浏览器
// Cookie 就是用它做 HMAC 签名的，服务端校验（dsh-client-connection 的
// isAuthenticated）只要求：
//   · cookie 名 = 'dsh-auth-' + base64url(sha256(authority))
//   · payload.authority === authority（Host 头，例如 127.0.0.1:3080）
//   · issuedAt <= now < expiresAt 且 expiresAt - issuedAt <= cookieMaxAgeDays（默认 30 天）
// 所以本机同用户进程可以**离线铸造**一个合法 Cookie，完全绕开启动 token。
// 权限没有提升：桥接本来就用启动 token 换到同等会话权限，这里只是换了一条
// 不依赖「启动器有没有记日志」的路。签名密钥不可用时返回空串，调用方回退到
// 启动 token 交换。
export const BROWSER_SESSION_KEY = 'client-connection/browser-session';
const COOKIE_PAYLOAD_VERSION = 1;
const COOKIE_PREFIX = 'dsh-auth-';
const SECRET_BYTES = 32;
/** 铸造 Cookie 的有效期：远小于 DSH 默认上限（30 天），够用且留足余量。 */
export const MINTED_COOKIE_LIFETIME_MS = 60 * 60 * 1000;
/** 到期前多久主动重铸。铸造是纯本地 HMAC（无网络往返），提前换比撞 401 再重试便宜。 */
export const MINTED_COOKIE_REFRESH_MARGIN_MS = 5 * 60 * 1000;

const base64url = (buffer) => Buffer.from(buffer).toString('base64')
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/**
 * 读取 DSH 持久化的浏览器会话签名密钥。
 * @returns 32 字节密钥；文件缺失/被占用/结构不符时返回 null（调用方回退）。
 */
export function readBrowserSessionSecret() {
  try {
    const doc = YAML.load(fs.readFileSync(path.join(resolveDshHome(), '.credentials.yaml'), 'utf8'));
    const record = doc?.records?.[BROWSER_SESSION_KEY];
    if (record?.kind !== 'grant' || record?.payload?.version !== 1) return null;
    const secret = record.payload.secret;
    if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]+$/.test(secret)) return null;
    const decoded = Buffer.from(secret.replaceAll('-', '+').replaceAll('_', '/'), 'base64');
    // 长度必须正好 32 字节；否则说明 DSH 换了密钥方案，宁可回退也不发坏 Cookie。
    return decoded.byteLength === SECRET_BYTES ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * 用签名密钥为指定 DSH 地址铸造一个会话 Cookie。
 * @param baseUrl - DSH 基址；其 authority（host:port）会绑定进 Cookie 名与签名载荷。
 * @param secret - {@link readBrowserSessionSecret} 返回的密钥。
 * @param options.lifetimeMs - Cookie 有效期。
 * @returns 可直接放进 Cookie 头的 `name=value` 串。
 */
export function mintBrowserSessionCookie(baseUrl, secret, { lifetimeMs = MINTED_COOKIE_LIFETIME_MS } = {}) {
  const authority = new URL(String(baseUrl)).host;
  if (!authority) throw new Error('DSH baseUrl has no authority');
  const issuedAt = Date.now();
  const expiresAt = issuedAt + lifetimeMs;
  const body = base64url(Buffer.from(JSON.stringify({
    version: COOKIE_PAYLOAD_VERSION, authority, issuedAt, expiresAt
  }), 'utf8'));
  const signature = base64url(createHmac('sha256', secret).update(body).digest());
  const name = COOKIE_PREFIX + base64url(createHash('sha256').update(authority).digest());
  return `${name}=v1.${body}.${signature}`;
}

/**
 * 一步到位：为本机 DSH 铸造会话 Cookie。
 * @returns Cookie 串；密钥不可用时返回 ''（调用方回退到启动 token 交换）。
 */
export function discoverDshSessionCookie(baseUrl, options) {
  const secret = readBrowserSessionSecret();
  if (!secret) return '';
  try {
    return mintBrowserSessionCookie(baseUrl, secret, options);
  } catch {
    return '';
  }
}

/**
 * baseUrl 是否指向本机回环地址。
 *
 * 用途：DSH 的 launch token 是进程启动凭据，换 Cookie 时必须放进 URL 查询串，
 * 一旦发往非回环地址就等于把凭据交给中途的任何一环（代理日志、抓包、对端记录）。
 * 所以默认只允许回环，远程部署需要显式 opt-in。
 */
export function isLoopbackBase(baseUrl) {
  try {
    const u = new URL(String(baseUrl));
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (host === '::1' || host === '[::1]') return true;
    // 127.0.0.0/8 整个网段都是回环
    return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  } catch {
    return false;
  }
}
// dsh-client 里保留同名转发，外部调用方（bridge.js 等）不用改 import 路径。
