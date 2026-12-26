#!/usr/bin/env node
// 对账闸：事件流（append-only 真相源）vs 运行态缓存，只读巡逻，发现缓存停更/打架/时钟错乱。
//
// 为什么要有：state/shared-runtime-state.json 是给快速读的缓存；state/runtime-events.jsonl 是真相源。
// 缓存一旦停更或写岔，上层会拿旧 presence/venue 做判断（误判离开、误唤醒）。本闸只比对、不改状态。
//
// 判据（阈值保守，避免正常抖动误报）：
//   A. 未来时钟：缓存 updatedAt 比当前时间晚 5 分钟以上 → future-clock。
//   B. 缓存停更：缓存 updatedAt 比事件流最后一条还早 30 分钟以上 → stale-cache。
//   C. venue 打架：缓存 venue 与流末最近 venue-enter 不一致，且缓存更新更晚 → venue-mismatch。
//   D. presence 打架：同理对照流末最近 presence-change → presence-mismatch。
//
// 用法：node scripts/check-truth-source-sync.mjs [--json]
// 退出码：0 一致 / 1 有告警。本闸为巡逻只读，不接 check-all 硬红；结果进周度读数。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const str = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] || '' : ''; };
const ROOT = str('--root') || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const asJson = argv.includes('--json');
const EVENTS = str('--events') || path.join(ROOT, 'state', 'runtime-events.jsonl');
const CACHE = str('--cache') || path.join(ROOT, 'state', 'shared-runtime-state.json');

const FUTURE_MS = 5 * 60_000;
const STALE_MS = 30 * 60_000;

/**
 * 全文件扫损坏行：含 NUL 空字节、或 JSON 解析失败的行都算坏行。
 * 坏行可能在中间（不只流末），所以必须读全文件，不能只看末尾 2000 行。
 * 返回 { bad, nul, samples }；samples 最多 3 个行号供定位。
 */
function scanCorruptLines(eventsPath) {
  if (!fs.existsSync(eventsPath)) return { bad: 0, nul: 0, samples: [] };
  let bad = 0;
  let nul = 0;
  const samples = [];
  const raw = fs.readFileSync(eventsPath, 'utf8');
  raw.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    const hasNul = line.includes('\0');
    let parseOk = true;
    try { JSON.parse(line); } catch { parseOk = false; }
    if (hasNul || !parseOk) {
      bad += 1;
      if (hasNul) nul += 1;
      if (samples.length < 3) samples.push(`行${i + 1}`);
    }
  });
  return { bad, nul, samples };
}

/**
 * 只读对账事件流 vs 运行态缓存，返回结构化结果（供 CLI 与测试复用）。
 * @param {object} o
 * @param {string} o.eventsPath 事件流 jsonl
 * @param {string} o.cachePath 缓存 json
 * @param {number} [o.now] 便于测试注入时间
 */
export function checkTruthSource(o = {}) {
  const eventsPath = o.eventsPath || EVENTS;
  const cachePath = o.cachePath || CACHE;
  const now = Number(o.now) || Date.now();
  const warns = [];
  if (!fs.existsSync(eventsPath) || !fs.existsSync(cachePath)) {
    return { consistent: true, skipped: '事件流或缓存不存在，跳过对账', lastEventAt: 0, cacheVenue: null, cachePresence: null, warns };
  }

  // 坏行/NUL 全文件扫描（Detection）：历史损坏行早于流末对账被发现。
  const corrupt = scanCorruptLines(eventsPath);
  if (corrupt.bad > 0) {
    warns.push({
      kind: 'events-corrupt',
      msg: `事件流有 ${corrupt.bad} 行损坏（NUL ${corrupt.nul} 行 / 解析失败）：${corrupt.samples.join(', ')}；读侧已跳过不崩，需查写入侧（强杀/断电/并发/同步工具）`
    });
  }

  // 只读流末最近 2000 行，避免大文件全读。
  const lines = fs.readFileSync(eventsPath, 'utf8').trim().split('\n').slice(-2000);
  let lastAnyAt = 0, lastVenue = null, lastPresence = null;
  // 判据 C/D 写的是"缓存更新更晚才算打架"，所以必须记下这几种事件各自的时间：
  // 只比值不比时间会把"合法超车"（缓存先被更晚的别的状态更新）误报成打架。
  let lastVenueAt = 0, lastPresenceAt = 0;
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (typeof e.at === 'number') lastAnyAt = Math.max(lastAnyAt, e.at);
    if (e.type === 'venue-enter' && e.venue) { lastVenue = e.venue; if (typeof e.at === 'number') lastVenueAt = e.at; }
    if (e.type === 'presence-change' && e.presence) { lastPresence = e.presence; if (typeof e.at === 'number') lastPresenceAt = e.at; }
  }

  let cache;
  try { cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch {
    warns.push({ kind: 'cache-parse-fail', msg: '缓存 JSON 解析失败' });
    cache = {};
  }

  const updatedAt = typeof cache.updatedAt === 'number' ? cache.updatedAt : 0;

  if (updatedAt > now + FUTURE_MS) {
    warns.push({ kind: 'future-clock', msg: `缓存 updatedAt 在未来 ${Math.round((updatedAt - now) / 60_000)} 分钟` });
  }
  if (lastAnyAt && updatedAt && updatedAt < lastAnyAt - STALE_MS) {
    warns.push({ kind: 'stale-cache', msg: `缓存比事件流最后一条旧 ${Math.round((lastAnyAt - updatedAt) / 60_000)} 分钟` });
  }
  if (cache.venue && lastVenue && cache.venue !== lastVenue && updatedAt > lastVenueAt) {
    warns.push({ kind: 'venue-mismatch', msg: `缓存 venue=${cache.venue}（更新于 ${new Date(updatedAt).toISOString()}），事件流最近 venue=${lastVenue}（早于此）` });
  }
  if (cache.presence && lastPresence && cache.presence !== lastPresence && updatedAt > lastPresenceAt) {
    warns.push({ kind: 'presence-mismatch', msg: `缓存 presence=${cache.presence}（更新于 ${new Date(updatedAt).toISOString()}），事件流最近 presence=${lastPresence}（早于此）` });
  }

  return { consistent: warns.length === 0, lastEventAt: lastAnyAt, cacheVenue: cache.venue || null, cachePresence: cache.presence || null, warns };
}

function main() {
  const r = checkTruthSource({ eventsPath: EVENTS, cachePath: CACHE });
  if (r.skipped) {
    if (asJson) console.log(JSON.stringify({ skipped: r.skipped, warns: r.warns }, null, 2));
    else console.log(`[truth-sync] ${r.skipped}`);
    process.exit(0);
  }
  if (asJson) {
    console.log(JSON.stringify({ consistent: r.consistent, lastEventAt: r.lastEventAt, cacheVenue: r.cacheVenue, cachePresence: r.cachePresence, warns: r.warns }, null, 2));
  } else {
    console.log(`[truth-sync] 流末事件 ${new Date(r.lastEventAt).toISOString()}；缓存 venue=${r.cacheVenue} presence=${r.cachePresence}`);
    if (r.warns.length) {
      for (const w of r.warns) console.log(`  ⚠ ${w.kind}：${w.msg}`);
    } else {
      console.log('  ✓ 缓存与事件流一致');
    }
  }
  process.exit(r.consistent ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:'))) main();
