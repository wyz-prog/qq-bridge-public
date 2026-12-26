#!/usr/bin/env node
/**
 * otel-span.mjs — 把协同动作写成 OTel GenAI 形状的 span（2026-12-12，N21）
 *
 * 为什么需要（社区依据）：
 *   OpenTelemetry GenAI 语义约定把「模型调用 / 工具执行 / agent 调用」都定义成一等 span，
 *   并要求 trace_id（32 位十六进制）、span_id（16 位十六进制）、parent_span_id 可串成树，
 *   业务属性统一放 gen_ai.* 命名空间。我们原来的事件行只是文本，能看不能算。
 *
 * 本模块只做四件事：
 *   formatSpanLine  把一次动作序列化成一行 `[otel]` 事件（仍是 append-only 的事件流）
 *   emitSpan        写进事件流；写不进去不抛（旁证不是判据）
 *   parseSpanLine   从事件行反解出结构化 span
 *   lintSpans       三条判据：必填属性 / 命名与枚举 / 父子闭合（含成环）
 *
 * 边界：不引入 OTel SDK、不连 Collector、不改任何业务文件。
 *   trace_id 由现有 legacy id（t-YYYYMMDD-xxxxxx）做 sha256 派生，确定性可复算，
 *   所以任何进程从 state/.trace-current 就能得到同一个 trace_id，不需要额外共享状态。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:')), '..');
export const EVENTS = process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log');

export const KINDS = ['INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];
export const STATUSES = ['ok', 'error', 'unset'];
// OTel 命名约定：小写、点/下划线分隔；允许一个 `:目标` 后缀（如 execute_tool:task-lease）
const NAME_RE = /^[a-z][a-z0-9_.]*(:[a-z0-9_.-]+)?$/;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX16 = /^[0-9a-f]{16}$/;

/** 当前 legacy trace：环境变量优先，其次 state/.trace-current（trace.mjs new 写入）。 */
export function currentLegacyTrace() {
  if (process.env.TRACE_ID) return String(process.env.TRACE_ID).trim();
  try { return fs.readFileSync(path.join(ROOT, 'state', '.trace-current'), 'utf8').trim(); } catch { return ''; }
}

/** legacy id → 32 位 trace_id。确定性派生：同一 id 在任何进程都得到同一个值。 */
export function otelTraceId(legacy) {
  const seed = String(legacy || '').trim() || 'untraced';
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 32);
}

export function newSpanId() {
  return crypto.randomBytes(8).toString('hex');
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function serializeAttrs(attrs) {
  const list = Object.keys(attrs || {}).sort()
    .map((k) => {
      const v = String(attrs[k] ?? '').replace(/\s+/g, '_').replace(/;/g, ',');
      return v ? `${k}=${v}` : null;
    })
    .filter(Boolean);
  return list.length ? list.join(';') : '-';
}

export function formatSpanLine({
  traceId, spanId, parentSpanId = '-', name, kind = 'INTERNAL', status = 'ok', attrs = {},
  ws = process.env.COORD_WS || 'qq-bridge',
}) {
  return `${stamp()} | ${ws} | [otel] trace_id=${traceId} span_id=${spanId} parent_span_id=${parentSpanId || '-'} name=${name} kind=${kind} status=${status} attrs=${serializeAttrs(attrs)}`;
}

/** 写一条 span 到事件流。fail-open：span 写不进去不能挡住业务本身。 */
export function emitSpan(opts = {}) {
  const line = formatSpanLine({
    traceId: opts.traceId || otelTraceId(opts.legacyTrace || currentLegacyTrace()),
    spanId: opts.spanId || newSpanId(),
    parentSpanId: opts.parentSpanId || process.env.OTEL_PARENT_SPAN_ID || '-',
    name: opts.name || 'unknown',
    kind: opts.kind || 'INTERNAL',
    status: opts.status || 'ok',
    attrs: opts.attrs || {},
    ws: opts.ws,
  });
  try {
    fs.mkdirSync(path.dirname(EVENTS), { recursive: true });
    fs.appendFileSync(EVENTS, `${line}\n`);
  } catch { /* 旁证，不是判据 */ }
  return line;
}

export function parseSpanLine(line) {
  // 去掉行尾 \r：Windows 上手工/别的工具写出的文件常带 CRLF，带上 \r 时 `$` 会让整行解析失败。
  const parts = String(line).replace(/\r$/, '').split(' | ');
  if (parts.length < 3) return null;
  const m = parts.slice(2).join(' | ').match(/^\[otel\]\s+(.*)$/);
  if (!m) return null;
  const kv = {};
  for (const tok of m[1].split(/\s+/)) {
    const i = tok.indexOf('=');
    if (i > 0) kv[tok.slice(0, i)] = tok.slice(i + 1);
  }
  if (!kv.trace_id || !kv.span_id) return null;
  const attrs = {};
  if (kv.attrs && kv.attrs !== '-') {
    for (const pair of kv.attrs.split(';')) {
      const i = pair.indexOf('=');
      if (i > 0) attrs[pair.slice(0, i)] = pair.slice(i + 1);
    }
  }
  return {
    ts: parts[0],
    ws: parts[1],
    traceId: kv.trace_id,
    spanId: kv.span_id,
    parentSpanId: kv.parent_span_id || '-',
    name: kv.name || '',
    kind: kv.kind || '',
    status: kv.status || '',
    attrs,
  };
}

/** 按操作类型给出必填属性（gen_ai.* 是公共的，工具/agent/模型各有一条专属）。 */
export function requiredAttrsFor(name) {
  const req = ['gen_ai.operation.name'];
  if (/^execute_tool/.test(name)) req.push('gen_ai.tool.name');
  if (/^invoke_agent/.test(name)) req.push('gen_ai.agent.name');
  if (/^chat/.test(name)) req.push('gen_ai.request.model');
  return req;
}

/** 三条判据：① 必填属性 ② 命名/枚举 ③ 父子闭合（含成环、重复 span_id）。 */
export function lintSpans(spans) {
  const out = [];
  const byTrace = new Map();
  const seen = new Set();
  for (const s of spans) {
    const tag = `${s.traceId}/${s.spanId}`;
    if (!HEX32.test(s.traceId) || /^0{32}$/.test(s.traceId)) {
      out.push(`${s.spanId || '?'}：trace_id 必须是 32 位小写十六进制（现在「${s.traceId || '空'}」）`);
    }
    if (!HEX16.test(s.spanId) || /^0{16}$/.test(s.spanId)) {
      out.push(`${s.spanId || '?'}：span_id 必须是 16 位小写十六进制（现在「${s.spanId || '空'}」）`);
    }
    if (!NAME_RE.test(s.name)) {
      out.push(`${s.spanId}：命名不合规「${s.name}」（小写、点/下划线分隔，可带一个 :目标）`);
    }
    if (!KINDS.includes(s.kind)) out.push(`${s.spanId}：kind「${s.kind}」不在 ${KINDS.join('/')}`);
    if (!STATUSES.includes(s.status)) out.push(`${s.spanId}：status「${s.status}」不在 ${STATUSES.join('/')}`);
    for (const k of requiredAttrsFor(s.name)) {
      if (!s.attrs[k]) out.push(`${s.spanId}：缺必填属性 ${k}（${s.name}）`);
    }
    if (s.parentSpanId && s.parentSpanId !== '-' && !HEX16.test(s.parentSpanId)) {
      out.push(`${s.spanId}：parent_span_id「${s.parentSpanId}」不是 16 位十六进制或 -`);
    }
    if (s.parentSpanId === s.spanId) out.push(`${s.spanId}：父 span 不能是自己`);
    if (seen.has(tag)) out.push(`${s.spanId}：span_id 在同一 trace 内重复`);
    seen.add(tag);
    if (!byTrace.has(s.traceId)) byTrace.set(s.traceId, new Map());
    byTrace.get(s.traceId).set(s.spanId, s);
  }
  for (const s of spans) {
    if (!s.parentSpanId || s.parentSpanId === '-') continue;
    const fam = byTrace.get(s.traceId) || new Map();
    if (!fam.has(s.parentSpanId)) {
      out.push(`${s.spanId}：父 span ${s.parentSpanId} 在 trace ${String(s.traceId).slice(0, 8)}… 里不存在`);
      continue;
    }
    const visited = new Set([s.spanId]);
    let cur = s.parentSpanId;
    while (cur && cur !== '-') {
      if (visited.has(cur)) { out.push(`${s.spanId}：父子成环（经过 ${cur}）`); break; }
      visited.add(cur);
      const p = fam.get(cur);
      cur = p ? p.parentSpanId : '-';
    }
  }
  return out;
}

export function readSpanLines(file = EVENTS) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return raw.split('\n').filter((l) => l.includes('[otel]'));
}

export function collectSpans(file = EVENTS) {
  const lines = readSpanLines(file);
  const spans = [];
  const bad = [];
  for (const l of lines) {
    const s = parseSpanLine(l);
    if (s) spans.push(s);
    else bad.push(l.slice(0, 120));
  }
  return { spans, bad };
}
