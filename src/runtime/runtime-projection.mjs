// 投影分离 + 降级自愈（阶段 4）——一份真相、两个投影、一个探针（2026-12-06）。
//
// 背景：阶段 3 把真相沉到事件日志（state 是可重建缓存）。但"给谁看"还没分：
//   控制台要时间线（带 status/source_ref，给人排查）+ 注入句只出事实人话（给模型）。
//   混在一起就出现两类静默失败：① inferred 被当事实注入；② 事件写了但场所没读到。
// 借鉴社区（已查证，不重查）：
//   - effect-durable-agent：真相→UI 投影/LLM context 投影分离，改投影不动真相；
//   - CIOAge 校准路由：出错先定位"哪一层错"（事件/重放/投影/注入），不堆 Prompt。
//
// 边界（别放宽）：
//   - 三个投影/探针都只读：不写事件日志、不写 state、不改配置；
//   - 注入句复用 shared-runtime-state-lib 的 renderRuntimeLine（只人话），不另造文案；
//   - inferred 在时间线可见但标"推断"，绝不进注入句；
//   - 探针失败不抛异常，返回 { ok, level, detail } 供校准路由消费。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readRuntimeEvents, rebuildStateFromEvents
} from './runtime-event-log.mjs';
import { renderRuntimeLine, loadState } from '../shared-runtime-state-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_EVENTS_FILE = path.join(ROOT, 'state', 'runtime-events.jsonl');
const DEFAULT_STATE_FILE = path.join(ROOT, 'state', 'shared-runtime-state.json');
const STATUS_LABEL = Object.freeze({ observed: '实况', confirmed: '已核实', inferred: '推断' });
const VENUE_LABEL = Object.freeze({ home: '在家', qq: 'QQ', wechat: '微信', playground: '电脑里' });

function resolveEvents(file) {
  return String(file ?? '').trim() || DEFAULT_EVENTS_FILE;
}
function resolveState(file) {
  return String(file ?? '').trim() || DEFAULT_STATE_FILE;
}
function timeText(e) {
  const ms = Number(e?.at);
  if (!Number.isFinite(ms)) return '';
  try { return new Date(ms).toISOString().replace('T', ' ').slice(0, 19); } catch { return ''; }
}
function eventBrief(e) {
  const src = e.source_ref ? `〔来源 ${e.source_ref}〕` : '';
  if (e.type === 'venue-enter') return `去${VENUE_LABEL[e.venue] || e.venue}${src}`;
  if (e.type === 'presence-change') return `状态 ${e.presence}${src}`;
  if (e.type === 'activity') return `${e.text}${src}`;
  return e.type;
}

/** 控制台时间线（给人）：时间 + status 标记 + 人话摘要 + 来源；inferred 标"推断"不隐藏。 */
export function buildConsoleTimeline(eventsFile) {
  const events = readRuntimeEvents(resolveEvents(eventsFile));
  const lines = events.map((e) => {
    const label = STATUS_LABEL[e.status] || e.status || '未知';
    const t = timeText(e);
    return `- ${t} [${label}] ${eventBrief(e)}`;
  });
  return lines.length
    ? `【运行态时间线】\n${lines.join('\n')}`
    : '【运行态时间线】\n（暂无事件）';
}

/** 注入句（给模型）：从事件重放真相，只出事实人话，绝不泄露 status/来源/内部字段。 */
export function buildInjectionLine(eventsFile) {
  const file = resolveEvents(eventsFile);
  const events = readRuntimeEvents(file);
  if (!events.length) return '';
  // 复用阶段一渲染函数——单一源，不另造文案。
  return renderRuntimeLine(rebuildStateFromEvents(file));
}

/**
 * 心跳探针：对比"事件真相"与"某场所实际读到的值"，抓"事件写了但场所没读到"。
 * venue 参数是场所注入块渲染出的 place（如 'qq'）；与真相 venue 不符 → 报红且定位注入层。
 */
export function runProbe(eventsFile, stateFile, venue) {
  const evFile = resolveEvents(eventsFile);
  const stFile = resolveState(stateFile);
  const events = readRuntimeEvents(evFile);
  if (!events.length) return { ok: false, level: 'event', detail: '无事件日志' };
  const truth = rebuildStateFromEvents(evFile);
  // 缓存 state 与重放真相不一致 → 重放层/缓存问题（不靠缓存判真相）。
  const _cached = loadState(stFile);
  const actual = String(venue ?? '');
  if (actual !== truth.venue) {
    return {
      ok: false, level: 'injection',
      detail: `期望 ${truth.venue}，场所读到 ${actual || '(空)'}`,
      truth: truth.venue, actual
    };
  }
  return { ok: true, level: 'ok', detail: `一致：${truth.venue}`, truth: truth.venue, actual };
}

/**
 * 校准路由：按证据定位出错层级（event/replay/projection/injection/ok），不堆 Prompt。
 * 判据只要求 event / replay / injection 三种可区分，其余层按证据给出。
 */
export function calibrate({ eventsFile, stateFile, venue } = {}) {
  const evFile = resolveEvents(eventsFile);
  const stFile = resolveState(stateFile);
  if (!fs.existsSync(evFile)) {
    return { level: 'event', detail: '事件日志文件不存在', fix: '检查写入者是否落盘' };
  }
  const raw = fs.readFileSync(evFile, 'utf8');
  const events = readRuntimeEvents(evFile);
  if (!events.length && raw.trim()) {
    return { level: 'replay', detail: '事件文件有内容但无可重放事件（坏行）', fix: '检查 append 原子写与坏行跳过' };
  }
  if (!events.length) {
    return { level: 'event', detail: '事件日志为空', fix: '检查写入者是否落盘' };
  }
  const truth = rebuildStateFromEvents(evFile);
  const cached = loadState(stFile);
  // 冷启动基线：事件日志是阶段3旁路后才记的增量，state.generation 含旁路前历史。
  // 缓存代次 ≥ 重放代次且 venue 一致 = 正常（历史基线，不是故障）。
  // 只有 venue 不符或缓存落后于重放（缓存没跟上真值）才是 replay 故障。
  const baseline = cached.generation > truth.generation && cached.venue === truth.venue;
  const behind = truth.generation > cached.generation;
  if (cached.venue !== truth.venue || behind) {
    return {
      level: 'replay',
      detail: `缓存(g${cached.generation}/${cached.venue})与重放(g${truth.generation}/${truth.venue})不一致${baseline ? '（历史基线）' : ''}`,
      fix: '从事件日志重建 state.json'
    };
  }
  if (venue !== undefined) {
    const probe = runProbe(evFile, stFile, venue);
    if (!probe.ok) return { level: probe.level, detail: probe.detail, fix: '检查该场所的注入块是否读到同一份真相' };
  }
  // 2026-12-24：这里必须把真相一并带出。runtime-probe.mjs 是 `venueArg ?? route.truth ?? 'qq'`
  // 取待比对场所，早先 ok 分支只给 detail 字符串、没有 truth 字段，于是永远回落成 'qq'——
  // 她人在游乐场时就会误报「期望 playground，场所读到 qq」（探针自己造的红灯）。
  return { level: 'ok', detail: `真相 venue=${truth.venue}，generation=${truth.generation}`, truth: truth.venue, generation: truth.generation };
}
