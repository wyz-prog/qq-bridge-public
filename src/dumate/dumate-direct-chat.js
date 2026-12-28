// 百度搭子（dumate）chat 直连（cookie → 短时 bearer token → OpenAI 兼容 SSE）。
// 依据：社区包 dsh-dumate-provider 的 auth/wire 口径（2026-12-22 实测）。
//
// 为什么有这条路：dumate 是插件代理档，旧路径借 DSH 会话跑一轮，带工具的回合容易卡
// turn/end 或空正文；且 12-22 实测旧挂的 deepseek-v41-flash 在上游目录已撤、账号 403
// model_access_denied。直连绕过 DSH 会话与过期的本地插件目录，模型名由桥接自持。
//
// 开关：state/dumate-direct.json {enabled:boolean}；文件缺失视为开。关掉后桥接照旧走
// DSH 内部会话（pluginSessionChat 的回落路径）。
//
// 凭证：复用社区插件落盘 `$DSH_HOME/dumate-provider/state.json`（accounts: id/cookie/
// enabled/priority），cookie 与 token 不落盘到桥接 state，只在内存缓存。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHAT_BASE = 'https://dumate-svc.baidu.com';
const CHAT_PATH = '/gateway/apis/v1/chat/completions';
const TOKEN_HOSTS = ['https://www.dumate.cn', 'https://console.bce.baidu.com'];
const TOKEN_PATH = '/api/dumate/app/token/get';
const TOKEN_SKEW_MS = 10 * 60 * 1000;
const TOKEN_FALLBACK_MS = 50 * 60 * 1000;
const USER_AGENT = 'deepseek-harness (+https://github.com/deepseek-ai/deepseek-harness) dsh-dumate-provider';

const STATE_DIR = path.join(process.cwd(), 'state');
const FLAG_FILE = path.join(STATE_DIR, 'dumate-direct.json');

function stateFile() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'dumate-provider', 'state.json');
}

// ── 开关 ───────────────────────────────────────────────────────────────────
let flagCache = { at: 0, enabled: true };
export function dumateDirectEnabled() {
  if (Date.now() - flagCache.at < 15_000) return flagCache.enabled;
  let enabled = true; // 缺文件=开
  try {
    enabled = JSON.parse(fs.readFileSync(FLAG_FILE, 'utf8'))?.enabled !== false;
  } catch { /* 缺文件=开 */ }
  flagCache = { at: Date.now(), enabled };
  return enabled;
}
export function dumateDirectSetEnabled(enabled) {
  fs.mkdirSync(path.dirname(FLAG_FILE), { recursive: true });
  fs.writeFileSync(FLAG_FILE, JSON.stringify({ enabled: !!enabled, at: new Date().toISOString() }, null, 2));
  flagCache = { at: 0, enabled: !!enabled };
  return dumateDirectEnabled();
}

// ── 账号与 token ──────────────────────────────────────────────────────────
function listAccounts() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return (raw?.accounts || [])
      .filter((a) => a && a.enabled !== false && typeof a.cookie === 'string' && a.cookie)
      .slice()
      .sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0));
  } catch { return []; }
}

/** 内存 token 缓存：Map<accountId, {token, expiresAt}>。进程重启后自然重换。 */
const tokenCache = new Map();

async function exchangeToken(account) {
  const cached = tokenCache.get(account.id);
  const now = Date.now();
  if (cached && cached.token && cached.expiresAt - TOKEN_SKEW_MS > now) {
    return { ok: true, token: cached.token };
  }
  const headers = {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'x-dumate-client-type': 'web',
    referer: 'https://www.dumate.cn/app',
    origin: 'https://www.dumate.cn',
    cookie: account.cookie,
  };
  let last = null;
  for (const host of TOKEN_HOSTS) {
    let res;
    try {
      res = await fetch(`${host}${TOKEN_PATH}`, { method: 'GET', headers, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      last = { status: 0, error: String(error?.message || error) };
      continue; // 网络不可达才换下一个 host
    }
    const json = await res.json().catch(() => null);
    const token = json?.result?.token;
    if (res.ok && typeof token === 'string' && token) {
      const expiresAt = json?.result?.expired_at
        ? Date.parse(json.result.expired_at)
        : now + TOKEN_FALLBACK_MS;
      tokenCache.set(account.id, { token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : now + TOKEN_FALLBACK_MS });
      return { ok: true, token };
    }
    last = { status: res.status, json };
    if (res.status === 401 || res.status === 403) break; // 凭据判定，换 host 同义
    // 其余（400/404/429/2xx 非 JSON）也不值得换 host
    break;
  }
  // cookie 失效：清掉旧缓存，避免后续每次白撞一次
  if (last?.status === 401 || last?.status === 403) tokenCache.delete(account.id);
  const detail = last?.json?.message || last?.json?.error || last?.error || `HTTP ${last?.status ?? 0}`;
  return { ok: false, code: last?.status === 401 || last?.status === 403 ? 'AUTH' : 'TRANSPORT', why: `取 token 失败：${String(detail).slice(0, 160)}` };
}

// ── 上游报错归类 ───────────────────────────────────────────────────────────
function classify(status, bodyText) {
  const text = String(bodyText || '');
  if (/model_access_denied|无权访问/.test(text)) return { code: 'MODEL_FORBIDDEN', retryable: false };
  if (status === 401 || status === 403) return { code: 'AUTH', retryable: false };
  if (status === 429) return { code: 'THROTTLE', retryable: true };
  if (status >= 500) return { code: 'UPSTREAM', retryable: true };
  return { code: 'UPSTREAM', retryable: true };
}

function normalizeMessages(messages) {
  if (Array.isArray(messages) && messages.length) return messages;
  const fallback = typeof messages === 'string' && messages.trim() ? messages : '';
  return fallback ? [{ role: 'user', content: fallback }] : [];
}

// ── 工具调用分片合并（2026-12-22）───────────────────────────────────────────
// OpenAI 流式协议里 tool_calls 是按 index 分片到达的：第一片带 id/name，后续片只带
// arguments 的片段。不合并就只拿到半截 JSON，执行必然解析失败。
// 只在内存里拼，不落盘。
function mergeToolCallDelta(acc, deltas) {
  if (!Array.isArray(deltas)) return;
  for (const d of deltas) {
    const idx = Number.isInteger(d?.index) ? d.index : acc.length;
    if (!acc[idx]) acc[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
    const slot = acc[idx];
    if (typeof d?.id === 'string' && d.id) slot.id = d.id;
    if (typeof d?.function?.name === 'string' && d.function.name) slot.function.name += d.function.name;
    if (typeof d?.function?.arguments === 'string' && d.function.arguments) {
      slot.function.arguments += d.function.arguments;
    }
  }
}

// 拼完的分片里可能有空洞（index 跳号），滤掉空心的，只留真调用。
function compactToolCalls(acc) {
  const out = [];
  for (const c of acc) {
    if (!c) continue;
    if (!c.function.name) continue;
    out.push({
      id: c.id || `call_${out.length}`,
      type: 'function',
      function: { name: c.function.name, arguments: c.function.arguments || '{}' },
    });
  }
  return out;
}

// ── 主入口：一次 chat 补全 ─────────────────────────────────────────────────
// 返回 {ok:true, text, toolCalls, finishReason, ms, account} 或 {ok:false, why, code, retryable}。
// 账号轮换：AUTH / TRANSPORT 换下一号；MODEL_FORBIDDEN 直接返回（同模型换号无益）。
//
// 2026-12-22 根修「dumate 不会调工具」：旧签名没有 tools 参数，桥的网关分支又只把
// text 当交付物，于是这一档永远只能回纯文本 —— 私聊回合里模型看不到 qq_say 等工具，
// 只能吐空正文，被判成 emptyTurn。现在把 tools/tool_choice 透传上去，并把
// delta.tool_calls 按 index 合并后原样带出，成功判据改成「有正文 **或** 有工具调用」。
// 2026-12-23 拆出：CI 的函数体量棘轮红在「有效行 ≥100 的函数 166 → 167」上，
// 抓的就是 dumateDirectChat。把「拼上游请求报文」这段纯数据组装搬出来，
// 主函数只留流程；判据没放松、行为不变（同一份字段、同一顺序）。
function buildDumateBody({ model, wireMessages, temperature, maxTokens, tools, toolChoice }) {
  const body = {
    model,
    messages: wireMessages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (typeof temperature === 'number' && Number.isFinite(temperature)) body.temperature = temperature;
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.trunc(maxTokens);
  // 工具定义照原样透传（调用方给的就是 OpenAI 结构）。空数组等于没给，不占上游报文。
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    if (typeof toolChoice === 'string' && toolChoice) body.tool_choice = toolChoice;
    else if (toolChoice && typeof toolChoice === 'object') body.tool_choice = toolChoice;
  }
  return body;
}

export async function dumateDirectChat({ model, messages, temperature, maxTokens, tools, toolChoice, timeoutMs = 60_000 } = {}) {
  if (!model) return { ok: false, why: '没给模型名', code: 'ARG' };
  const wireMessages = normalizeMessages(messages);
  if (!wireMessages.length) return { ok: false, why: '空消息', code: 'ARG' };

  const accounts = listAccounts();
  if (!accounts.length) return { ok: false, why: '没读到搭子账号（state.json 无启用 cookie）', code: 'NO_ACCOUNT' };

  const body = buildDumateBody({ model, wireMessages, temperature, maxTokens, tools, toolChoice });

  let lastFailure = null;
  for (const account of accounts) {
    const tokenR = await exchangeToken(account);
    if (!tokenR.ok) {
      lastFailure = tokenR;
      continue; // AUTH / 换 host 失败，换下一号
    }
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(`${CHAT_BASE}${CHAT_PATH}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokenR.token}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'user-agent': USER_AGENT,
          'x-dumate-client-type': 'web',
          'x-dumate-account-id': 'global',
        },
        body: JSON.stringify(body),
        signal: ac.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const cls = classify(res.status, bodyText);
        lastFailure = { ok: false, why: `HTTP ${res.status}: ${bodyText.slice(0, 160)}`, code: cls.code, retryable: cls.retryable };
        if (cls.code === 'AUTH') tokenCache.delete(account.id);
        // 模型无权：换号无益，直接返回；其余可换号重试
        if (cls.code === 'MODEL_FORBIDDEN') return lastFailure;
        continue;
      }

      let text = '';
      let finishReason = null;
      const toolAcc = [];
      let buf = '';
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let frame;
          try { frame = JSON.parse(data); } catch { continue; }
          if (frame?.error) {
            const msg = typeof frame.error === 'string' ? frame.error : frame.error?.message || JSON.stringify(frame.error);
            const cls = classify(0, msg);
            lastFailure = { ok: false, why: `搭子网关错误：${String(msg).slice(0, 160)}`, code: cls.code, retryable: cls.retryable };
            if (cls.code === 'MODEL_FORBIDDEN') return lastFailure;
            throw new Error(msg.slice(0, 120));
          }
          const choice = frame?.choices?.[0] ?? {};
          if (typeof choice?.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice?.delta ?? {};
          if (typeof delta.content === 'string') text += delta.content;
          // 工具调用分片（2026-12-22）：不合并就只剩半截 arguments。
          if (Array.isArray(delta.tool_calls)) mergeToolCallDelta(toolAcc, delta.tool_calls);
          // reasoning_content 是思考块，不计入正文（与会话代理口径一致）
        }
      }
      const toolCalls = compactToolCalls(toolAcc);
      // 有正文 **或** 有工具调用都算这一档成功 —— 旧判据只看正文，会把「只调工具不说话」
      // 的正常回合当成空回合换号重试，等于把好结果丢掉再撞一次上游。
      if (text.trim() || toolCalls.length) {
        return { ok: true, text, toolCalls, finishReason, ms: Date.now() - t0, account: account.id };
      }
      lastFailure = { ok: false, why: '流结束但无正文也无工具调用', code: 'EMPTY', retryable: true };
      continue; // 空正文换一号试
    } catch (error) {
      const why = String(error?.message || error);
      if (lastFailure == null || lastFailure.code !== 'TRANSPORT') {
        lastFailure = { ok: false, why: `连接搭子网关失败：${why.slice(0, 120)}`, code: 'TRANSPORT', retryable: true };
      }
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  return lastFailure || { ok: false, why: '所有搭子账号都不可用', code: 'NO_ACCOUNT' };
}
