// 事件溯源（阶段 3）——事件日志是真相源，state.json 降为可重建缓存（2026-12-06）。
//
// 背景：阶段 1 的唯一写者 runtime-event-bridge.mjs 把运行态写进 state.json，
//   但 state 是"当下快照"——删了就没了、谁改过无从追溯、推断和事实混在一起。
//   本模块把每次变更追加成不可变事件（state/runtime-events.jsonl），state.json
//   退化为"从事件重放出来的缓存"。借鉴社区（已查证，不重查）：
//     - effect-durable-agent：event log 是真相源、state 是缓存、纯 reducer；
//     - CIOAge：状态分级 status(observed/inferred/confirmed) + source_ref/writer，
//       防"推断被当成事实"；
//     - AWS Kollab：唯一真值源 + 可重建工作副本；
//     - at-least-once + 幂等 key：同 dedupeKey 只落一次。
//
// 边界（别放宽）：
//   - 只碰 state/runtime-events.jsonl 与 state/shared-runtime-state.json，不碰审计哈希链；
//   - 事件只记人话字段（venue/presence/text），路径/hash/reason 内部字段不进；
//   - 坏行跳过、坏文件降级、原子追加，任何异常都吞掉不抛到生产链路；
//   - inferred 事件写日志留证据，但不 apply 到 state（不注入成事实句）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeInitialState, applyEvent, renderRuntimeLine, loadState, saveState, isStale as _isStale
} from '../shared-runtime-state-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_EVENTS_FILE = path.join(ROOT, 'state', 'runtime-events.jsonl');
const DEFAULT_STATE_FILE = path.join(ROOT, 'state', 'shared-runtime-state.json');

/** 状态分级：observed=真实发生、confirmed=已核实、inferred=推断（不注入成事实）。 */
export const VALID_STATUS = Object.freeze(['observed', 'inferred', 'confirmed']);
const FACT_STATUS = Object.freeze(['observed', 'confirmed']);
const VALID_TYPES = Object.freeze(['venue-enter', 'presence-change', 'activity', 'outage', 'action-failed', 'action-succeeded']);
/** 真场所：QQ 号至少 5 位。与 src/unsettled.mjs 的 isRealPlace 同一把尺子（那边管读、这边管写）。 */
const REAL_PLACE_RE = /^(group|private):\d{5,}$/;

function resolveEvents(file) {
  return String(file ?? '').trim() || DEFAULT_EVENTS_FILE;
}
function resolveState(file) {
  return String(file ?? '').trim() || DEFAULT_STATE_FILE;
}

/** 归一化一条事件：非法（type/status 不在白名单、缺字段）返回 null。 */
function normalizeEvent(e, at) {
  if (!e || typeof e !== 'object') return null;
  const type = String(e.type || '');
  if (!VALID_TYPES.includes(type)) return null;
  const status = String(e.status || '');
  if (!VALID_STATUS.includes(status)) return null;

  const ev = {
    type,
    status,
    at: Number.isFinite(Number(e.at)) ? Number(e.at) : at,
    observed_at: typeof e.observed_at === 'string' && e.observed_at
      ? e.observed_at : new Date(at).toISOString(),
    source_ref: typeof e.source_ref === 'string' ? e.source_ref.slice(0, 120) : '',
    writer: typeof e.writer === 'string' ? e.writer.slice(0, 60) : ''
  };
  if (typeof e.dedupeKey === 'string' && e.dedupeKey) ev.dedupeKey = e.dedupeKey.slice(0, 160);
  if (type === 'venue-enter') {
    if (typeof e.venue !== 'string' || !e.venue) return null;
    ev.venue = e.venue;
  } else if (type === 'presence-change') {
    if (typeof e.presence !== 'string' || !e.presence) return null;
    ev.presence = e.presence;
    if (e.reason) ev.reason = String(e.reason).slice(0, 80);
  } else if (type === 'activity') {
    if (typeof e.text !== 'string' || !e.text.trim()) return null;
    ev.text = e.text.trim().slice(0, 80);
  } else if (type === 'outage') {
    // 断档（2026-12-16）：from/to 必须是毫秒时间戳且 to > from。
    // 这是她「坏掉过」的唯一物证；没有它，恢复后她就假装一直在。
    const from = Number(e.from);
    const to = Number(e.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
    ev.from = from;
    ev.to = to;
    ev.ms = to - from;
    if (e.reason) ev.reason = String(e.reason).slice(0, 80);
  } else if (type === 'action-failed') {
    // 动作失败（2026-12-16）：她的「手」伸出去没够着。
    // 与 outage 的区别：outage 是「她不在场」（只能外部记）；这个是「她在场、她做了、没成」
    // ——必须回到她手里，否则她以为自己说过了，接着按「我已经说了」往下走。
    if (typeof e.action !== 'string' || !e.action) return null;
    // 2026-12-23：假场所不落账（现场：396 条动作账里 380 条记在 group:1/group:456/private:2，
    // 全是测试夹具拿真实 state 跑出来的；它们会变成她嘴里的「那句还是没出去，第 101 次」）。
    if (e.channel && !REAL_PLACE_RE.test(String(e.channel).trim())) return null;
    ev.action = e.action.slice(0, 40);
    if (e.detail) ev.detail = String(e.detail).slice(0, 160);
    if (e.channel) ev.channel = String(e.channel).slice(0, 40);
  } else if (type === 'action-succeeded') {
    // 销账（2026-12-20）：先前失败过的事这次真送出去了。
    // 只对「回执里那只手」销账：action 必填，channel 用来对上是同一路。
    if (typeof e.action !== 'string' || !e.action.trim()) return null;
    // 假场所同样不落账：否则它会去销一件从没发生过的账（连着把真失败也销掉）。
    if (e.channel && !REAL_PLACE_RE.test(String(e.channel).trim())) return null;
    ev.action = e.action.trim().slice(0, 40);
    if (e.channel) ev.channel = String(e.channel).slice(0, 40);
    if (e.detail) ev.detail = String(e.detail).slice(0, 160);
  }
  return ev;
}

/** 追加一条事件（原子：整行一次写）。同 dedupeKey 只落一次。 */
export function appendRuntimeEvent(eventsFile, event = {}, at = Date.now()) {
  const file = resolveEvents(eventsFile);
  const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  try {
    const ev = normalizeEvent(event, now);
    if (!ev) return { ok: false, changed: false, reason: 'invalid', generation: 0 };
    const existing = readRuntimeEvents(file);
    if (ev.dedupeKey && existing.some((x) => x.dedupeKey === ev.dedupeKey)) {
      return { ok: true, changed: false, reason: 'duplicate', generation: 0 };
    }
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify(ev) + '\n';
    // 追加落盘：fd 以 'a' 打开（OS 自动定位末尾，多进程并发不混行）→ write → fsync → close。
    // 对标社区 WAL/journal 成熟做法（@centient/wal、@bydtech/fallback-journal）：只写进
    // 页缓存就被强杀/断电会留悬空段或零填充块；fsync 刷盘后再返回。崩溃若撕裂末行，
    // 由 readRuntimeEvents 跳过坏行，不删历史行（append-only 真相源）。
    const fd = fs.openSync(file, 'a', 0o600);
    try {
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, changed: true, reason: 'appended', generation: 0 };
  } catch (err) {
    return { ok: false, changed: false, reason: 'error:' + String(err?.message ?? err), generation: 0 };
  }
}

/** 读全部事件：坏行跳过，不崩。 */
export function readRuntimeEvents(eventsFile) {
  const file = resolveEvents(eventsFile);
  try {
    if (!fs.existsSync(file)) return [];
    const out = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && typeof e === 'object' && VALID_TYPES.includes(e.type)) out.push(e);
      } catch { /* 坏行跳过 */ }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 从事件日志重放还原 state.json（Kollab 可重建缓存）。
 * 只 apply FACT_STATUS（observed/confirmed）；inferred 留证据但不改真相。
 * dedupeKey 去重；确定性（同日志两次结果逐字一致）。
 */
export function rebuildStateFromEvents(eventsFile, at = Date.now()) {
  const file = resolveEvents(eventsFile);
  const events = readRuntimeEvents(file);
  // 确定性基准：取日志首条事件时间（固定），不依赖调用时刻的 Date.now()。
  const first = events.find((e) => Number.isFinite(Number(e.at)));
  const baseAt = first ? Number(first.at) : at;
  let state = makeInitialState(baseAt);
  const seen = new Set();
  for (const e of events) {
    if (e.dedupeKey && seen.has(e.dedupeKey)) continue;
    if (e.dedupeKey) seen.add(e.dedupeKey);
    if (!FACT_STATUS.includes(e.status)) continue; // inferred 不进真相
    // 事件不带 generation（append 时不编造），逐个按真实顺序 apply.at 单调递增。
    const next = applyEvent(state, { ...e, at: state.updatedAt + 1 });
    if (!next.rejected) state = next;
  }
  return state;
}

/**
 * 事件溯源写入口：先追加事件日志（真相），再把重放结果写回 state.json（缓存）。
 * 兼容阶段 1 的 recordRuntimeEvent 语义（ok/changed/generation/state/line）。
 */
export function recordRuntimeEvent(eventsFile, stateFile, event = {}, at = Date.now()) {
  const evFile = resolveEvents(eventsFile);
  const stFile = resolveState(stateFile);
  const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  try {
    const a = appendRuntimeEvent(evFile, event, now);
    if (!a.ok) {
      const cached = loadState(stFile, now);
      return { ok: false, changed: false, reason: a.reason, generation: cached.generation, state: cached, line: renderRuntimeLine(cached) };
    }
    if (!a.changed) {
      const cached = loadState(stFile, now);
      return { ok: true, changed: false, reason: 'duplicate', generation: cached.generation, state: cached, line: renderRuntimeLine(cached) };
    }
    const rebuilt = rebuildStateFromEvents(evFile, now);
    const saved = saveState(stFile, rebuilt);
    return { ok: true, changed: true, reason: 'applied', generation: saved.generation, state: saved, line: renderRuntimeLine(saved) };
  } catch (err) {
    const cached = loadState(stFile, now);
    return { ok: false, changed: false, reason: 'error:' + String(err?.message ?? err), generation: cached.generation, state: cached, line: renderRuntimeLine(cached) };
  }
}

/** 纯读：从事件日志渲染注入行（删了 state.json 也能渲染）。 */
export function renderRuntimeLineFromEvents(eventsFile) {
  return renderRuntimeLine(rebuildStateFromEvents(eventsFile));
}
