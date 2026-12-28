// 小浣熊 chat 直连（官方客户端指纹全套）
// 依据：社区包 magpie-raccoon-auth@0.9.0 的 clientHeaders/conversationIds（移植自 agent2api
// providers/raccoon/client_identity.rs + conversation.rs，逆向自官方桌面端 v1.1.5）。
// 2026-12-18 实测教训：只带 X-Client-* + "Raccoon Work" UA 打 chat → 立刻 200109「非官方客户端」整号封 4h。
// 真正的指纹是 AsyncOpenAI/Python 形态的 UA + X-Stainless-* 一整套 + 每次请求的 X-RACCOON-Session-ID/Turn-ID。
// 开关：state/raccoon-direct.json {enabled:boolean}；关闭时桥接照旧走 DSH 内部会话。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import yaml from 'js-yaml';
import { raccoonRiskCheck, raccoonRiskNoteAttempt, raccoonRiskNoteFailure, raccoonRiskNoteTokens, estimateTokens } from './raccoon-risk-guard.js';

const LLM_BASE = 'https://xiaohuanxiong.com/api/web/llm/v2';
const SDK_VERSION = '2.8.0';
const PYTHON_VERSION = '3.12.13';
const DESKTOP_CLIENT_NAME = '@raccoon/office-desktop';
const DESKTOP_CLIENT_VERSION = process.env.RACCOON_DESKTOP_VERSION || 'v1.1.5';
const OFFICIAL_UA = `AsyncOpenAI/Python ${SDK_VERSION}`;

const STATE_FILE = path.join(process.cwd(), 'state', 'raccoon-direct.json');
const CRED_FILE = path.join(os.homedir(), '.dsh', '.credentials.yaml');
const PACK_FILE = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');

const RISK_RE = /(200109|200108|ACCOUNT_RESTRICTED|账号暂时受限|非官方客户端|存在异常调用|检测到异常调用)/i;

// ── 开关 ───────────────────────────────────────────────────────────────────
let flagCache = { at: 0, enabled: false };
export function raccoonDirectEnabled() {
  if (Date.now() - flagCache.at < 15_000) return flagCache.enabled;
  let enabled = false;
  try { enabled = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))?.enabled === true; } catch { /* 缺文件=关 */ }
  flagCache = { at: Date.now(), enabled };
  return enabled;
}
export function raccoonDirectSetEnabled(enabled) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ enabled: !!enabled, at: new Date().toISOString() }, null, 2));
  flagCache = { at: 0, enabled: !!enabled };
  return raccoonDirectEnabled();
}
export function raccoonDirectStateFile() { return STATE_FILE; }

// ── 账号与凭据 ─────────────────────────────────────────────────────────────
export function listRaccoonAccounts() {
  try {
    const st = JSON.parse(fs.readFileSync(PACK_FILE, 'utf8'));
    return (st?.accounts || [])
      .filter((a) => a && a.provider === 'raccoon' && a.enabled !== false)
      .map((a) => ({ ref: String(a.credentialRef || ''), label: String(a.label || a.name || a.accountId || '') }))
      .filter((a) => a.ref);
  } catch { return []; }
}

export function readRaccoonCredential(credentialRef) {
  try {
    const accounts = listRaccoonAccounts();
    const ref = credentialRef || accounts[0]?.ref;
    if (!ref) return null;
    const doc = yaml.load(fs.readFileSync(CRED_FILE, 'utf8')) || {};
    const refs = doc && typeof doc.refs === 'object' && doc.refs ? doc.refs : doc;
    let v = refs[ref];
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = { access_token: v }; } }
    if (!v || typeof v.access_token !== 'string' || !v.access_token) return null;
    return { ref, ...v };
  } catch { return null; }
}

// ── 指纹 ───────────────────────────────────────────────────────────────────
const osName = () => (process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux');
const archName = () => ({ x64: 'x64', ia32: 'x86', arm64: 'arm64', arm: 'arm' }[process.arch] ?? 'unknown');
const stainlessOs = () => ({ win32: 'Windows', darwin: 'MacOS', linux: 'Linux' }[process.platform] ?? 'Unknown');
// Python 的 platform.machine() 在 Windows x64 上是 AMD64，SDK 报 "other:amd64"
const stainlessArch = () => (process.platform === 'win32' && process.arch === 'x64' ? 'other:amd64' : archName());

export function raccoonClientHeaders(token) {
  return {
    Authorization: `Bearer ${String(token).replace(/^Bearer\s+/i, '')}`,
    Accept: 'application/json',
    'User-Agent': OFFICIAL_UA,
    'X-Stainless-Lang': 'python',
    'X-Stainless-Package-Version': SDK_VERSION,
    'X-Stainless-OS': stainlessOs(),
    'X-Stainless-Arch': stainlessArch(),
    'X-Stainless-Runtime': 'CPython',
    'X-Stainless-Runtime-Version': PYTHON_VERSION,
    'X-Stainless-Async': 'async:asyncio',
    'X-Stainless-Retry-Count': '0',
    'X-Stainless-Read-Timeout': '600.0',
    'X-Client-Name': DESKTOP_CLIENT_NAME,
    'X-Client-Platform': `desktop-${osName()}-${archName()}`,
    'X-Client-Version': DESKTOP_CLIENT_VERSION,
    'X-Client-Channel': 'official',
    'X-Client-OS-Version': os.release(),
  };
}

// 会话 ID：官方桌面端同一对话内稳定。用会话键派生 UUID（跨进程稳定，不用落盘）。
export function sessionIdFor(sessionKey) {
  const h = crypto.createHash('sha1').update(String(sessionKey || 'default')).digest('hex');
  const hex = h.slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

// ── 上游报错识别 ───────────────────────────────────────────────────────────
function riskCodeOf(text) {
  const m = String(text || '').match(RISK_RE);
  if (!m) return null;
  return /200108/.test(m[0]) ? '200108' : '200109';
}

// ── 主入口：一次 chat 补全 ─────────────────────────────────────────────────
// 返回 { ok:true, text, ms } 或 { ok:false, why, code? }
export async function raccoonDirectChat({ model, messages, sessionKey, temperature, maxTokens, timeoutMs = 60_000, credentialRef, noteAttempt = true } = {}) {
  const gate = raccoonRiskCheck(Date.now(), credentialRef);
  if (!gate.ok) return { ok: false, why: `本地风控闸：${gate.why}`, retryAfterSec: gate.retryAfterSec };
  const cred = readRaccoonCredential(credentialRef);
  if (!cred) return { ok: false, why: '没读到小浣熊凭据（channel-pack 里没有启用的 raccoon 账号）' };
  if (!model) return { ok: false, why: '没给模型名' };

  const body = {
    model,
    stream: true,
    messages: Array.isArray(messages) && messages.length ? messages : [{ role: 'user', content: String(messages || '') }],
  };
  if (temperature !== undefined) body.temperature = temperature;
  if (maxTokens !== undefined) body.max_tokens = maxTokens;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  // 桥接调用前已经记过一次（pluginSessionChat 的闸），这里不重复记
  if (noteAttempt) {
    raccoonRiskNoteAttempt(Date.now(), cred.ref);
    raccoonRiskNoteTokens(estimateTokens(JSON.stringify(body.messages)), Date.now(), cred.ref);
  }
  try {
    const res = await fetch(`${LLM_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        ...raccoonClientHeaders(cred.access_token),
        'Content-Type': 'application/json',
        'X-RACCOON-Session-ID': sessionIdFor(sessionKey || `${cred.ref}|${body.messages[0]?.content?.slice?.(0, 64) || ''}`),
        'X-RACCOON-Turn-ID': crypto.randomUUID(),
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const ctype = String(res.headers.get('content-type') || '');
    if (!/event-stream/i.test(ctype)) {
      const text = await res.text();
      if (!res.ok) {
        const code = riskCodeOf(text);
        if (code) {
          const ban = raccoonRiskNoteFailure(text, Date.now(), cred.ref);
          return { ok: false, why: text.slice(0, 300), code, banned: ban.recorded === true, spanMs: ban.span };
        }
        return { ok: false, why: `HTTP ${res.status}: ${text.slice(0, 300)}`, code: String(res.status) };
      }
      try {
        const j = JSON.parse(text);
        const t = j?.choices?.[0]?.message?.content;
        if (typeof t === 'string' && t.trim()) {
          if (noteAttempt) raccoonRiskNoteTokens(estimateTokens(t), Date.now(), cred.ref);
          return { ok: true, text: t, ms: Date.now() - t0, account: cred.ref };
        }
        return { ok: false, why: `HTTP 200 但无正文：${text.slice(0, 200)}` };
      } catch { return { ok: false, why: `HTTP 200 但非 JSON：${text.slice(0, 200)}` }; }
    }

    // SSE
    let text = '';
    let buf = '';
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    while (true) {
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
        if (frame?.error || typeof frame?.code === 'number') {
          const raw = JSON.stringify(frame);
          const code = riskCodeOf(raw);
          if (code) {
            const ban = raccoonRiskNoteFailure(raw, Date.now(), cred.ref);
            return { ok: false, why: raw.slice(0, 300), code, banned: ban.recorded === true, spanMs: ban.span };
          }
        }
        const delta = frame?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') text += delta;
        const msg = frame?.choices?.[0]?.message?.content;
        if (typeof msg === 'string') text += msg;
      }
    }
    if (text.trim()) {
      if (noteAttempt) raccoonRiskNoteTokens(estimateTokens(text), Date.now(), cred.ref);
      return { ok: true, text, ms: Date.now() - t0, account: cred.ref };
    }
    return { ok: false, why: '流结束但无正文' };
  } catch (error) {
    const why = String(error?.message || error);
    const code = riskCodeOf(why);
    if (code) {
      const ban = raccoonRiskNoteFailure(why, Date.now(), cred.ref);
      return { ok: false, why, code, banned: ban.recorded === true, spanMs: ban.span };
    }
    return { ok: false, why };
  } finally {
    clearTimeout(timer);
  }
}
