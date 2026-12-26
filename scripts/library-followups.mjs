// 待跟进台账（2026-11-17）
//
// 老大要的：「各个 agent，待推进的有价值的方案 / 有风险的坑，超过 12 小时没人动
// 就自动跟到控制台图书馆，省得忘」。还有一条：「我还没开工、被提过但忘了的建议也要算」。
//
// 做法：图书馆面板每次解析时，把「待推进 + 风险 + 管家待拍板 + 经验/日志里的 [待推进]
// + 手动登记」统一登记进一份台账（state/library-followups.json），记 firstSeenAt / lastSeenAt。
// 面板只看这一份台账算年龄：挂满 12 小时还没被处理掉的，进「⏰ 待跟进」区。
//
// 为什么用台账而不是去猜「这条多旧」：
//   项目卡里的条目没有时间戳，卡片的 mtime 只代表「卡被改过」，不代表「这条没动」。
//   firstSeenAt 是唯一可验证的口径：第一次在扫描里出现的时间。
//
// 「动过」怎么判（2026-11-17 补的两个边界）：
//   ① 条目从卡上删掉 / 标题改写 → key 变了或消失，台账自然重置；
//   ② 工作日志里出现提到这条的新行 → touched 证据，年龄从被提到那一刻重新算
//      （比「标题文字变了」可靠：真去干了才会写日志；只改标点不改事实不会被当成干了活）；
//   ③ 面板点「✓ 已处理」→ ledger 记 dismissedAt，不再冒头（标题再改才会重新出现）。
//
// 手动登记（边界一补丁）：agent 在聊天里提过、但没落卡也没写日志的建议，抓不到正文；
//   给面板一个「＋ 登记」入口写 state/library-manual-followups.json，用户在控制台一贴即可。
//
// 纯函数 ageFollowups 单独导出，方便离线单测（scripts/test-library-followups.mjs）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'state');
export const FOLLOWUP_FILE = path.join(STATE_DIR, 'library-followups.json');
export const MANUAL_FILE = path.join(STATE_DIR, 'library-manual-followups.json');
export const DEFAULT_THRESHOLD_HOURS = 12;
const DROP_AFTER_MS = 24 * 60 * 60 * 1000; // 连续 24h 没再出现在扫描里 → 从台账剔除
const MAX_ENTRIES = 800;
const MAX_MANUAL = 200;

/** 条目稳定键：项目 + 来源 + 标题。标题改写视为新条目（旧条目 24h 后自动清掉）。 */
export function followKey(item) {
  return `${item?.project ?? ''}|${item?.source ?? ''}|${String(item?.title ?? '').trim()}`;
}

/**
 * 计算每条「挂了多久」，并给出下一版台账。
 *
 * @param {object} opts
 * @param {{project?:string, source?:string, title:string, firstSeenAt?:number}[]} opts.items 本轮扫描到的全部条目
 *   条目自带 firstSeenAt 时以它为起点（手动登记用真实登记时间，不受首次扫描时间影响）
 * @param {object} [opts.ledger] 上一版台账（loadLedger 的返回值）
 * @param {number} [opts.now]
 * @param {number} [opts.thresholdHours=12]
 * @param {Record<string,{at:number,why?:string}>} [opts.touched] key → 最近一次「动过」证据
 * @returns {{items:object[], ledger:object, changed:boolean, staleCount:number}}
 */
export function ageFollowups({ items, ledger, now = Date.now(), thresholdHours = DEFAULT_THRESHOLD_HOURS, touched } = {}) {
  const prev = ledger && typeof ledger === 'object' && ledger.items && typeof ledger.items === 'object'
    ? ledger.items : {};
  const touchMap = touched && typeof touched === 'object' ? touched : {};
  const next = {};
  const aged = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.title) continue;
    const key = item.key || followKey(item);
    if (seen.has(key)) continue;      // 同一轮重复（同项目同名）只算一条
    seen.add(key);
    const old = prev[key];
    const explicit = Number(item.firstSeenAt) > 0 ? Number(item.firstSeenAt) : 0;
    const base = explicit || (Number(old?.firstSeenAt) > 0 ? Number(old.firstSeenAt) : now);
    // 「动过」证据只在比当前起点更晚时才算：否则每轮都会把老证据当新动作，年龄永远归零
    const touch = Number(touchMap[key]?.at) > base ? touchMap[key] : null;
    const firstSeenAt = touch ? Number(touch.at) : base;
    const dismissedAt = Number(old?.dismissedAt) || 0;
    next[key] = {
      firstSeenAt,
      lastSeenAt: now,
      project: String(item.project ?? ''),
      source: String(item.source ?? ''),
      title: String(item.title).slice(0, 160),
    };
    if (touch) {
      next[key].lastTouchAt = Number(touch.at);
      next[key].lastTouchWhy = String(touch.why ?? '').slice(0, 120);
    }
    if (dismissedAt) next[key].dismissedAt = dismissedAt;
    const ageHours = Math.max(0, (now - firstSeenAt) / 3600000);
    // forceStale：到期就该催的条目（如监察组到期）不等 12 小时门槛，登记即入列
    const forceStale = !!item.forceStale;
    aged.push({
      ...item,
      key,
      firstSeenAt,
      ageHours: Math.round(ageHours * 10) / 10,
      dismissed: !!dismissedAt,
      dismissedAt: dismissedAt || null,
      touchedAt: touch ? Number(touch.at) : null,
      stale: (ageHours >= thresholdHours || forceStale) && !dismissedAt,
    });
  }
  // 今天没出现的条目：先留 24h（防止一次读盘失败把年龄清零），再剔除
  for (const [key, entry] of Object.entries(prev)) {
    if (seen.has(key)) continue;
    const lastSeenAt = Number(entry?.lastSeenAt) || 0;
    if (lastSeenAt > 0 && now - lastSeenAt <= DROP_AFTER_MS) next[key] = entry;
  }
  // 上限保护：按最后出现时间留最新的 N 条，台账不能无限长
  const keys = Object.keys(next);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => (Number(next[b]?.lastSeenAt) || 0) - (Number(next[a]?.lastSeenAt) || 0));
    for (const k of keys.slice(MAX_ENTRIES)) delete next[k];
  }
  const nextLedger = { version: 2, updatedAt: new Date(now).toISOString(), items: next };
  const changed = JSON.stringify(prev) !== JSON.stringify(next);
  return {
    items: aged,
    ledger: nextLedger,
    changed,
    staleCount: aged.filter((i) => i.stale).length,
  };
}

/** 读台账；坏文件一律当空台账（面板少一个提醒是小事，不能让它把整页带崩）。 */
export async function loadLedger(file = FOLLOWUP_FILE) {
  try {
    const raw = await fs.promises.readFile(file, 'utf8');
    const j = JSON.parse(raw);
    return j && j.items && typeof j.items === 'object' ? j : null;
  } catch {
    return null;
  }
}

/** 原子写（tmp + rename）；并发两个标签页同时刷新也不会写坏。 */
export async function saveLedger(ledger, file = FOLLOWUP_FILE) {
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(ledger, null, 1), 'utf8');
    await fs.promises.rename(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * 手动标记「已处理 / 恢复跟进」。
 * 只在台账里已有该 key 时生效——没有 project/title 的裸 key 存下来没有意义。
 */
export async function setDismissed(key, dismissed, { now = Date.now(), file = FOLLOWUP_FILE } = {}) {
  const ledger = (await loadLedger(file)) || { version: 2, items: {} };
  const entry = ledger.items?.[String(key)];
  if (!entry) return { ok: false, error: '台账里没有这一条（刷新一次图书馆再试）' };
  if (dismissed) entry.dismissedAt = now;
  else delete entry.dismissedAt;
  const ok = await saveLedger(ledger, file);
  return ok ? { ok: true, key: String(key), dismissed: !!dismissed } : { ok: false, error: '台账写入失败' };
}

/** 读手动登记表；坏文件按空表处理。 */
export async function loadManual(file = MANUAL_FILE) {
  try {
    const j = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return j && Array.isArray(j.items) ? j : null;
  } catch {
    return null;
  }
}

/** 手动登记一条（同项目同标题去重）；forceStale=到期即催（监察组转来的），不带 watchId 的手动条目行为不变。 */
export async function addManual({ project = '', title = '', now = Date.now(), file = MANUAL_FILE, forceStale = false, watchId = '' } = {}) {
  const clean = String(title).trim().slice(0, 160);
  if (clean.length < 2) return { ok: false, error: '标题太短' };
  const ledger = (await loadManual(file)) || { version: 1, items: [] };
  const dup = ledger.items.find((i) => String(i.title).trim() === clean && String(i.project || '') === String(project || ''));
  if (dup) return { ok: true, item: dup, duplicated: true };
  const item = {
    id: `m-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    project: String(project || '').trim().slice(0, 40),
    title: clean,
    createdAt: now,
  };
  if (forceStale) item.forceStale = true;
  if (watchId) item.watchId = String(watchId).slice(0, 40);
  ledger.items.push(item);
  if (ledger.items.length > MAX_MANUAL) ledger.items = ledger.items.slice(-MAX_MANUAL);
  return (await saveManual(ledger, file)) ? { ok: true, item } : { ok: false, error: '手动登记写入失败' };
}

/** 删掉一条手动登记（登记错了要能撤）。 */
export async function removeManual(id, { file = MANUAL_FILE } = {}) {
  const ledger = await loadManual(file);
  if (!ledger) return { ok: false, error: '没有手动登记表' };
  const before = ledger.items.length;
  ledger.items = ledger.items.filter((i) => String(i.id) !== String(id));
  if (ledger.items.length === before) return { ok: false, error: '没有这条' };
  return (await saveManual(ledger, file)) ? { ok: true } : { ok: false, error: '写入失败' };
}

export async function saveManual(ledger, file = MANUAL_FILE) {
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(ledger, null, 1), 'utf8');
    await fs.promises.rename(tmp, file);
    return true;
  } catch {
    return false;
  }
}
