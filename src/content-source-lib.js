// T0 内容源：她自己去 B 站公开接口看看，把看过的候选落成 items.jsonl。
//
// 边界（2026-12-06 定）：
//   · 只打 api.bilibili.com 的公开 GET，不带 Cookie、不带登录态，redirect 一律拒绝，
//     防止被跳去未知域名；UA / Referer / 超时 / 退避 / 日配额都在这里管。
//   · **看到 ≠ 喜欢**：拉回来的只是候选，chosenBySelf=false；只有她自己调用 chooseItem()
//     并写明 whyChosen 的那一条，才算兴趣信号。推送、只看到、别人点的都不算。
//   · 上游不是官方稳定 API（bpi-py 也明说字段/错误码可能随时变），所以解析全部容错：
//     坏字段跳过，不因为一条脏数据把整批扔掉。
//   · 本模块只写 state/content/，不碰审计链、不碰 self.md、不发任何消息。

import fs from 'node:fs';
import { atomicWriteTextSync } from './atomic-write-sync.js';
import { readJsonl } from './shared-utils.js';
import path from 'node:path';
import crypto from 'node:crypto';

const BILI_BASE = 'https://api.bilibili.com';

export const CONTENT_DEFAULTS = Object.freeze({
  // 默认关：外部请求是新增的 egress 面，等 config 接线时显式打开。
  enabled: false,
  // 每个自然日（Asia/Shanghai）最多发几次请求；重试不额外扣配额，按"一次逻辑请求"算。
  dailyQuota: 40,
  timeoutMs: 8000,
  retries: 2,
  backoffMs: 500,
  maxItems: 2000,
  pageSize: 20,
  allowedHosts: Object.freeze(['api.bilibili.com']),
  timeZone: 'Asia/Shanghai',
  userAgent: 'qq-bridge/0.2 (+https://api.bilibili.com)',
  referer: 'https://www.bilibili.com/'
});

export function resolveContentConfig(cfg = {}) {
  const c = (cfg && cfg.content) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.min(max, Math.max(min, n));
  };
  return {
    enabled: c.enabled === true,
    dailyQuota: num(c.dailyQuota, CONTENT_DEFAULTS.dailyQuota, 0, 500),
    timeoutMs: num(c.timeoutMs, CONTENT_DEFAULTS.timeoutMs, 500, 60000),
    retries: num(c.retries, CONTENT_DEFAULTS.retries, 0, 5),
    backoffMs: num(c.backoffMs, CONTENT_DEFAULTS.backoffMs, 0, 30000),
    maxItems: num(c.maxItems, CONTENT_DEFAULTS.maxItems, 50, 20000),
    pageSize: num(c.pageSize, CONTENT_DEFAULTS.pageSize, 1, 50),
    allowedHosts: Array.isArray(c.allowedHosts) && c.allowedHosts.length
      ? c.allowedHosts.map(String)
      : CONTENT_DEFAULTS.allowedHosts,
    timeZone: typeof c.timeZone === 'string' && c.timeZone.trim() ? c.timeZone : CONTENT_DEFAULTS.timeZone,
    userAgent: typeof c.userAgent === 'string' && c.userAgent.trim() ? c.userAgent : CONTENT_DEFAULTS.userAgent,
    referer: typeof c.referer === 'string' && c.referer.trim() ? c.referer : CONTENT_DEFAULTS.referer
  };
}

export function contentPaths(stateDir) {
  const dir = path.join(stateDir, 'content');
  return {
    dir,
    items: path.join(dir, 'items.jsonl'),
    quota: path.join(dir, 'quota.json')
  };
}

/** 只允许 https + 白名单主机；redirect 在请求层也会被拒绝，这里先挡一道。 */
export function assertAllowedUrl(raw, { allowedHosts = CONTENT_DEFAULTS.allowedHosts } = {}) {
  let u;
  try {
    u = new URL(String(raw ?? ''));
  } catch {
    const err = new Error('URL 不合法');
    err.code = 'BAD_URL';
    err.retryable = false;
    throw err;
  }
  if (u.protocol !== 'https:') {
    const err = new Error(`只允许 https：${u.protocol}`);
    err.code = 'BAD_PROTOCOL';
    err.retryable = false;
    throw err;
  }
  if (!allowedHosts.map((h) => String(h).toLowerCase()).includes(u.hostname.toLowerCase())) {
    const err = new Error(`域名不在白名单：${u.hostname}`);
    err.code = 'HOST_NOT_ALLOWED';
    err.retryable = false;
    throw err;
  }
  return u;
}

function clampInt(v, min, max, d) {
  const n = Number(v);
  if (!Number.isInteger(n)) return d;
  return Math.min(max, Math.max(min, n));
}

export function buildBiliUrl(kind, { page = 1, size, bvid = '', aid = 0 } = {}) {
  const pn = clampInt(page, 1, 1000, 1);
  const ps = clampInt(size, 1, 50, CONTENT_DEFAULTS.pageSize);
  switch (kind) {
    case 'popular':
      return `${BILI_BASE}/x/web-interface/popular?ps=${ps}&pn=${pn}`;
    case 'ranking':
      return `${BILI_BASE}/x/web-interface/ranking/v2?rid=0&type=all`;
    case 'view': {
      const id = String(bvid ?? '').trim();
      if (!/^BV[0-9A-Za-z]{8,}$/.test(id)) {
        const err = new Error(`bvid 不合法：${id || '(空)'}`);
        err.code = 'BAD_BVID';
        err.retryable = false;
        throw err;
      }
      return `${BILI_BASE}/x/web-interface/view?bvid=${encodeURIComponent(id)}`;
    }
    case 'comment': {
      const oid = Number(aid);
      if (!Number.isInteger(oid) || oid <= 0) {
        const err = new Error(`评论接口需要正整数 aid：${aid}`);
        err.code = 'BAD_AID';
        err.retryable = false;
        throw err;
      }
      return `${BILI_BASE}/x/v2/reply?type=1&oid=${oid}&pn=${pn}&ps=${ps}`;
    }
    default: {
      const err = new Error(`未知的内容类型：${kind}`);
      err.code = 'BAD_KIND';
      err.retryable = false;
      throw err;
    }
  }
}

// ── 日配额：按 Asia/Shanghai 的自然日 ───────────────────────────────────────
function minutesInZone(at, timeZone) {
  const ms = Number(at);
  // 常用时区直接算，避免依赖小 ICU 的 Intl 数据；其他时区再走 Intl。
  if (timeZone === 'Asia/Shanghai' || timeZone === 'UTC+8') {
    const d = new Date(ms + 8 * 3600 * 1000);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ms));
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  } catch {
    const d = new Date(ms);
    return d.getHours() * 60 + d.getMinutes();
  }
}

function dayInZone(at, timeZone) {
  const total = minutesInZone(at, timeZone);
  const offset = total - (new Date(Number(at)).getUTCHours() * 60 + new Date(Number(at)).getUTCMinutes());
  return new Date(Number(at) + offset * 60000).toISOString().slice(0, 10);
}

export function readQuota(stateDir, { at = Date.now(), cfg = {} } = {}) {
  const c = resolveContentConfig(cfg);
  const day = dayInZone(at, c.timeZone);
  try {
    const j = JSON.parse(fs.readFileSync(contentPaths(stateDir).quota, 'utf8'));
    if (j && j.day === day) return { day, used: Math.max(0, Number(j.used) || 0) };
  } catch { /* 没有或坏了都从 0 开始 */ }
  return { day, used: 0 };
}

export function consumeQuota(stateDir, { at = Date.now(), cfg = {} } = {}) {
  const c = resolveContentConfig(cfg);
  const q = readQuota(stateDir, { at, cfg });
  if (c.dailyQuota > 0 && q.used >= c.dailyQuota) {
    return { ok: false, reason: 'quota-exceeded', day: q.day, used: q.used, max: c.dailyQuota };
  }
  const next = { day: q.day, used: q.used + 1 };
  try {
    const p = contentPaths(stateDir);
    fs.mkdirSync(p.dir, { recursive: true });
    atomicWriteTextSync(p.quota, `${JSON.stringify(next)}\n`);
    return { ok: true, ...next, max: c.dailyQuota };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e), day: q.day, used: q.used, max: c.dailyQuota };
  }
}

// ── HTTP：不带 Cookie、不跟随跳转、超时 + 退避 ─────────────────────────────
async function requestJson(url, { cfg, fetchImpl, sleep, allowedHosts }) {
  assertAllowedUrl(url, { allowedHosts });
  let lastErr = null;
  for (let attempt = 0; attempt <= cfg.retries; attempt++) {
    if (attempt > 0 && cfg.backoffMs > 0) await sleep(cfg.backoffMs * 2 ** (attempt - 1));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'User-Agent': cfg.userAgent,
          Referer: cfg.referer,
          Accept: 'application/json, text/plain, */*'
        },
        // 公开接口，不需要登录态；显式 omit，禁止把本机 Cookie 带上。
        credentials: 'omit',
        // 不跟随跳转：白名单校验只对初始 URL 有效，跳转后可能换域。
        redirect: 'error',
        signal: ctrl.signal
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        lastErr.retryable = true;
        continue;
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.retryable = false;
        throw err;
      }
      const json = await res.json();
      if (!json || json.code !== 0) {
        const err = new Error(`B站接口返回 code=${json?.code ?? '(空)'} ${json?.message ?? ''}`.trim());
        err.code = json?.code;
        // -412 请求被拦截 / -509 超出限制：可退避再试；其他业务错误重试也没用。
        err.retryable = json?.code === -412 || json?.code === -509;
        throw err;
      }
      return json;
    } catch (e) {
      lastErr = e;
      if (e?.retryable === false) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('请求失败');
}

// ── 解析：上游字段随时会变，全部容错 ───────────────────────────────────────
function stripHtml(v) {
  return String(v ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normVideo(raw, { kind = 'popular', at = Date.now() } = {}) {
  const bvid = String(raw?.bvid ?? '').trim();
  if (!bvid) return null;
  return {
    id: `bilibili:${bvid}`,
    source: 'bilibili',
    kind,
    bvid,
    title: stripHtml(raw?.title).slice(0, 200),
    author: stripHtml(raw?.owner?.name).slice(0, 80),
    duration: Math.max(0, Number(raw?.duration) || 0),
    url: `https://www.bilibili.com/video/${bvid}`,
    fetchedAt: at,
    chosenBySelf: false,
    started: false,
    finished: false,
    liked: false,
    note: '',
    whyChosen: ''
  };
}

function normComment(raw, { at = Date.now(), bvid = '' } = {}) {
  const rpid = String(raw?.rpid ?? raw?.rpid_str ?? '').trim();
  const message = stripHtml(raw?.content?.message);
  if (!rpid || !message) return null;
  return {
    id: `bilibili:comment:${rpid}`,
    source: 'bilibili',
    kind: 'comment',
    bvid: String(bvid || ''),
    title: message.slice(0, 200),
    author: stripHtml(raw?.member?.uname).slice(0, 80),
    duration: 0,
    url: bvid ? `https://www.bilibili.com/video/${bvid}#reply${rpid}` : '',
    fetchedAt: at,
    chosenBySelf: false,
    started: false,
    finished: false,
    liked: false,
    note: '',
    whyChosen: ''
  };
}

export function normalizeBiliItems(kind, payload, { at = Date.now(), bvid = '' } = {}) {
  const data = payload?.data ?? {};
  let rows = [];
  if (kind === 'popular' || kind === 'ranking') rows = Array.isArray(data.list) ? data.list : [];
  else if (kind === 'view') rows = data && typeof data === 'object' && data.bvid ? [data] : [];
  else if (kind === 'comment') rows = Array.isArray(data.replies) ? data.replies : [];
  const out = [];
  for (const raw of rows) {
    const item = kind === 'comment' ? normComment(raw, { at, bvid }) : normVideo(raw, { kind, at });
    if (item) out.push(item);
  }
  return out;
}

// ── items.jsonl：本地候选 + 她自己的选择 ────────────────────────────────────

export function readItems(stateDir, { limit = 0 } = {}) {
  const rows = readJsonl(contentPaths(stateDir).items);
  const n = Number(limit);
  return n > 0 ? rows.slice(-n) : rows;
}

export function getItem(stateDir, id) {
  return readItems(stateDir).find((it) => it.id === id) || null;
}

function saveItems(stateDir, items, { cfg = {} } = {}) {
  const c = resolveContentConfig(cfg);
  let rows = Array.isArray(items) ? items.slice() : [];
  if (rows.length > c.maxItems) {
    // 她挑中的优先保；其余按抓取时间新的保。
    const chosen = rows.filter((it) => it.chosenBySelf);
    const rest = rows.filter((it) => !it.chosenBySelf).sort((a, b) => Number(b.fetchedAt) - Number(a.fetchedAt));
    rows = chosen.concat(rest).slice(0, c.maxItems);
  }
  const p = contentPaths(stateDir);
  fs.mkdirSync(p.dir, { recursive: true });
  atomicWriteTextSync(p.items, rows.map((it) => JSON.stringify(it)).join('\n') + (rows.length ? '\n' : ''));
  return rows.length;
}

/** 抓回来的候选入账。同 id 已存在就只刷新抓取信息，不覆盖她自己标过的状态。 */
export function recordItems(stateDir, items, { cfg = {} } = {}) {
  const list = Array.isArray(items) ? items.filter((it) => it && it.id) : [];
  if (!list.length) return { ok: true, added: 0, updated: 0, total: readItems(stateDir).length };
  const existing = readItems(stateDir);
  const map = new Map(existing.map((it) => [it.id, it]));
  let added = 0;
  let updated = 0;
  for (const it of list) {
    const old = map.get(it.id);
    if (!old) {
      map.set(it.id, {
        chosenBySelf: false, started: false, finished: false, liked: false,
        note: '', whyChosen: '',
        ...it
      });
      added++;
      continue;
    }
    // 抓取字段可以刷新，但"她自己的判断"不许被下一次拉取冲掉。
    if (it.title && it.title !== old.title) old.title = it.title;
    if (it.author && it.author !== old.author) old.author = it.author;
    if (Number(it.duration) > 0) old.duration = Number(it.duration);
    if (it.url) old.url = it.url;
    old.fetchedAt = Number(it.fetchedAt) || old.fetchedAt;
    updated++;
  }
  const total = saveItems(stateDir, [...map.values()], { cfg });
  return { ok: true, added, updated, total };
}

const PATCH_KEYS = ['started', 'finished', 'liked', 'note', 'whyChosen', 'chosenBySelf', 'chosenAt'];

export function updateItem(stateDir, id, patch = {}, { cfg = {} } = {}) {
  const items = readItems(stateDir);
  const idx = items.findIndex((it) => it.id === id);
  if (idx < 0) return { ok: false, reason: 'not-found' };
  for (const k of PATCH_KEYS) {
    if (patch[k] !== undefined) items[idx][k] = patch[k];
  }
  items[idx].touchedAt = Number(patch.at) || Date.now();
  saveItems(stateDir, items, { cfg });
  return { ok: true, item: items[idx] };
}

/**
 * 她自己挑中一条。**必须写 whyChosen**——没有理由的点击只是被推着走，不算兴趣。
 * 这是"看到 ≠ 喜欢"在代码层的唯一入口。
 */
export function chooseItem(stateDir, { id, why, at = Date.now() } = {}, { cfg = {} } = {}) {
  const reason = String(why ?? '').replace(/\s+/g, ' ').trim();
  if (!reason) return { ok: false, reason: 'no-why' };
  const r = updateItem(stateDir, id, {
    chosenBySelf: true, whyChosen: reason.slice(0, 200), chosenAt: at, at
  }, { cfg });
  return r.ok ? { ok: true, item: r.item } : r;
}

/** 只有 chosenBySelf=true 的才算兴趣；推送和"只看到"永远不在这里。 */
export function listChosen(stateDir, { limit = 0 } = {}) {
  const rows = readItems(stateDir)
    .filter((it) => it.chosenBySelf === true)
    .sort((a, b) => Number(b.chosenAt || b.fetchedAt) - Number(a.chosenAt || a.fetchedAt));
  const n = Number(limit);
  return n > 0 ? rows.slice(0, n) : rows;
}

// ── 抓取入口 ───────────────────────────────────────────────────────────────
/**
 * 抓一批内容。所有外部依赖都可注入，测试不发真请求。
 * @returns {Promise<{ok:boolean, reason?:string, kind?:string, url?:string, items?:object[], recorded?:object}>}
 */
export async function fetchContent(stateDir, {
  kind = 'popular', page = 1, bvid = '', aid = 0,
  cfg = {}, at = Date.now(), fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  const c = resolveContentConfig(cfg);
  if (!c.enabled) return { ok: false, reason: 'off' };
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'no-fetch' };
  let url;
  try {
    url = buildBiliUrl(kind, { page, size: c.pageSize, bvid, aid });
    assertAllowedUrl(url, { allowedHosts: c.allowedHosts });
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e), code: e?.code };
  }
  const quota = consumeQuota(stateDir, { at, cfg });
  if (!quota.ok) return { ok: false, reason: quota.reason, quota };
  try {
    const json = await requestJson(url, { cfg: c, fetchImpl, sleep, allowedHosts: c.allowedHosts });
    const items = normalizeBiliItems(kind, json, { at, bvid });
    const recorded = recordItems(stateDir, items, { cfg });
    return { ok: true, kind, url, items, recorded, quota };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e), code: e?.code, quota };
  }
}

export function fetchPopular(stateDir, opts = {}) {
  return fetchContent(stateDir, { ...opts, kind: 'popular' });
}

export function fetchRanking(stateDir, opts = {}) {
  return fetchContent(stateDir, { ...opts, kind: 'ranking' });
}

export function fetchView(stateDir, opts = {}) {
  return fetchContent(stateDir, { ...opts, kind: 'view' });
}

export function fetchComments(stateDir, opts = {}) {
  return fetchContent(stateDir, { ...opts, kind: 'comment' });
}

/** 给她一个稳定的本地 id（测试/外部构造条目时用）。 */
export function contentId(seed) {
  return 'bilibili:' + crypto.createHash('sha256').update(String(seed ?? '')).digest('hex').slice(0, 12);
}
