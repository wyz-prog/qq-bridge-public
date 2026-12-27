// 运行态事件入口（阶段 1）——把已有信号源接成一份真相的写入（2026-12-05）。
//
// 背景：地基 src/shared-runtime-state-lib.js 已经把「她此刻在哪」抽成脱离会话的
//   一份真相，但生产链路没有任何写者——venue 永远 home、generation 永远 0，
//   像四个互不相干的克隆。本模块是唯一写者：QQ/微信来消息、独处 scheduler、
//   presence 判定、审计 EXECUTE 都从这里写，四个场所只读同一份。
//
// 借鉴社区（已查证，不重查）：
//   - CIOAge：Session 属于实例、工作状态属于系统；写入带 status/source_ref/writer；
//   - Holon：版本栅栏防幽灵唤醒（迟到的旧事件不能让旧状态复活）；
//   - effect-durable-agent：at-least-once + 幂等 key（重复投递不重复涨代次）。
//
// 边界（别放宽）：
//   - 纯文件 I/O + 确定性计算，不调 LLM、不发消息、不碰围栏外文件；
//   - 坏文件降级初始态、原子写（临时文件 + rename），入口永不抛到生产链路；
//   - 正文只走白名单人话映射，路径 / hash / reason / 内部字段一律不进状态。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadState, saveState, applyEvent, renderRuntimeLine
} from '../shared-runtime-state-lib.js';
// 阶段 3（2026-12-06）：旁路事件溯源——写 state 成功后追加一条事件到日志。
// 不动本模块既有的栅栏/幂等/generation 语义（E1-E14 全绿），日志是新增的真相副本。
import { appendRuntimeEvent } from './runtime-event-log.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_STATE_FILE = path.join(ROOT, 'state', 'shared-runtime-state.json');
const DEFAULT_EVENTS_FILE = path.join(ROOT, 'state', 'runtime-events.jsonl');
/** 有界去重窗：只记最近 32 个 dedupeKey，防止字段无限膨胀。 */
const MAX_SEEN_KEYS = 32;

/** 审计 action → 固定人话，和白名单共享日记一致；未知/危险名字一律 fail-closed。 */
const ACTION_TEXT = Object.freeze({
  write_playground: '在游乐场写了一张便签',
  screenshot: '截了一张屏',
  ocr: '认了一张图上的字',
  open_app: '打开了一个应用',
  list_windows: '看了一眼电脑上开着什么窗口',
  read_file: '翻了翻自己之前的笔记'
});

/** 用 hasOwnProperty 而不是对象直读：__proto__ / constructor 不得穿透。 */
export function auditActionToText(action) {
  if (typeof action !== 'string' || !action) return '';
  if (!Object.prototype.hasOwnProperty.call(ACTION_TEXT, action)) return '';
  return ACTION_TEXT[action];
}

function resolveFile(stateFile) {
  const p = String(stateFile ?? '').trim();
  return p || DEFAULT_STATE_FILE;
}

/**
 * 构造一个事件：每条都带 generation（可空＝实时）与 observed_at（ISO 人话时间）。
 * generation 显式给出时走版本栅栏（重放/迟到投递）；不视为实时事件。
 */
export function makeRuntimeEvent(type, payload = {}, at = Date.now()) {
  const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  const p = payload && typeof payload === 'object' ? payload : {};
  const ev = {
    type: String(type || ''),
    at: now,
    observed_at: new Date(now).toISOString(),
    source: typeof p.source === 'string' && p.source ? p.source.slice(0, 40) : 'local'
  };
  if (p.generation !== undefined && p.generation !== null && p.generation !== '') {
    const g = Number(p.generation);
    if (Number.isFinite(g)) ev.generation = Math.max(0, Math.floor(g));
  }
  if (typeof p.dedupeKey === 'string' && p.dedupeKey) ev.dedupeKey = p.dedupeKey.slice(0, 160);
  for (const k of ['venue', 'presence', 'reason', 'text']) {
    if (p[k] !== undefined && p[k] !== null) ev[k] = p[k];
  }
  return ev;
}

/**
 * 唯一写入口：load → 幂等判定 → applyEvent（含栅栏）→ 原子写。
 * 返回 { ok, changed, reason, generation, state, line }；任何异常都吞掉，只记 error。
 */
export function recordRuntimeEvent(stateFile, event = {}, at = Date.now()) {
  const file = resolveFile(stateFile);
  const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  try {
    const state = loadState(file, now);
    const e = event && typeof event === 'object' ? event : {};
    const key = typeof e.dedupeKey === 'string' && e.dedupeKey ? e.dedupeKey : '';
    const seen = Array.isArray(state.fields?._seenKeys) ? state.fields._seenKeys : [];

    // at-least-once 投递的幂等：同 key 直接吞掉，不涨代次、不写盘。
    if (key && seen.includes(key)) {
      return {
        ok: true, changed: false, reason: 'duplicate',
        generation: state.generation, state, line: renderRuntimeLine(state)
      };
    }

    const payload = {
      ...e,
      at: Number.isFinite(Number(e.at)) ? Number(e.at) : now,
      observed_at: typeof e.observed_at === 'string' && e.observed_at
        ? e.observed_at : new Date(now).toISOString()
    };
    const next = applyEvent(state, payload);
    if (next.rejected) {
      return {
        ok: false, changed: false,
        reason: next.stale ? 'stale' : 'rejected',
        generation: state.generation, state, line: renderRuntimeLine(state)
      };
    }

    // 只写人话字段与去重账；generation / updatedAt 由 applyEvent 管。
    const fields = { ...next.fields };
    fields.lastObservedAt = payload.observed_at;
    fields.lastEventSource = payload.source;
    if (key) fields._seenKeys = [...seen, key].slice(-MAX_SEEN_KEYS);
    next.fields = fields;
    saveState(file, next);

    // 阶段 3 旁路：真相变更后追加事件到日志（状态 observed=真实发生）。
    // 失败只吞掉不影响主链路——日志是可重建副本，state 写入已成功。
    try {
      const eventsFile = DEFAULT_EVENTS_FILE;
      // state 文件在临时目录（测试）时，日志跟着放同目录，便于删 state 重放验证。
      const evtFile = file === DEFAULT_STATE_FILE
        ? eventsFile
        : path.join(path.dirname(file), 'runtime-events.jsonl');
      appendRuntimeEvent(evtFile, {
        type: e.type,
        venue: e.venue,
        presence: e.presence,
        reason: e.reason,
        text: e.text,
        status: 'observed',
        source_ref: typeof e.source === 'string' ? e.source.slice(0, 120) : '',
        writer: 'runtime-event-bridge',
        dedupeKey: key ? `stage1:${key}` : '',
        at: payload.at
      }, payload.at);
    } catch { /* 旁路失败不崩主链路 */ }

    return {
      ok: true, changed: true, reason: 'applied',
      generation: next.generation, state: next, line: renderRuntimeLine(next)
    };
  } catch (err) {
    return {
      ok: false, changed: false,
      reason: 'error:' + String(err?.message ?? err),
      generation: 0, state: null, line: ''
    };
  }
}

/** QQ / 微信来消息、独处启动 → 场所切换。 */
export function noteVenue(stateFile, venue, opts = {}) {
  const at = opts.at ?? Date.now();
  return recordRuntimeEvent(stateFile, makeRuntimeEvent('venue-enter', {
    venue,
    generation: opts.generation,
    dedupeKey: opts.dedupeKey,
    source: opts.source || '.message'
  }, at), at);
}

/** presence 判定器算好的状态，接过来写。 */
export function notePresence(stateFile, presence, reason = '', opts = {}) {
  const at = opts.at ?? Date.now();
  return recordRuntimeEvent(stateFile, makeRuntimeEvent('presence-change', {
    presence,
    reason: reason ? String(reason).slice(0, 80) : '',
    generation: opts.generation,
    dedupeKey: opts.dedupeKey,
    source: opts.source || 'presence'
  }, at), at);
}

/** 独处 EXECUTE（审计已有）→ 她此刻在干嘛，只进白名单人话。 */
export function noteActivity(stateFile, text, opts = {}) {
  const at = opts.at ?? Date.now();
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return { ok: false, changed: false, reason: 'empty', generation: 0, line: '' };
  return recordRuntimeEvent(stateFile, makeRuntimeEvent('activity', {
    text: raw,
    generation: opts.generation,
    dedupeKey: opts.dedupeKey,
    source: opts.source || 'audit'
  }, at), at);
}

/** 从文件直接渲染注入行（纯读，便于探针/测试）。 */
export function renderRuntimeLineFrom(stateFile) {
  return renderRuntimeLine(loadState(resolveFile(stateFile)));
}
