// mcp-snowluma-safe 的基础设施层（2026-12-15 抽出·第一刀）。
// 配置 / 白名单 / OneBot 调用 / 控制台地址与 token / 错误文本化 / 消息 schema / 重试口径。
// 第二刀（同日）：控制台 API 调用层 agentApi / agentHeaders / agentApiLongPoll / legacyReadToolAllowed。
// 88 个 qq_* 工具都在主文件里调这一层。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readRawConfig } from '../raw-config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function loadConfig() {
  return readRawConfig() ?? {};
}

export const cfg = loadConfig();

export function getConfig() {
  return loadConfig();
}

export function getAccess() {
  const c = getConfig();
  return {
    allowGroups: (c.allow?.groups ?? []).map(String),
    allowPrivate: (c.allow?.private ?? []).map(String),
    denyGroups: (c.deny?.groups ?? []).map(String),
    denyPrivate: (c.deny?.private ?? []).map(String),
    allowAllWhenEmpty: c.allowAllWhenEmpty === true
  };
}

export function getOneBotConfig() {
  const c = getConfig();
  return {
    httpUrl: (c.snowluma?.httpUrl ?? 'http://127.0.0.1:3000').replace(/\/+$/, ''),
    token: c.snowluma?.accessToken ?? ''
  };
}

// 与 bridge.allowed 保持一致：allow 列表为空时按 allowAllWhenEmpty 放行
export function isAllowed(allowList, denyList, id, allowAllWhenEmpty) {
  const s = String(id);
  if (denyList.includes(s)) return false;
  if (allowList.length > 0) return allowList.includes(s);
  return allowAllWhenEmpty;
}

// 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
// 2026-12-15：这段和 src/text/text-guards.js 里的是同一份实现（clone-gate 报 17 行重复），
// 直接复用它，别再各写一份 —— 两处一起改才不会漂。
export { unquoteJsonString } from '../text/text-guards.js';

// 说明：本文件曾经有一对 escapeCqText() / messageSegments()，用于在 MCP 侧构造消息段。
// 它们从来没有被任何工具调用（发送一律走桥接的 /api/send/*，由桥接统一构造文本段并做
// CQ 转义，见 bridge.js 的 onebotSend），属于"看起来在防护、实际是死代码"的假安全。
// 这里直接删除，避免以后有人以为 MCP 侧还有一道 CQ 转义而放松桥接那一层。

export async function onebot(action, params = {}) {
  const { httpUrl, token } = getOneBotConfig();
  const url = `${httpUrl}/${action}`;
  const payload = JSON.stringify(params);
  let res = null;
  for (let attempt = 1; ; attempt += 1) {
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: payload,
        signal: AbortSignal.timeout(15000)
      });
      break;
    } catch (error) {
      // 与 agentApi 同一口径：默认 httpUrl 就是桥接自己的 3000 端口，桥接重启时同样有
      // 5~7 秒空窗。但 OneBot 这边全是**动作类 POST**（发消息/撤回/取群成员），所以
      // 只重试「请求确定没送到」的 ECONNREFUSED 一类；ECONNRESET 一律不重试 ——
      // 那可能已经发出去了，重试会把同一条消息发两遍。
      const code = netErrCode(error);
      if (!RETRY_NEVER_SENT.has(code) || attempt > RETRY_DELAYS.length) throw error;
      await sleepMs(RETRY_DELAYS[attempt - 1]);
    }
  }
  if (!res.ok) {
    const hint = res.status === 426 ? '；HTTP 426 通常表示 httpUrl 指向了 WebSocket 端口，请检查 config.json 的 snowluma.httpUrl 是否为 OneBot HTTP API 地址' : '';
    throw new Error(`HTTP ${res.status}${hint}`);
  }
  const body = await res.json();
  if (body.status !== 'ok' || body.retcode !== 0) {
    throw new Error(`OneBot ${action} 失败: retcode=${body.retcode} ${body.wording ?? ''}`);
  }
  return body.data;
}

// 桥接控制台/内部 Agent API 访问：二代仿真模式的状态工具都通过这里读写桥接内存态。
export function agentApiBase() {
  const port = Number(getConfig().consolePort) || 3100;
  return `http://127.0.0.1:${port}`;
}
export function readConsoleToken() {
  // 每次请求都重新读取，优先 config.json 里的 consoleToken，其次 state/console-token，
  // 避免 token 变化后 MCP 仍使用启动时缓存的旧值导致一直 401。
  //
  // 必须与桥接的校验口径**完全一致**（bridge.js 的 startConsoleServer：长度 16~128、
  // 只允许 [A-Za-z0-9_-]，不合法就忽略并回退 state/console-token）。否则用户手填一个
  // 短令牌时桥接会正常运行，而 MCP 拿着这个桥接根本不认的值去请求 —— 每个工具都 401，
  // 且错误信息里看不出原因是"config.json 里的令牌格式不合法"。
  try {
    const c = getConfig();
    const configured = String(c.consoleToken ?? '').trim();
    if (/^[A-Za-z0-9_-]{16,128}$/.test(configured)) return configured;
  } catch {}
  try {
    const tokenFile = path.join(ROOT, 'state', 'console-token');
    return fs.readFileSync(tokenFile, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * 身份票（2026-12-19）：绑人，不绑窗口。
 *
 * 由来：家会话不是二代会话，永远拿不到会话票，18:16 她的原话是「这个群的令牌我手上没有，
 * 从家里发不出去」。所以由 **MCP 进程自己读盘补齐**，模型只需要知道「不填 token 就是用自己的
 * 身份」——这串字符从头到尾不进 prompt、不进回复，也不需要她记。
 *
 * 边界：桥接那边仍会按 config.allow 白名单 + 每小时/每日配额判一次（identity-quota-lib.js），
 * 这里补票不等于放权。
 */
export function identityToken() {
  try {
    const file = path.join(ROOT, 'state', 'identity-token.json');
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const t = String(j?.token ?? '').trim();
    return /^[0-9a-f]{64}$/.test(t) ? t : '';
  } catch {
    return '';
  }
}

/** 给了会话票就用会话票（在群里正常说话走这条）；没给就用身份票（从家里/别处走过去）。 */
export function resolveAgentToken(token) {
  const given = typeof token === 'string' ? token.trim() : '';
  return given || identityToken();
}

/**
 * 把桥接返回的 `error` 变成可读文本。
 *
 * 为什么必须有：桥接个别分支会回一个**对象**（例如 `{code, message}`），直接
 * `new Error(obj)` 会把它 String 成 "[object Object]" —— 模型和运维都读不到任何信息。
 * r3 的已知未修项里就记着 `qq_wait_for_messages` 出现过 `error: "\"Error: [object Object]\""`。
 */
export function errorText(value, fallback) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    try {
      const text = JSON.stringify(value);
      if (text && text !== '{}') return text.slice(0, 500);
    } catch {}
    const message = value.message ?? value.msg ?? value.error;
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 500);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

/**
 * 「一条或多条消息」字段的 schema 工厂。
 *
 * 为什么不用 `z.union([z.array(z.string()).min(1), z.string()])`：
 *   zod 的 union 会输出成 `anyOf`，而严格上游（如灵犀）**直接拒收 anyOf / 联合 type**，
 *   整个工具集 400「参数错误」——一个字段能把 80+ 个工具全废掉。
 *
 * 改用 preprocess 把「字符串」归一化成数组，对外只暴露单一形态：
 *   {"type":"array","items":{"type":"string"},"minItems":1}   ← 无 anyOf、无联合 type
 * 入参兼容度反而更高：
 *   - 真实数组           → 原样
 *   - 单条字符串 "你好"   → ["你好"]
 *   - JSON 数组串 '["a"]' → ["a"]（模型把数组序列化成字符串的老习惯仍然有效）
 *
 * 消费侧本来就接受数组或字符串，归一化后只会走数组分支，行为不变。
 */
export function messagesSchema() {
  return z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map(String);
      } catch {}
    }
    return [value];
  }, z.array(z.string()).min(1));
}

/**
 * 连接层瞬时失败的重试口径。
 *
 * 为什么需要：桥接每次 `clean-exit` 后由守护进程重新拉起，从进程退出到控制台端口
 * 真正 listen 之间有 5~7 秒空窗（实测 2026-11-24：23:15:20 [clean-exit] → 23:15:27
 * 「本地控制台已启动：http://127.0.0.1:3100」；当天这种退出有 17 次）。原实现是裸
 * fetch、零重试，任何一次工具调用落进空窗就把 `fetch failed` 直接抛给模型 —— 模型
 * 据此判定「工具坏了 / 读不到消息」，那一回合可能整轮不吭声（用户视角=它没理我）。
 *
 * 口径：宁可少重试，绝不重复产生副作用。
 *   - HTTP 状态码、`ok:false`、业务错误 **一律不重试** —— 那是服务端给出的明确答复，
 *     重试只会把同一个错误再问一遍。
 *   - 超时（AbortError / TimeoutError）不重试 —— 请求多半已到服务端且在处理，
 *     重试会让等待翻倍，并且对 send_burst / generate-* 这类长任务重复触发副作用。
 *   - A 类（请求确定没送到）：ECONNREFUSED / EHOSTUNREACH / ENETUNREACH /
 *     EAI_AGAIN / ENOTFOUND —— 任何方法都可安全重试，这正是重启空窗的形态。
 *   - B 类（请求可能已被处理）：ECONNRESET / EPIPE / UND_ERR_SOCKET /
 *     UND_ERR_CLOSED —— **只有幂等方法（GET/HEAD/OPTIONS）才重试**；POST 重试会让
 *     「发一条消息」变成发两条。
 */
export const RETRY_NEVER_SENT = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ENOTFOUND']);
export const RETRY_MAYBE_SENT = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'UND_ERR_HEADERS_TIMEOUT']);
// 退避序列刻意拉到 8.5 秒，覆盖实测的空窗长度（约 5~7 秒）：
// 尝试时刻 0 → 0.5s → 2.0s → 5.0s → 8.5s。用 400ms/1200ms 那种"标准短退避"
// 会在第 1.6 秒就放弃，正好还落在空窗里 —— 等于没修。代价是桥接真的挂了时，
// 单次工具调用要多等 8.5 秒才报错，这个代价换"不再误报工具故障"是值得的。
export const RETRY_DELAYS = [500, 1500, 3000, 3500];

/** 从 undici 的嵌套错误里挖出最内层的网络错误码（`fetch failed` 的 cause 链可能有两三层）。 */
export function netErrCode(err) {
  let cur = err;
  for (let depth = 0; depth < 4 && cur; depth += 1) {
    const code = cur.code ?? cur.errno;
    if (typeof code === 'string' && code) return code.toUpperCase();
    cur = cur.cause;
  }
  return '';
}

/** 请求体是否可重放：流式 body 用第二次会已消费，重试会静默变成空请求。 */
export function bodyReplayable(body) {
  if (body === undefined || body === null) return true;
  if (typeof body === 'string') return true;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(body)) return true;
  if (body instanceof Uint8Array) return true;
  return false;
}

export const sleepMs = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function agentApi(path, init = {}) {
  const timeoutMs = init.timeoutMs || 15000;
  const { timeoutMs: _omit, retry, ...rest } = init;
  const headers = agentHeaders(rest.headers);
  const method = String(rest.method || 'GET').toUpperCase();
  const idempotent = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const replayable = bodyReplayable(rest.body);
  const maxAttempts = retry === false || !replayable ? 1 : RETRY_DELAYS.length + 1;
  const url = `${agentApiBase()}${path}`;
  let res = null;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    try {
      // signal 每次尝试重新建：同一个 AbortSignal 复用会在超时后立刻把后续尝试也判死。
      res = await fetch(url, { ...rest, headers, signal: AbortSignal.timeout(timeoutMs) });
      break;
    } catch (error) {
      const code = netErrCode(error);
      const neverSent = RETRY_NEVER_SENT.has(code);
      const maybeSent = RETRY_MAYBE_SENT.has(code);
      const canRetry = (neverSent || (maybeSent && idempotent)) && attempts < maxAttempts;
      if (!canRetry) {
        // 已经重试过还失败：把「不是工具坏了、是桥接在重启」写进错误文本里，
        // 否则模型只会看到一句 fetch failed，然后自己编一套排查路径。
        if (attempts > 1) {
          const hint = `（已重试 ${attempts - 1} 次仍失败，网络层 ${code || '连接失败'}；`
            + `桥接可能正在重启，稍等几秒重试一次即可，别当成工具永久故障）`;
          error.message = `${error.message || 'fetch failed'}${hint}`;
        }
        throw error;
      }
      // 重试一旦真的发生就打一行 stderr：DSH 会把它收进自己的日志。
      // 没有这行，事后只能靠"红字有没有再出现"反推补丁在不在跑 —— 而重试成功时恰恰不留痕迹。
      try {
        process.stderr.write(`[mcp-snowluma] ${method} ${path} 连接失败(${code || 'unknown'})，`
          + `${RETRY_DELAYS[attempts - 1]}ms 后第 ${attempts + 1}/${maxAttempts} 次尝试（桥接可能在重启）\n`);
      } catch { /* 日志写不出去不能影响重试本身 */ }
      await sleepMs(RETRY_DELAYS[attempts - 1]);
    }
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    throw new Error(errorText(body?.error, `桥接 API HTTP ${res.status}`));
  }
  // 桥接的部分端点会用 200 + {ok:false,error} 表达业务失败（例如发送被审计拦截）。
  // 不检查 body.ok 会把「被拦截」当成「发送成功」上报给模型 —— 模型据此认为消息已发出，
  // 于是不再重试也不告诉用户，是典型的静默错误。
  if (body && typeof body === 'object' && body.ok === false) {
    throw new Error(errorText(body.error, '桥接 API 返回 ok:false（未说明原因）'));
  }
  return body;
}

/**
 * 桥接 API 请求头（含控制台令牌、x-agent-call 与调用方附加头）。
 * 拆出来是为了长轮询通道复用同一套鉴权，避免两条通路口径漂移。
 */
export function agentHeaders(extra = {}) {
  const consoleToken = readConsoleToken();
  const headers = {
    'content-type': 'application/json',
    ...(consoleToken ? { 'x-console-token': consoleToken } : {}),
    ...(extra ?? {})
  };
  // 声明「这是一次智能体调用」。桥接据此把「没带会话令牌」判定为**拒绝**，而不是
  // 退化成「管理端全权」——所以这个头绝不能随 token 一起被省略。历史上 331/355/379/877
  // 行用 `...(token ? {headers:{...}} : {})` 把整个头省掉了，于是「模型漏传 token」
  // 不是被拒绝，反而提权成控制台权限（confused deputy）。
  // 令牌本身仍然只在真有时才发：/api/status 的模式探测（legacyReadToolAllowed）本来就是
  // 无令牌调用，桥接对它单独放行并按最小对象返回。
  headers['x-agent-call'] = '1';
  return headers;
}

/**
 * 长轮询专用 POST（`node:http`，不经过 undici）。
 *
 * 为什么必须单独一条：Node 的全局 `fetch` 是 undici，自带 300 秒 `headersTimeout`。
 * 而 `qq_wait_for_messages` 的常规用法就是 `timeoutMs=180000` 的沉睡前观察 ——
 * 客户端会在第 301 秒以 `fetch failed / Headers Timeout Error` 断掉，桥接侧的
 * 长轮询却还在跑满自己的预算：AI 拿不到结果只能重试，而 `activeWaits` 仍占着会话
 * （重新等待被 429），于是空转烧 token（见 issue #24）。`node:http` 没有默认响应超时，
 * 超时完全由这里的计时器按调用方预算控制。
 */
export function agentApiLongPoll(path, init = {}) {
  const timeoutMs = Math.max(1000, Number(init.timeoutMs) || 15000);
  const url = new URL(`${agentApiBase()}${path}`);
  const body = init.body == null ? '' : String(init.body);
  const headers = agentHeaders(init.headers);
  headers['content-length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    let res;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      const error = new Error(`等待超时（${Math.round(timeoutMs / 1000)}s）`);
      finish(error);
      req?.destroy(error);
      res?.destroy();
    }, timeoutMs);
    timer.unref?.();
    try {
      req = http.request({
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: init.method || 'GET',
        headers,
        timeout: 0
      }, (response) => {
        res = response;
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          if (settled) return;
          size += chunk.length;
          // 桥接的 wait 响应本来就是小 JSON；超过 4MB 说明对端异常，别把内存吃光。
          if (size > 4 * 1024 * 1024) {
            finish(new Error('等待响应体过大，已中止'));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', (error) => finish(error));
        response.on('aborted', () => finish(new Error('等待响应中断')));
        response.on('close', () => { if (!response.complete) finish(new Error('等待响应中断')); });
        response.on('end', () => {
          if (settled) return;
          let parsed = null;
          try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { parsed = null; }
          const status = response.statusCode || 0;
          if (status < 200 || status >= 300) {
            finish(new Error(errorText(parsed?.error, `桥接 API HTTP ${status}`)));
            return;
          }
          if (parsed && typeof parsed === 'object' && parsed.ok === false) {
            finish(new Error(errorText(parsed.error, '桥接 API 返回 ok:false（未说明原因）')));
            return;
          }
          finish(null, parsed);
        });
      });
      req.on('error', (error) => finish(error));
      req.end(body);
    } catch (error) {
      finish(error);
      req?.destroy();
    }
  });
}

// 旧只读工具（qq_status 之外的 qq_list_groups / qq_get_group_members / qq_get_group_history）
// 没有会话令牌，因此**只能在封闭 agent（管理员私聊）里使用**。
//
// 这里用「确认是 closed-agent 才放行」的白名单写法，而不是「看到 reserved2 就拒绝」的黑名单写法：
// 桥接的 /api/status 在「带 agent 令牌」时返回的是最小状态对象（不含 mode 字段），
// 用 `status?.mode === 'reserved2'` 判断会得到 undefined ⇒ 黑名单判定为假 ⇒ 旧工具被放行，
// 等于在二代仿真模式下把白名单群名、群成员名单注入模型上下文。
export async function legacyReadToolAllowed() {
  const status = await agentApi('/api/status');
  return String(status?.mode ?? '') === 'closed-agent';
}
