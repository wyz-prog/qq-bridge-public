#!/usr/bin/env node
// 运行时仪表盘：把"桥接到底跑得怎么样"从几个日志文件里读出来，汇总成一张表。
//
// 为什么需要它：令牌账本、注入账本、反思账本都已经在 state/ 里躺了很久，
// 但回答"今天花了多少、召回命中几次、断连几次"要靠翻几个不同文件加自己算——
// 于是就没人看。没人看的账本等于不存在的账本。
//
// 只读：不写任何文件，不需要重启桥接。
// 用法：
//   node scripts/runtime-stats.mjs              # 最近 7 天
//   node scripts/runtime-stats.mjs --days=1     # 最近 24 小时
//   node scripts/runtime-stats.mjs --json       # 给机器读
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const DAYS = Number((argv.find((a) => a.startsWith('--days=')) || '--days=7').slice('--days='.length)) || 7;
const SINCE = Date.now() - DAYS * 24 * 3600 * 1000;
// 上一窗口：同样长度、紧邻当前窗口之前。用来回答"比上周好还是坏"，
// 孤立数字没有参照系，看不出退化。
const PREV_FROM = SINCE - DAYS * 24 * 3600 * 1000;
const PREV_TO = SINCE;

const dayOf = (ms) => new Date(ms).toLocaleDateString('sv-SE'); // sv-SE 恰好是 YYYY-MM-DD，且按本地时区
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '-');
const num = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '-');

function readJsonl(file, { limitBytes = 0 } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  if (limitBytes && text.length > limitBytes) text = text.slice(-limitBytes);
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 半行（进程正在写）直接跳过，不因为一行坏数据让整张表失效 */
    }
  }
  return out;
}

// ── 1. token：按天、按类型、按会话键 ───────────────────────────────────
function tokenStats(from = SINCE, to = Infinity) {
  const rows = readJsonl(path.join(STATE, 'token-usage.jsonl')).filter((r) => r.t >= from && r.t < to);
  const byDay = new Map();
  const byKind = new Map();
  const byKey = new Map();
  let miss = 0;
  let hit = 0;
  let out = 0;
  for (const r of rows) {
    const b = r.b || {};
    const prompt = (b.cacheMiss || 0) + (b.cacheHit || 0) + (b.cacheWrite || 0);
    const o = b.output || 0;
    miss += b.cacheMiss || 0;
    hit += b.cacheHit || 0;
    out += o;
    const d = dayOf(r.t);
    const e = byDay.get(d) || { prompt: 0, out: 0, n: 0, hit: 0, miss: 0 };
    e.prompt += prompt;
    e.out += o;
    e.n += 1;
    e.hit += b.cacheHit || 0;
    e.miss += b.cacheMiss || 0;
    byDay.set(d, e);
    byKind.set(r.k || '?', (byKind.get(r.k || '?') || 0) + prompt + o);
    if (r.k === 'turn' || r.k === 'base') byKey.set(r.key || '?', (byKey.get(r.key || '?') || 0) + prompt + o);
  }
  const topKeys = [...byKey.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return {
    rows: rows.length,
    total: miss + hit + out,
    prompt: miss + hit,
    out,
    cacheHitRate: hit + miss ? hit / (hit + miss) : null,
    byDay: [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    byKind: [...byKind.entries()].sort((a, b) => b[1] - a[1]),
    topKeys,
  };
}

// ── 2. 经验注入：命中率、被丢、超预算 ─────────────────────────────────
function injectStats(from = SINCE, to = Infinity) {
  const rows = readJsonl(path.join(STATE, 'experience', 'inject-stats.jsonl')).filter((r) => (r.at || 0) >= from && (r.at || 0) < to);
  let withHits = 0;
  let kept = 0;
  let dropped = 0;
  let overBudget = 0;
  let squeezed = 0;
  let chars = 0;
  let budget = 0;
  for (const r of rows) {
    if ((r.expKept || 0) > 0) withHits += 1;
    kept += r.expKept || 0;
    dropped += r.expDropped || 0;
    if (r.overBudget) overBudget += 1;
    if (r.squeezed) squeezed += 1;
    chars += r.totalChars || 0;
    budget += r.budget || 0;
  }
  return {
    runs: rows.length,
    hitRuns: withHits,
    hitRate: rows.length ? withHits / rows.length : null,
    kept,
    dropped,
    overBudget,
    squeezed,
    fillRate: budget ? chars / budget : null,
  };
}

// ── 3. 自动反思：存了几条、置信度 ─────────────────────────────────────
function reflectStats(from = SINCE, to = Infinity) {
  const rows = readJsonl(path.join(STATE, 'experience', 'auto-reflect.jsonl')).filter((r) => (r.at || 0) >= from && (r.at || 0) < to);
  const ok = rows.filter((r) => r.ok).length;
  const stored = rows.filter((r) => r.stored).length;
  const conf = rows.map((r) => Number(r.confidence)).filter((v) => Number.isFinite(v));
  return {
    runs: rows.length,
    ok,
    stored,
    okRate: rows.length ? ok / rows.length : null,
    storedRate: rows.length ? stored / rows.length : null,
    avgConfidence: conf.length ? conf.reduce((a, b) => a + b, 0) / conf.length : null,
  };
}

// ── 4. 连接健康：从桥接输出里数断连/重连（只读最后 2MB，够看最近的） ──
function connStats() {
  const file = path.join(STATE, 'bridge-stdout.log');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8').slice(-2 * 1024 * 1024);
  } catch {
    return null;
  }
  const pick = (re) => (text.match(re) || []).length;
  return {
    reconnects: pick(/重连|reconnect/gi),
    resets: pick(/ECONNRESET|EPIPE|ETIMEDOUT|socket hang up/gi),
    closedAbnormal: pick(/closed.*1006|1006/gi),
    mtimeMs: fs.statSync(file).mtimeMs,
    sizeKB: Math.round(fs.statSync(file).size / 1024),
  };
}

// ── 5. 新鲜度：谁还在写，停了多久 ─────────────────────────────────────
function freshness() {
  const watch = [
    'bridge-stdout.log',
    'token-usage.jsonl',
    'experience/inject-stats.jsonl',
    'experience/auto-reflect.jsonl',
    'wake-guard.log',
  ];
  const now = Date.now();
  return watch
    .map((rel) => {
      const f = path.join(STATE, rel);
      try {
        const st = fs.statSync(f);
        return { file: rel, agoMin: Math.round((now - st.mtimeMs) / 60000), sizeKB: Math.round(st.size / 1024) };
      } catch {
        return { file: rel, agoMin: null, sizeKB: null };
      }
    })
    .sort((a, b) => (a.agoMin ?? 1e9) - (b.agoMin ?? 1e9));
}

const token = tokenStats();
const inject = injectStats();
const reflect = reflectStats();
const conn = connStats();
const fresh = freshness();

// 上一窗口（同长度、紧邻之前）：上周的同一批指标。历史不足时给 null，不硬算。
const prev = {
  token: tokenStats(PREV_FROM, PREV_TO),
  inject: injectStats(PREV_FROM, PREV_TO),
  reflect: reflectStats(PREV_FROM, PREV_TO),
};

// 告警：把"该有人看一眼"的条件写成阈值，否则仪表盘只是好看的静态图。
// 每条都写清楚为什么阈值定在这里，避免以后凭感觉调。
const alerts = [];
if (token.cacheHitRate !== null && token.cacheHitRate < 0.6) {
  alerts.push(`缓存命中 ${pct(token.cacheHitRate, 1)} < 60%：上下文前缀在频繁失效，成本会翻倍`);
}
if (prev.token.total > 0 && token.total > prev.token.total * 1.4) {
  alerts.push(`token 比上一窗口涨 ${Math.round((token.total / prev.token.total - 1) * 100)}%：先看是不是某个会话无节制增长`);
}
if (inject.runs >= 20 && inject.hitRate !== null && inject.hitRate < 0.4) {
  alerts.push(`经验命中率 ${pct(inject.hitRuns, inject.runs)} < 40%：瓶颈在召回，不在预算`);
}
if (inject.overBudget > 0) {
  alerts.push(`注入超预算 ${inject.overBudget} 次：预算或裁剪逻辑需要复核`);
}
if (reflect.runs >= 10 && reflect.okRate !== null && reflect.okRate < 0.8) {
  alerts.push(`自动反思成功率 ${pct(reflect.ok, reflect.runs)} < 80%`);
}
if (conn && conn.resets >= 10) {
  alerts.push(`网络异常断开 ${conn.resets} 次：连接层在漏，重连再多也治标`);
}
for (const f of fresh) {
  // 桥接输出和 wake-guard 是心跳，停了 3 小时基本等于进程挂了；账本类阈值为 24 小时。
  const limit = /log$/.test(f.file) ? 180 : 1440;
  if (f.agoMin !== null && f.agoMin > limit) alerts.push(`${f.file} 已 ${f.agoMin} 分钟没写（>${limit} 分钟）：可能停了`);
}

if (asJson) {
  const pctDelta = (cur, before) => (before > 0 ? Math.round((cur / before - 1) * 1000) / 10 : null);
  console.log(
    JSON.stringify(
      {
        days: DAYS,
        at: new Date().toISOString(),
        token,
        inject,
        reflect,
        conn,
        fresh,
        alerts,
        trend: { tokenPct: pctDelta(token.total, prev.token.total), prevTokenTotal: prev.token.total },
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const C = { dim: '\x1b[2m', b: '\x1b[1m', r: '\x1b[0m', g: '\x1b[32m', y: '\x1b[33m', red: '\x1b[31m' };
console.log(`${C.b}qq-bridge 运行时${C.r} ${C.dim}最近 ${DAYS} 天 · ${new Date().toLocaleString('sv-SE')}${C.r}\n`);

if (alerts.length) {
  console.log(`${C.y}${C.b}告警 ${alerts.length} 条${C.r}`);
  for (const a of alerts) console.log(`  ${C.y}⚠${C.r} ${a}`);
  console.log('');
} else {
  console.log(`${C.g}✓ 没有越线${C.r} ${C.dim}（阈值写在脚本里，每条都注明了理由）${C.r}\n`);
}

console.log(`${C.b}token${C.r}  ${C.dim}${token.rows} 条账目${C.r}`);
console.log(`  合计 ${num(token.total)}　prompt ${num(token.prompt)}　输出 ${num(token.out)}　缓存命中 ${token.cacheHitRate === null ? '-' : pct(token.cacheHitRate, 1)}`);
for (const [d, e] of token.byDay.slice(-8)) {
  console.log(`  ${d}  ${num(e.prompt + e.out).padStart(10)}  ${C.dim}(${e.n} 条, 命中 ${pct(e.hit, e.hit + e.miss)})${C.r}`);
}
if (token.topKeys.length) {
  console.log(`  ${C.dim}按会话键：${token.topKeys.map(([k, v]) => `${k} ${num(v)}`).join(' · ')}${C.r}`);
}

console.log(`\n${C.b}经验注入${C.r}  ${C.dim}${inject.runs} 次注入机会${C.r}`);
console.log(
  `  命中 ${num(inject.kept)} 条　${C.dim}命中率(有命中的次数占比) ${pct(inject.hitRuns, inject.runs)}${C.r}　被丢 ${num(inject.dropped)} 条`,
);
console.log(
  `  ${C.dim}预算占用 ${inject.fillRate === null ? '-' : pct(inject.fillRate, 1)}　超预算次数 ${inject.overBudget}　压缩次数 ${inject.squeezed}${C.r}`,
);

console.log(`\n${C.b}自动反思${C.r}  ${C.dim}${reflect.runs} 次${C.r}`);
console.log(
  `  成功 ${pct(reflect.ok, reflect.runs)}　入库 ${pct(reflect.stored, reflect.runs)}　${C.dim}平均置信度 ${reflect.avgConfidence === null ? '-' : reflect.avgConfidence.toFixed(2)}${C.r}`,
);

if (conn) {
  console.log(`\n${C.b}连接${C.r}  ${C.dim}桥接输出最近 ${conn.sizeKB} KB${C.r}`);
  const risky = conn.resets + conn.closedAbnormal;
  const color = risky > 50 ? C.red : risky > 10 ? C.y : C.g;
  console.log(`  ${color}异常断开 ${risky}${C.r}　${C.dim}重连 ${conn.reconnects}　1006 ${conn.closedAbnormal}${C.r}`);
}

console.log(`\n${C.b}新鲜度${C.r}  ${C.dim}谁还在写${C.r}`);
for (const f of fresh) {
  const ago = f.agoMin === null ? '不存在' : f.agoMin < 1 ? '刚刚' : `${f.agoMin} 分钟前`;
  const color = f.agoMin === null ? C.dim : f.agoMin > 120 ? C.y : C.g;
  console.log(`  ${color}${String(ago).padStart(12)}${C.r}  ${f.file}${f.sizeKB ? ` ${C.dim}${f.sizeKB} KB${C.r}` : ''}`);
}
console.log(`\n${C.b}对比上一窗口${C.r} ${C.dim}（紧邻的前 ${DAYS} 天，同口径）${C.r}`);
const delta = (cur, before, reverse = false) => {
  if (!before) return `${C.dim}上一窗口无数据${C.r}`;
  const p = cur / before - 1;
  const good = reverse ? p < 0 : p > 0;
  const flat = Math.abs(p) < 0.05;
  const color = flat ? C.dim : good ? C.g : C.red;
  return `${color}${p > 0 ? '+' : ''}${(p * 100).toFixed(1)}%${C.r} ${C.dim}(${num(Math.round(before))} → ${num(Math.round(cur))})${C.r}`;
};
console.log(`  token 总量   ${delta(token.total, prev.token.total, true)}`);
console.log(`  缓存命中率   ${pct(token.cacheHitRate, 1)} ${C.dim}← 上一窗口 ${prev.token.cacheHitRate === null ? '-' : pct(prev.token.cacheHitRate, 1)}${C.r}`);
console.log(`  经验命中率   ${pct(inject.hitRuns, inject.runs)} ${C.dim}← 上一窗口 ${pct(prev.inject.hitRuns, prev.inject.runs)}${C.r}`);
console.log(`  注入预算占用 ${inject.fillRate === null ? '-' : pct(inject.fillRate, 1)} ${C.dim}← 上一窗口 ${prev.inject.fillRate === null ? '-' : pct(prev.inject.fillRate, 1)}${C.r}`);
console.log(`  反思成功率   ${pct(reflect.ok, reflect.runs)} ${C.dim}← 上一窗口 ${pct(prev.reflect.ok, prev.reflect.runs)}${C.r}`);

console.log(`\n${C.dim}只读脚本，不写文件。账本在 state/ 下，口径见 docs/ARCHITECTURE.md。${C.r}`);