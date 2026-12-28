#!/usr/bin/env node
/**
 * 每轮耗时账本统计（2026-12-26）。
 *
 * 为什么要单成一个脚本：state/turn-latency.jsonl 落地后，每次想看「小吉现在多快」
 * 都得临时手写一段 node -e，口径还老写错——忘了排除 crossBoot（跨重启的脏样本，
 * endMs 里含整段重启中断），或者把修复前写下的负 sentMs 也算进分位去。
 * 这里把口径固定成一条命令，谁来看都是同一个答案。
 *
 * 口径（与写入侧 mux-handle-turn-end.js 对齐）：
 *   · crossBoot=true 的行一律排除——那不是处理耗时，是重启中断被算进去了；
 *   · endMs 是全量墙钟（回合起点 → 回合收尾）；
 *   · sentMs 是回合起点 → 消息真发出去；null（本轮没开口/起点未知）不计入分位；
 *   · 负数视为脏数据（修复前旧代码写的），单独计数不计入分位。
 *
 * 用法：node scripts/turn-latency-stats.mjs [--json] [--last=N] [--since=ISO或毫秒]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const FILE = path.join(ROOT, 'state', 'turn-latency.jsonl');

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const lastArg = argv.find((a) => a.startsWith('--last='));
const sinceArg = argv.find((a) => a.startsWith('--since='));

/** 分位数（最近秩法，样本少时也不会插出不存在的值）。 */
function pct(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

function summarize(nums) {
  const s = [...nums].sort((a, b) => a - b);
  return { n: s.length, p50: pct(s, 0.5), p90: pct(s, 0.9), max: s.length ? s[s.length - 1] : null, min: s.length ? s[0] : null };
}

if (!fs.existsSync(FILE)) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, reason: '账本还不存在（还没发生过一轮对话）', file: FILE }));
  else console.log(`[turn-latency] 账本还不存在：${FILE}（等桥接跑过一轮对话再看）`);
  process.exit(0);
}

let rows;
try {
  rows = fs.readFileSync(FILE, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
} catch (e) {
  // 账本坏了要让调用方看见是「读不动」而不是「0 轮」——两者结论完全不同。
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, reason: `账本解析失败：${e.message}` }));
  else console.log(`[turn-latency] ✘ 账本解析失败：${e.message}`);
  process.exit(1);
}

const since = sinceArg
  ? (() => {
      const v = sinceArg.slice('--since='.length);
      const t = Date.parse(v);
      return Number.isFinite(t) ? t : Number(v) || 0;
    })()
  : 0;

const filtered = rows.filter((r) => (r.at || 0) >= since);
const crossBoot = filtered.filter((r) => r.crossBoot === true);
const clean = filtered.filter((r) => r.crossBoot !== true);
const picked = lastArg ? clean.slice(-Number(lastArg.slice('--last='.length)) || -clean.length) : clean;

const endStats = summarize(picked.map((r) => Number(r.endMs) || 0).filter((n) => n > 0));
const sentRaw = picked.map((r) => r.sentMs).filter((v) => typeof v === 'number');
const sentNeg = sentRaw.filter((v) => v < 0).length;
const sentStats = summarize(sentRaw.filter((v) => v >= 0));

const byKey = {};
for (const r of picked) {
  const kind = String(r.key || '').split(':')[0] || '(未知)';
  byKey[kind] = (byKey[kind] || 0) + 1;
}

const out = {
  ok: true,
  file: FILE,
  total: rows.length,
  used: picked.length,
  excludedCrossBoot: crossBoot.length,
  dirtyNegativeSent: sentNeg,
  endMs: endStats,
  sentMs: sentStats,
  byKey,
  newest: picked.length ? picked[picked.length - 1].at : null,
};

if (JSON_OUT) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const fmt = (v) => (v == null ? '—' : `${v}ms`);
  console.log(`[turn-latency] 账本 ${out.total} 行；参与统计 ${out.used} 行（排除跨重启 ${out.excludedCrossBoot} 行，负 sentMs ${out.dirtyNegativeSent} 条不计入分位）`);
  if (!out.used) {
    console.log('  · 目前没有干净回合：要么还没跑过对话，要么样本全都跨了重启（换个时间再看）');
  } else {
    console.log(`  · 整轮墙钟 endMs：p50 ${fmt(out.endMs.p50)} / p90 ${fmt(out.endMs.p90)} / 最大 ${fmt(out.endMs.max)}（${out.endMs.n} 条）`);
    console.log(`  · 开口耗时 sentMs：p50 ${fmt(out.sentMs.p50)} / p90 ${fmt(out.sentMs.p90)} / 最大 ${fmt(out.sentMs.max)}（${out.sentMs.n} 条）`);
    console.log(`  · 会话分布：${Object.entries(out.byKey).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
    if (out.newest) console.log(`  · 最后一轮：${new Date(out.newest).toLocaleString('zh-CN', { hour12: false })}`);
  }
}
