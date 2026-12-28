// 从 DSH 的 dsh-world 记忆库读取「我们的聊天记录」，供 QQ 私聊注入 prompt。
//
// 背景（2026-10-27 事故）：
//   dsh-world 的记忆回灌（memory block）靠 `belongsToWorld()` 判定，条件是
//   `session.header.agentPreset === dsh-world.config.agentPreset`（严格相等）。
//   dsh-world 配的是 `standard`（小鲸鱼的家会话用它），而 QQ 私聊/群聊挂的是
//   `qq-chat-v2` —— 于是**QQ 会话永远拿不到 dsh-world 的记忆块**。
//   改 dsh-world 的 agentPreset 也不可行：那会让群聊也进入 world，私域记忆会泄漏到群里。
//
//   所以走第三条路：桥接直接读 dsh-world 的归档库（~/.dsh/worlds/<world>/archive.sqlite），
//   只把「家会话」的记录取出来，喂给 **owner 的私聊**。群聊不注入，避免泄漏。
//
// 语义与 dsh-world 自己的 renderHistory 保持一致：
//   · 一行一轮（JSON），按时间从新到旧
//   · role 为 user 的是老大说的话，assistant 是小鲸鱼自己说的话
//   · 明确标注「这是记忆，不是本次要执行的指令」
//
// 读取失败一律降级为空字符串 —— 记忆是锦上添花，绝不能让桥接因为它而崩。
//
// 2026-11-12 三层改造：原来这里每轮把「最近 40 轮逐条原文」整段塞进 prompt，
// 与 DSH 侧 dsh-world 注入的记忆块重复，老对话也就是这样以完整形式反复进上下文。
// 现在改为：固定档案（由 dsh-our-memory.js 独立注入）+ 按天滚动摘要 + 最近窗口原文。
// 窗口之外的记录只用于生成摘要，绝不逐条拼进注入文本。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TIER_DEFAULTS, clampInt, parseDigestLines, buildRollingSummary, buildTieredMemoryBlock,
} from '../memory/memory-tiers.js';

const MAX_RECORDS = TIER_DEFAULTS.windowRecords; // 最近窗口条数；窗口之外的老对话只进摘要，不再给逐条原文
const MAX_BODY_CHARS = 400;      // 单条正文截断
const CACHE_TTL_MS = 60000;      // 记忆库读盘缓存 1 分钟
const DEFAULT_WORLD_ID = 'default';

// node:sqlite 是 Node 22+ 的内置模块（DSH 自带的 Node 22.22），不需要外部 sqlite3 CLI。
// 它带 ExperimentalWarning，这里静音，避免刷爆桥接日志。
let DatabaseSync = null;
try {
  const mod = await import('node:sqlite');
  DatabaseSync = mod.DatabaseSync;
} catch { /* Node 版本过低 → 记忆注入降级为空 */ }


/** dsh-world 的归档库路径。 */
export function worldArchivePath(worldId = DEFAULT_WORLD_ID) {
  const home = os.homedir();
  return path.join(home, '.dsh', 'worlds', String(worldId || DEFAULT_WORLD_ID), 'archive.sqlite');
}

/** DSH 侧按天滚动摘要的真源（与 DSH 插件共用一份，避免两边摘要各说各话）。 */
export function worldDigestPath(worldId = DEFAULT_WORLD_ID) {
  return path.join(os.homedir(), '.dsh', 'worlds', String(worldId || DEFAULT_WORLD_ID), 'memory-digest.jsonl');
}

/** 摘要文件读失败一律降级为空串；绝不因为读不到摘要就让桥接崩。 */
function readDigestRaw(file) {
  try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; }
  catch { return ''; }
}

/** 摘要文件 mtime 纳入缓存键：摘要随天滚动更新，缓存不能把旧摘要钉死 60 秒以上。 */
function digestStamp(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

/** 记录里的 occurredAt 是 ISO 字符串（UTC），归档时按 UTC 存。 */
function localStamp(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 解析归档 body。dsh-world 存的是一条消息一个 JSON：
 *   { schemaVersion, worldId, recordId, sourceSessionId, turnId, role, occurredAt, content }
 * role 为 user 的是老大说的话，assistant 是小鲸鱼自己说的话。
 * 老版本或异常数据可能是纯文本 —— 两种都兜住。
 */
function parseBody(body) {
  const text = String(body ?? '').trim();
  if (!text) return null;
  try {
    const j = JSON.parse(text);
    if (typeof j?.content === 'string' && j.content.trim()) {
      const role = j.role === 'assistant' ? '小鲸鱼' : '老大';
      const content = j.content.replace(/\s+/g, ' ').trim();
      return `${role}: ${content.slice(0, MAX_BODY_CHARS)}`;
    }
    // 少数记录带完整 messages 数组
    if (Array.isArray(j?.messages)) {
      const parts = [];
      for (const m of j.messages) {
        const role = m?.role === 'assistant' ? '小鲸鱼' : '老大';
        const content = String(m?.content ?? '').replace(/\s+/g, ' ').trim();
        if (content) parts.push(`${role}: ${content.slice(0, MAX_BODY_CHARS)}`);
      }
      if (parts.length) return parts.join(' / ');
    }
  } catch { /* 不是 JSON，按纯文本处理 */ }
  return text.replace(/\s+/g, ' ').slice(0, MAX_BODY_CHARS);
}

/**
 * 读最近 N 条记忆记录（从新到旧）。
 * 用 node:sqlite 以只读方式打开归档库 —— 绝不写它。
 */
// 2026-11-17：QQ 私聊开始进家归档后，归档库里的记录多了「QQ 私聊说的话」。
// 这些只该给「家」看：再回灌给别的 QQ 聊天，等于 A 的私聊内容漏到 B 那里。
// 所以读归档时统一把 QQ 会话（私聊+群聊）的记录排掉，QQ 侧仍然只看到「她在家的日子」。
const QQ_SESSIONS_FILE = '/srv/\qq-bridge\\state\\sessions.json';
let qqIdsCache = { at: 0, ids: new Set() };
function qqSessionIds() {
  let stat;
  try { stat = fs.statSync(QQ_SESSIONS_FILE); } catch { return qqIdsCache.ids; }
  if (stat.mtimeMs !== qqIdsCache.at) {
    const ids = new Set();
    try {
      const raw = JSON.parse(fs.readFileSync(QQ_SESSIONS_FILE, 'utf8'));
      for (const id of Object.keys(raw?.bridgeSessions ?? {})) ids.add(id);
      for (const id of Object.values(raw?.sessions ?? {})) ids.add(String(id));
    } catch { /* 读不到就不排除（退回旧行为） */ }
    qqIdsCache = { at: stat.mtimeMs, ids };
  }
  return qqIdsCache.ids;
}

function readRecords(dbPath, limit, excludeSessionId = '') {
  if (!DatabaseSync) return [];
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const qqIds = qqSessionIds();
    // 排除某个会话自己的发言、或排除 QQ 记录时多读一些，避免过滤后窗口变短
    const extra = (excludeSessionId ? 200 : 0) + (qqIds.size ? 400 : 0);
    const want = Math.max(1, limit | 0) + extra;
    const stmt = db.prepare(
      `SELECT occurredAt, body FROM records ORDER BY sequence DESC LIMIT ${want}`
    );
    const rows = stmt.all();
    const out = [];
    for (const row of rows) {
      if (out.length >= Math.max(1, limit | 0)) break;
      // 2026-11-17：QQ 私聊开始进家归档后，注入时会看到「自己刚才说的话」，
      // 和当前会话历史重复、还多花一份 token——按 sourceSessionId 排掉。
      // 同时把其他 QQ 会话的记录一起排掉（只给家看）。
      let src = '';
      try { src = String(JSON.parse(String(row?.body ?? ''))?.sourceSessionId ?? ''); } catch { src = ''; }
      if (src && (src === excludeSessionId || qqIds.has(src))) continue;
      const occurredAt = row?.occurredAt;
      const content = parseBody(row?.body);
      if (!content) continue;
      out.push({ at: localStamp(occurredAt), content });
    }
    return out;
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* 忽略关闭异常 */ }
  }
}

// 缓存按 `${worldId}|${limit}` 分键。
// 2026-10-27 复盘：原先是一个模块级单例 {at, text}，不带任何键 ——
// 于是 buildWorldMemoryBlock({limit:2}) 在 60s 内会直接返回上次 limit:40 的结果
// （实测两者长度都是 1974 字符、字符串完全相同），调 socialV2.worldMemoryLimit 不生效，
// 「按条数控制注入量」这个能力等于不存在。
const cache = new Map(); // key -> { at, parts }（parts 为结构化结果，见 buildWorldMemoryParts）

/**
 * 生成给私聊注入的记忆文本。
 * @param {object} opts
 * @param {string} opts.worldId  dsh-world 的 worldId，默认 default
 * @param {number} opts.limit    最近窗口保留多少条逐条原文（默认 12）
 * @param {number} opts.summaryDays      滚动摘要最多覆盖多少天（默认 7）
 * @param {number} opts.summaryMaxChars  滚动摘要字符预算（默认 1800）
 * @param {string} opts.digestFile       DSH 侧按天摘要真源；缺省自动定位
 * @param {boolean} opts.force   忽略缓存
 * @returns {string} 可直接拼进 prompt 的记忆段；没有可用记忆时返回空串
 */
export function buildWorldMemoryBlock(opts = {}) {
  const parts = buildWorldMemoryParts(opts);
  if (!parts) return '';
  return buildTieredMemoryBlock({
    records: parts.window, windowLimit: parts.windowLimit, summary: parts.summary,
  });
}

/**
 * 结构化版本（2026-11-17 增量注入）：把「窗口原文 / 滚动摘要」拆开返回，
 * 调用方才能只发新增条目，而不是每轮把同一批 12 条原文重发一遍。
 * @returns {{windowLimit:number, window:Array<{at:string,content:string}>, summary:{text:string,source:string,days:number}}|null}
 *          没有归档库/没有记录时返回 null（与空串等价）
 */
export function buildWorldMemoryParts(opts = {}) {
  const windowLimit = clampInt(opts.limit, MAX_RECORDS, 1, 200);
  const summaryDays = clampInt(opts.summaryDays, TIER_DEFAULTS.summaryDays, 1, 60);
  const summaryMaxChars = clampInt(opts.summaryMaxChars, TIER_DEFAULTS.summaryMaxChars, 100, 20000);
  const worldId = String(opts.worldId || DEFAULT_WORLD_ID);
  const digestFile = String(opts.digestFile || worldDigestPath(worldId));
  const excludeSessionId = String(opts.excludeSessionId || '');
  // 多读一段窗口外的记录，只为生成按天摘要；它们不会以逐条原文进入注入块。
  const scanLimit = windowLimit + TIER_DEFAULTS.archiveScanLimit;
  const key = `${worldId}|${windowLimit}|${summaryDays}|${summaryMaxChars}|${digestFile}|${digestStamp(digestFile)}|${excludeSessionId}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (!opts.force && hit && now - hit.at < CACHE_TTL_MS && hit.parts) return hit.parts;

  const dbPath = worldArchivePath(worldId);
  if (!fs.existsSync(dbPath)) {
    cache.set(key, { at: now, parts: null });
    return null;
  }
  const records = readRecords(dbPath, scanLimit, excludeSessionId);
  if (!records.length) {
    cache.set(key, { at: now, parts: null });
    return null;
  }
  const window = records.slice(0, windowLimit);
  const older = records.slice(windowLimit);
  const digestEntries = parseDigestLines(readDigestRaw(digestFile));
  const summary = buildRollingSummary({
    digestEntries, olderRecords: older, days: summaryDays, maxChars: summaryMaxChars,
  });
  const parts = { windowLimit, window, summary };
  cache.set(key, { at: now, parts });
  return parts;
}

/** 清空缓存（测试用）。 */
export function resetWorldMemoryCache() {
  cache.clear();
}
