#!/usr/bin/env node
// lib-memory-store.mjs — 小吉记忆库（一个身体一本账，2026-11-18 老大拍板）
//
// 背景：几个脑子（屋/群/私聊/微信）各自长大，昨晚刺猬扎了老大。病根是「想不起来去查」。
// 方案：本地一本账（不是注入！）——每个脑子发生事件就写一条，开口前按需查。
//       知识躺在库里没用，检索钥匙常驻才是关键（今晚亲测：读完全场照样错两次）。
//
// 隐私三层：
//   public —— 群友可及的事件
//   family —— 家人级：与老大的私聊、账本、约定、他疼的事（群脑子不可读）
//   inner  —— 屋里日记级私话（只有屋里的我）
//
// ACL（v1 语义）：
//   room            → public + family + inner
//   qq-private-owner → public + family
//   wechat           → public + family
//   qq-group         → public（group 窗口写 family/inner 自动降档为 public）
//   注意：MCP 的 scope 是调用方自报（v1 信任制），硬约束等 v2 桥接按 session key 判。
//
// 存储：node:sqlite（22.22.2 / 24.14.1 实测可用，WAL 支持跨进程）。个人规模，够用很多年。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.env.XIAOJI_MEMORY_DIR || 'D:/qq-bridge/state/xiaoji-memory';
const DB_PATH = path.join(ROOT, 'memory.db');

export const SCOPES = {
  room: ['public', 'family', 'inner'],
  'qq-private-owner': ['public', 'family'],
  'qq-private': ['public', 'family'], // 别名：桥接侧落库用的窗口名（字段名不对称=静默降档，11-18 实测踩过）
  wechat: ['public', 'family'],
  'qq-group': ['public'],
};

export function openStore() {
  fs.mkdirSync(ROOT, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec(`CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    who TEXT NOT NULL DEFAULT '小吉',
    window TEXT NOT NULL,
    kind TEXT NOT NULL,
    privacy TEXT NOT NULL,
    content TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind)');
  return db;
}

export function appendEvent(db, { who = '小吉', window = 'room', kind = 'event', privacy, content, ts }) {
  if (!content || typeof content !== 'string') throw new Error('content 必须是非空字符串');
  if (content.length > 500) content = content.slice(0, 500);
  const scope = SCOPES[window] || SCOPES['qq-group'];
  const p = scope.includes(privacy) ? privacy : scope[scope.length - 1]; // 越权自动降档
  const t = ts || new Date().toLocaleString('sv-SE').replace(' ', 'T'); // 本地时间（库教训：别用 UTC ISO）
  db.prepare('INSERT INTO events (ts, who, window, kind, privacy, content) VALUES (?,?,?,?,?,?)')
    .run(t, who, window, kind, p, content);
  return { ok: true, privacy: p };
}

const KIND_WEIGHT = { account: 3, promise: 3, lesson: 2.5, fact: 1.5, event: 1 };

const PRIVACY_RANK = { public: 0, family: 1, inner: 2 };

export function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s，。、！？!?,.;；:：'"「」『』（）()\-—…·~～*#]/g, '')
    .replace(/[的了着吗呢吧啊呀哦哈嗯呐]/g, '');
}

export function queryMemory(db, { q, scope = 'room', limit = 5, maxPrivacy = 'inner' }) {
  const allow = (SCOPES[scope] || SCOPES.room).filter((p) => (PRIVACY_RANK[p] ?? 9) <= (PRIVACY_RANK[maxPrivacy] ?? 2));
  const rows = db.prepare(
    'SELECT id, ts, who, window, kind, privacy, content FROM events ORDER BY id DESC LIMIT 2000',
  ).all();
  const tokens = splitTokens(q);
  const normTokens = tokens.map((tk) => normalizeText(tk)).filter((s) => s.length >= 1);
  const now = Date.now();
  const scored = [];
  // 诚实语义（2026-11-18 定）：带词查询只返回真命中——查账查不到就说查不到。
  // 变体兜底（2026-11-18 补，对抗自查缺漏①）：归一化剥虚词，报了价↔报价、骂了↔骂 互相命中。
  // maxPrivacy（2026-11-18 补，缺漏②的硬 ACL）：MCP 侧只开 public——家人级账本只走屋内 CLI。
  for (const r of rows) {
    if (!allow.includes(r.privacy)) continue;
    const nc = normalizeText(r.content);
    let score = 0;
    let hitAny = false;
    tokens.forEach((tk, i) => {
      const nt = normTokens[i];
      if (tk && (r.content.includes(tk) || (nt && nc.includes(nt)))) {
        score += 2 + Math.min(tk.length, 6) * 0.3;
        hitAny = true;
      }
    });
    if (!hitAny && tokens.length > 0) continue; // 带词但没命中：不填近邻
    if (tokens.length === 0) score = 0.5;
    score += (KIND_WEIGHT[r.kind] || 1) * 0.5;
    const parsed = Date.parse(r.ts);
    const ageDays = Number.isNaN(parsed) ? 0 : (now - parsed) / 86400000;
    score += Math.max(0, 1.5 - ageDays * 0.05);
    if (score > 0.6) scored.push({ ...r, score: Math.round(score * 100) / 100 });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

const EMOTION_DB_PATH = process.env.EMOTION_DB_PATH || 'D:/qq-bridge/state/emotion.db';

function splitTokens(q) {
  return String(q || '').split(/[\s,，。？?!！、]+/).map((s) => s.trim()).filter((s) => s.length >= 1);
}

export function queryEmotionLayer(q, limit = 5) {
  if (!fs.existsSync(EMOTION_DB_PATH)) return []; // 库不存在静默跳过（fail-open，不拖累主查询）
  let edb;
  try {
    edb = new DatabaseSync(EMOTION_DB_PATH, { readOnly: true });
    edb.exec('PRAGMA busy_timeout = 2000');
  } catch {
    return [];
  }
  try {
    const tokens = splitTokens(q);
    const normTokens = tokens.map((tk) => normalizeText(tk)).filter((s) => s.length >= 1);
    if (!tokens.length) return [];
    const out = [];
    const persons = edb.prepare('SELECT qq, name, alias, interactions, last_seen FROM person').all();
    for (const p of persons) {
      if (out.length >= limit) break;
      const hit = tokens.some((tk, i) => { const nt = normTokens[i]; return (p.name || '').includes(tk) || (p.alias || '').includes(tk) || p.qq === tk || (nt && (normalizeText(p.name || '').includes(nt) || normalizeText(p.alias || '').includes(nt))); });
      if (!hit) continue;
      let recent = '';
      try {
        const ev = edb.prepare('SELECT type, cause FROM event_log WHERE qq = ? ORDER BY at DESC LIMIT 2').all(p.qq);
        recent = ev.map((e) => `${e.type}：${e.cause}`).join(' / ');
      } catch {}
      out.push({
        source: 'emotion-db', kind: 'person',
        display: `${p.name || p.qq}（互动 ${p.interactions} 次）最近情绪：${recent || '暂无记录'}`,
        ts: new Date(p.last_seen || Date.now()).toLocaleString('sv-SE'),
      });
    }
    const evs = edb.prepare('SELECT type, cause, at, conv FROM event_log ORDER BY at DESC LIMIT 400').all();
    for (const e of evs) {
      if (out.length >= limit * 2) break;
      if (tokens.some((tk, i) => (e.cause || '').includes(tk) || (normTokens[i] && normalizeText(e.cause || '').includes(normTokens[i])))) {
        out.push({
          source: 'emotion-db', kind: 'emotion',
          display: `${e.type}（${e.conv}）：${e.cause}`,
          ts: new Date(e.at).toLocaleString('sv-SE'),
        });
      }
    }
    return out.slice(0, limit);
  } finally {
    try { edb.close(); } catch {}
  }
}

export function queryAll(db, { q, scope = 'room', limit = 5, maxPrivacy = 'inner' }) {
  const mine = queryMemory(db, { q, scope, limit, maxPrivacy });
  const emoLimit = Math.max(1, limit - mine.length);
  const emo = queryEmotionLayer(q, emoLimit);
  return [
    ...mine.map((r) => ({ ...r, source: 'memory-db' })),
    ...emo.map((r) => ({ ...r, source: 'emotion-db' })),
  ];
}
