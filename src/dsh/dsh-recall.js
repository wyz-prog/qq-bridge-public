// 旧话本检索（2026-11-17）：把「很久以前说过什么」从 DSH 会话归档里捞回来。
//
// 为什么需要它：
//   注入侧已经收敛成「固定档案 + 按天滚动摘要 + 最近窗口」三层（见 dsh-world-memory.js），
//   窗口之外的原文只进摘要。摘要能记住「发生过什么」，但记不住「原话怎么说的」——
//   她偶尔会需要一句旧话的细节（某天答应过什么、某个梗最早是谁说的）。
//
// 数据源：`~/.dsh/sessions/<项目目录>/<sessionId>/session.v4.jsonl.zstd`
//   · 文件是**多帧 zstd 顺序追加**，Node 的 zstd 解码器只会解第一帧，
//     所以这里按帧魔数 28 b5 2f fd 切分、逐帧解压（同 build-memory-library.mjs 的做法）。
//   · 真正的人话有两处：
//       ① user/message 里的【本次消息快照】JSON（对方发来的）；
//       ② tool/call 里 qq_send_message / qq_send_burst / qq_reply 的 arguments（她自己发的）。
//     assistant/message 是她的内心独白（reserved2 下正文不发出去），不算聊天记录，跳过。
//
// 只读：任何异常一律降级成「没搜到」，绝不让桥接因为它崩。
//
// 纯解析函数单独导出，方便离线单测（scripts/test-dsh-recall.mjs）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const SESSIONS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');
const SESSION_ID_RE = /^session-[0-9a-fA-F-]{36}$/;
const SEND_TOOLS = new Set([
  'qq_send_message',
  'qq_send_burst',
  'qq_reply',
  'qq_send_private_message',
  'qq_send_group_message',
]);
const MAX_TEXT = 220;      // 单条命中片段上限（再长就是整轮 prompt，检索没有意义）
const CACHE_MAX = 40;      // 最多缓存多少个会话文件的解析结果

/** 多帧 zstd → 完整文本；坏帧跳过，不抛。 */
export function readZstdFrames(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return ''; }
  const cuts = [];
  let i = 0;
  while ((i = buf.indexOf(MAGIC, i)) !== -1) { cuts.push(i); i += 4; }
  if (!cuts.length) return '';
  let text = '';
  for (let k = 0; k < cuts.length; k += 1) {
    const seg = buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length);
    try { text += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 单帧坏不影响其它 */ }
  }
  return text;
}

function flattenText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')))
      .filter(Boolean)
      .join('\n');
  }
  return content && typeof content.text === 'string' ? content.text : '';
}

/**
 * 从一条 user/message 里剥出真正的人话。
 * · 唤醒轮：提示词里带【本次消息快照】，只取快照 JSON 里的 text 字段；
 * · bootstrap/协议轮：整段都是提示词，返回空串（不是聊天内容）；
 * · 其它：原样当人话（去掉多余空白）。
 */
export function extractHumanText(raw) {
  const text = String(raw ?? '').replace(/\r/g, '').trim();
  if (!text) return '';
  const marker = text.indexOf('【本次消息快照】');
  if (marker >= 0) {
    const seg = text.slice(marker);
    const out = [];
    const re = /"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      let s = m[1];
      try { s = JSON.parse(`"${s}"`); } catch { /* 保持原样 */ }
      s = String(s ?? '').replace(/\s+/g, ' ').trim();
      if (s && !s.startsWith('【')) out.push(s);
      if (out.length >= 12) break;   // 一次唤醒最多也就几十条，取够就停
    }
    return out.join(' / ');
  }
  if (text.startsWith('MNEMON RUNTIME MEMORY SNAPSHOT') || text.includes('runtime-memory-file')) return '';
  if (text.includes('【当前时间】') || text.includes('【宪法')) return '';
  return text.replace(/\s+/g, ' ').trim();
}

/** 把 arguments（JSON 字符串或对象）里的 messages 拆成字符串数组。 */
function sentMessagesOf(args) {
  let a = args;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return []; } }
  if (!a || typeof a !== 'object') return [];
  let raw = a.messages ?? a.message ?? a.text ?? '';
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try { raw = JSON.parse(raw); } catch { /* 当普通字符串 */ }
  }
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((s) => String(s ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function toolBaseName(name) {
  return String(name ?? '').replace(/^mcp__[a-zA-Z0-9_-]+__/, '');
}

/**
 * 解析一个会话文件的全文，抽出「对方说的」和「她自己发的」。
 * @param {string} text 解压后的 JSONL 文本
 * @param {string} key  会话 key（group:xxx / private:xxx）；只在 arguments.key 匹配时收她的发言
 * @returns {{at:number, role:'self'|'other', text:string}[]}
 */
export function parseSessionText(text, key) {
  const out = [];
  if (!text) return out;
  const wantKey = String(key ?? '').trim();
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let j;
    try { j = JSON.parse(s); } catch { continue; }
    const type = j?.type;
    const at = Number(j?.time) || 0;
    if (type === 'user/message') {
      const body = extractHumanText(flattenText(j?.data?.content));
      if (body) out.push({ at: Number(at) || 0, role: 'other', text: body });
      continue;
    }
    if (type === 'tool/call') {
      const name = toolBaseName(j?.data?.name);
      if (!SEND_TOOLS.has(name)) continue;
      let args = j?.data?.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = null; } }
      if (!args || typeof args !== 'object') continue;
      // 她可以在 A 窗口的会话里替 B 窗口发言（串门/测试），按 key 过滤，避免张冠李戴。
      if (wantKey && String(args.key ?? '') !== wantKey) continue;
      for (const msg of sentMessagesOf(args)) {
        out.push({ at: Number(at) || 0, role: 'self', text: msg });
      }
    }
  }
  return out.filter((m) => m.text).sort((a, b) => a.at - b.at);
}

const cache = new Map(); // file -> { mtimeMs, key, msgs }

function locateSessionFile(sessionId) {
  if (!SESSION_ID_RE.test(String(sessionId ?? ''))) return null;
  let dirs;
  try { dirs = fs.readdirSync(SESSIONS_ROOT); } catch { return null; }
  for (const dir of dirs) {
    const f = path.join(SESSIONS_ROOT, dir, String(sessionId), 'session.v4.jsonl.zstd');
    try { if (fs.statSync(f).isFile()) return f; } catch { /* 下一个 */ }
  }
  return null;
}

function loadSession(file, key) {
  let st;
  try { st = fs.statSync(file); } catch { return []; }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.key === key) return hit.msgs;
  const msgs = parseSessionText(readZstdFrames(file), key);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(file, { mtimeMs: st.mtimeMs, key, msgs });
  return msgs;
}

/** 关键词切分：中文按单字也算太高频，所以 ≥2 字的词才计分，整串命中额外加权。 */
export function queryTokens(query) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const parts = q.split(/[\s,，。、;；:：!！?？/|]+/).map((s) => s.trim()).filter(Boolean);
  const tokens = new Set();
  for (const p of parts) {
    tokens.add(p);
    // 长句再拆成 2 字滑窗，提高中文检索命中率（「上周说的游泳」也能命中「游泳」）
    if (p.length >= 4 && !/\s/.test(p)) {
      for (let i = 0; i + 2 <= p.length; i += 2) tokens.add(p.slice(i, i + 2));
    }
  }
  return [...tokens].filter((t) => t.length >= 2).slice(0, 12);
}

function stamp(ms) {
  const d = new Date(Number(ms) || 0);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function agoText(ms, now) {
  const mins = Math.max(0, Math.round((now - Number(ms)) / 60000));
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

/**
 * 在指定会话集合里检索旧话。
 *
 * @param {object} opts
 * @param {string} opts.key         会话 key（过滤她串门发给别的窗口的话）
 * @param {string} opts.query       检索词
 * @param {string[]} opts.sessionIds 要检索的会话（通常 = 当前 + 已退役）
 * @param {number} [opts.days=14]   只看最近多少天
 * @param {number} [opts.limit=3]   最多返回几条
 * @param {number} [opts.now]       测试用，固定当前时间
 * @returns {{ok:boolean, count:number, hits:object[], scanned:number}}
 */
export function searchOldChat(opts) {
  const key = String(opts?.key ?? '').trim();
  const query = String(opts?.query ?? '').trim();
  const limit = Math.max(1, Math.min(10, Math.round(Number(opts?.limit) || 3)));
  const days = Math.max(1, Math.min(365, Math.round(Number(opts?.days) || 14)));
  const ids = Array.isArray(opts?.sessionIds) ? opts.sessionIds.filter(Boolean) : [];
  const now = Number(opts?.now) || Date.now();
  const since = now - days * 86400000;
  const tokens = queryTokens(query);
  if (!query || !tokens.length || !ids.length) return { ok: true, count: 0, hits: [], scanned: 0 };

  const matches = [];
  let scanned = 0;
  for (const id of ids) {
    const file = locateSessionFile(id);
    if (!file) continue;
    scanned += 1;
    for (const m of loadSession(file, key)) {
      if (m.at && m.at < since) continue;
      const low = m.text.toLowerCase();
      let score = 0;
      for (const t of tokens) if (low.includes(t.toLowerCase())) score += t.length >= 4 ? 2 : 1;
      if (!score) continue;
      matches.push({ at: m.at, role: m.role, text: m.text, score });
    }
  }
  matches.sort((a, b) => (b.at - a.at) || (b.score - a.score));
  const hits = matches.slice(0, limit).map((m) => ({
    at: stamp(m.at),
    ago: agoText(m.at, now),
    role: m.role === 'self' ? '我方' : '对方',
    text: m.text.length > MAX_TEXT ? `${m.text.slice(0, MAX_TEXT)}…` : m.text,
  }));
  return { ok: true, count: hits.length, hits, scanned };
}
