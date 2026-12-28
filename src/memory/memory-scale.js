/**
 * 记忆存储的「规模」与「换库判据」。
 *
 * 背景（ADR-0011）：经验库现在全是 JSON/JSONL 单文件 —— `policy.json` 装全部条目、
 * 每次写入都是"读全量 → 改 → 全量重写"，`vectors.json` 装每个条目的 512 维向量。
 * 这套选型在 169 条时没有任何问题（parse 1ms、stringify <1ms），所以问题从来不是
 * "没用数据库"，而是**没人说得清到多大规模才必须换**。
 *
 * 这个模块把那句话变成可量的数：条目数、单文件字节、向量缓存字节、全量重写耗时。
 * 四项各自有硬线（SCALE_DEFAULTS），跑到 70% 进 watch、到线进 breach。
 * 判据只报事实，不自己动手迁移。
 */

import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../shared-utils.js';

/** 超过这条线就"必须换存储"的四条硬线。改这里等于改判据，要同步 ADR-0011。 */
export const SCALE_DEFAULTS = Object.freeze({
  items: 3000,                              // 经验条目
  jsonBytes: 8 * 1024 * 1024,               // 任一 JSON 单文件 8 MB
  vectorsBytes: 32 * 1024 * 1024,           // 向量缓存 32 MB
  writeCostMs: 80,                          // 全量重写一次（stringify）耗时
});

const WATCH_RATIO = 0.7;

function statBytes(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

function countLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; }
}

const LOG_FILES = ['history.jsonl', 'inject-stats.jsonl', 'auto-reflect.jsonl', 'recall.jsonl', 'usage.jsonl', 'recall-nudge.jsonl', 'recall-use.jsonl', 'trust-review.jsonl'];

/**
 * 量一次当前规模。读不到的文件按 0 算 —— 宁可少报，不能因为一个文件缺失就把整步判红。
 * @param {{stateDir?: string, at?: number}} opts
 */
export function measureScale({ stateDir, at = Date.now() } = {}) {
  if (!stateDir) return { at, ok: false, reason: '没有 stateDir' };
  const dir = path.join(stateDir, 'experience');
  const policyPath = path.join(dir, 'policy.json');
  const vectorsPath = path.join(dir, 'vectors.json');

  const policy = readJson(policyPath);
  const items = Array.isArray(policy?.items) ? policy.items.length : 0;
  const policyBytes = statBytes(policyPath);

  // 写一次的真实成本：全量重写只有 stringify 这段可量，别估算，计时它。
  let writeCostMs = null;
  if (policy) {
    const t0 = process.hrtime.bigint();
    JSON.stringify(policy);
    writeCostMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
  }

  const vectors = readJson(vectorsPath);
  const vectorCount = vectors?.items && typeof vectors.items === 'object' ? Object.keys(vectors.items).length : 0;
  const vectorsBytes = statBytes(vectorsPath);

  const logs = {};
  for (const f of LOG_FILES) {
    const p = path.join(dir, f);
    const bytes = statBytes(p);
    if (bytes) logs[f] = { bytes, lines: countLines(p) };
  }

  return {
    at,
    ok: true,
    items,
    policyBytes,
    vectorsBytes,
    vectorCount,
    writeCostMs,
    bytesPerItem: items ? Math.round(policyBytes / items) : null,
    bytesPerVector: vectorCount ? Math.round(vectorsBytes / vectorCount) : null,
    largestJsonBytes: Math.max(policyBytes, vectorsBytes),
    logs,
  };
}

function levelOf(ratio) {
  if (!Number.isFinite(ratio)) return 'unknown';
  if (ratio >= 1) return 'breach';
  if (ratio >= WATCH_RATIO) return 'watch';
  return 'ok';
}

/**
 * 把量到的规模对着硬线打分。每行都带"还剩多少"，用人话说清楚离换库还有多远。
 */
export function assessScale(scale, limits = SCALE_DEFAULTS) {
  if (!scale?.ok) return { rows: [], level: 'unknown', nearest: null };
  const mk = (key, label, current, limit, unit, hint) => {
    const ratio = limit > 0 ? current / limit : 0;
    return { key, label, current, limit, unit, hint, ratio, level: levelOf(ratio), left: Math.max(0, limit - current) };
  };
  const rows = [
    mk('items', '经验条目', scale.items, limits.items, '条', 'policy.json 每次写都全量重写'),
    mk('jsonBytes', '最大 JSON 单文件', scale.largestJsonBytes, limits.jsonBytes, 'B', 'policy.json / vectors.json 取大的那个'),
    mk('vectorsBytes', '向量缓存', scale.vectorsBytes, limits.vectorsBytes, 'B', '每条一个 512 维向量，随条目线性涨'),
    mk('writeCostMs', '全量重写耗时', scale.writeCostMs ?? 0, limits.writeCostMs, 'ms', 'stringify 实测；写期间并发窗口随之变长'),
  ];
  const order = { breach: 3, watch: 2, ok: 1, unknown: 0 };
  const level = rows.reduce((acc, r) => (order[r.level] > order[acc] ? r.level : acc), 'ok');
  const nearest = rows.slice().sort((a, b) => b.ratio - a.ratio)[0] ?? null;
  return { rows, level, nearest };
}

function human(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** 面板用的一屏文本。 */
export function formatScale(scale, verdict) {
  if (!scale?.ok) return `记忆规模：量不到（${scale?.reason || '未知原因'}）`;
  const out = [];
  out.push(`记忆规模 · 条目 ${scale.items} · policy ${human(scale.policyBytes)}（每条 ${scale.bytesPerItem ?? '—'} B）`);
  out.push(`向量缓存 ${human(scale.vectorsBytes)} · ${scale.vectorCount} 条（每条 ${scale.bytesPerVector ?? '—'} B）`);
  const cost = scale.writeCostMs === null ? '量不到' : `${scale.writeCostMs}ms`;
  out.push(`全量重写一次 ${cost}`);
  const tag = { ok: 'ok', watch: 'watch', breach: 'breach', unknown: 'unknown' };
  out.push(`换库判据：${tag[verdict.level] ?? verdict.level}${verdict.nearest ? ` · 最近一条线是「${verdict.nearest.label}」已用 ${Math.round(verdict.nearest.ratio * 100)}%` : ''}`);
  for (const r of verdict.rows) {
    if (r.level === 'ok') continue;
    const cur = r.unit === 'B' ? human(r.current) : `${r.current}${r.unit}`;
    const lim = r.unit === 'B' ? human(r.limit) : `${r.limit}${r.unit}`;
    out.push(`  · [${r.level}] ${r.label} ${cur} / ${lim} —— ${r.hint}`);
  }
  return out.join('\n');
}