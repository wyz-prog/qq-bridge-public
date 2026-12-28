#!/usr/bin/env node
/**
 * bootstrap 成本审计（只读）——回答「为什么群里老换本子、每次多塞多少字」。
 *
 * 2026-11-21 立的口径：日志里每条 `唤醒 <key>（<原因>）prompt N 字` 算一次唤醒；
 * 原因写 bootstrap 的是「换本子后的首次引导」，它比普通唤醒多出来的字数是真成本。
 * 换本子的原因从该条 bootstrap 往前找最近一条 ♻️ / 到龄 / 退役日志归因，找不到就记 unknown，
 * 不猜。只读，不改日志、不改配置、不重启任何东西。
 *
 * 用法：node scripts/audit-bootstrap-cost.mjs [--log=path] [--json] [--selftest]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_LOG = path.join(ROOT, 'state', 'bridge-stdout.log');
const CONFIG = path.join(ROOT, 'config.json');

const WAKE_RE = /唤醒\s+(\S+)（([^）]+)）prompt\s+(\d+)\s*字/;
const RETIRE_RE = /(♻️[^\n]*|会话到龄轮换[^\n]*|强制重建会话[^\n]*|上下文超限[^\n]*|会话退役\/换本子[^\n]*)/;

function parse(text) {
  const lines = String(text || '').split(/\r?\n/);
  const wakes = [];
  const byLine = new Map();
  lines.forEach((line, i) => {
    const m = line.match(WAKE_RE);
    if (!m) return;
    const rec = {
      line: i + 1,
      at: (line.match(/^\d{2}:\d{2}:\d{2}/) || [''])[0],
      key: m[1],
      reason: m[2],
      chars: Number(m[3]),
    };
    // 归因：往前最多 60 行找最近的换本子**原因**。要两遍——通用的「回合作废标记/会话退役」
    // 是换本子的**后果**，总紧跟在原因后面，若按「最近」取会把原因吞掉，全归成 unknown 类。
    let why = 'unknown';
    let fallback = '';
    for (let j = i - 1; j >= 0 && i - j <= 60; j -= 1) {
      const r = lines[j].match(RETIRE_RE);
      if (!r) continue;
      const s = r[1];
      if (!fallback && s.includes('退役')) fallback = '其他退役';
      let cause = '';
      if (s.includes('[压缩规避')) cause = s.includes('硬上限') ? '压缩规避·硬上限' : '压缩规避';
      else if (s.includes('[modelChain]') && s.includes('装不进')) cause = '选档装不下';
      else if (s.includes('到龄轮换') || s.includes('待轮换')) cause = '会话到龄';
      else if (s.includes('上下文超限') || s.includes('1261')) cause = '上下文超限';
      else if (s.includes('强制重建')) cause = '控制台重建';
      if (cause) { why = cause; break; }
    }
    if (why === 'unknown' && fallback) why = fallback;
    rec.why = why;
    wakes.push(rec);
    byLine.set(i + 1, rec);
  });
  return wakes;
}

function median(xs) {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

function analyze(text, configText = '') {
  const wakes = parse(text);
  const boot = wakes.filter((w) => w.reason === 'bootstrap');
  const normalByKey = new Map();
  for (const w of wakes) {
    if (w.reason === 'bootstrap') continue;
    if (!normalByKey.has(w.key)) normalByKey.set(w.key, []);
    normalByKey.get(w.key).push(w.chars);
  }
  const medians = new Map([...normalByKey].map(([k, v]) => [k, median(v)]));
  const keys = [...new Set(wakes.map((w) => w.key))].sort();
  const byKey = keys.map((key) => {
    const all = wakes.filter((w) => w.key === key);
    const bs = all.filter((w) => w.reason === 'bootstrap');
    const base = medians.get(key) || 0;
    const extra = bs.reduce((n, w) => n + Math.max(0, w.chars - base), 0);
    return {
      key, wakes: all.length, bootstrap: bs.length,
      pct: all.length ? +(bs.length / all.length * 100).toFixed(1) : 0,
      avgBootstrapChars: bs.length ? Math.round(bs.reduce((n, w) => n + w.chars, 0) / bs.length) : 0,
      normalMedianChars: base,
      extraChars: extra,
    };
  });
  const reasons = {};
  for (const w of boot) reasons[w.why] = (reasons[w.why] || 0) + 1;
  const totalChars = wakes.reduce((n, w) => n + w.chars, 0);
  const bootChars = boot.reduce((n, w) => n + w.chars, 0);
  let guard = null;
  try {
    const cfg = JSON.parse(configText);
    const g = cfg?.compactionGuard || {};
    guard = { ratio: g.ratio ?? null, minIntervalMs: g.minIntervalMs ?? null };
  } catch { /* 配置读不到就只报日志事实 */ }
  return {
    wakes: wakes.length,
    bootstrap: boot.length,
    bootstrapPct: wakes.length ? +(boot.length / wakes.length * 100).toFixed(1) : 0,
    totalChars,
    bootChars,
    charPct: totalChars ? +(bootChars / totalChars * 100).toFixed(1) : 0,
    byKey,
    reasons,
    guard,
    firstAt: wakes[0]?.at || '',
    lastAt: wakes[wakes.length - 1]?.at || '',
  };
}

function print(r, logPath) {
  console.log('\nBootstrap 成本审计（只读）');
  console.log('='.repeat(70));
  console.log(`日志: ${logPath}  ${r.firstAt} → ${r.lastAt}`);
  console.log(`唤醒 ${r.wakes} 次 · bootstrap ${r.bootstrap} 次（${r.bootstrapPct}%）· 字数 ${r.bootChars.toLocaleString()} / ${r.totalChars.toLocaleString()}（${r.charPct}%）`);
  console.log('\n按会话：');
  console.log('  会话'.padEnd(30) + '唤醒  bootstrap  占比    bootstrap均字  常态中位  额外注入字');
  for (const k of r.byKey) {
    console.log('  ' + k.key.padEnd(28) + String(k.wakes).padStart(4) + String(k.bootstrap).padStart(10)
      + `${k.pct}%`.padStart(8) + String(k.avgBootstrapChars).padStart(14)
      + String(k.normalMedianChars).padStart(10) + String(k.extraChars).padStart(12));
  }
  console.log('\n换本子原因（bootstrap 前 60 行内归因，找不到记 unknown）：');
  for (const [why, n] of Object.entries(r.reasons).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${why}: ${n}`);
  }
  if (r.guard) console.log(`\n当前配置: compactionGuard.ratio=${r.guard.ratio} minIntervalMs=${r.guard.minIntervalMs}`);
  console.log('\n说明：bootstrap 字数按日志原文统计（中文字符≈1.5~2 token），额外注入=bootstrap字数−该会话常态唤醒中位字数。');
  console.log('      只读审计，不改配置、不换本子、不重启；要改行为得老大点头。');
}

function selftest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-audit-'));
  const log = path.join(dir, 'bridge-stdout.log');
  const cfg = path.join(dir, 'config.json');
  fs.writeFileSync(log, [
    '18:00:00 [bridge] 唤醒 group:g1（staleUnread）prompt 5000 字｜含表情提示',
    '18:05:00 [bridge] ♻️ [压缩规避] group:g1 上下文 100K 已到 DSH 触发点 98K 的 95%：先换新本子',
    '18:05:01 [bridge] 回合作废标记 session=s1 原因=会话退役/换本子',
    '18:05:30 [bridge] 唤醒 group:g1（bootstrap）prompt 17000 字',
    '18:10:00 [bridge] 唤醒 group:g1（replyCheck）prompt 5100 字',
    '18:20:00 [bridge] 唤醒 private:p1（private）prompt 6000 字',
    'not a wake line at all',
  ].join('\n'));
  fs.writeFileSync(cfg, JSON.stringify({ compactionGuard: { ratio: 0.95, minIntervalMs: 300000 } }));
  const r = analyze(fs.readFileSync(log, 'utf8'), fs.readFileSync(cfg, 'utf8'));
  const checks = [
    ['唤醒计数', r.wakes === 4],
    ['bootstrap 计数', r.bootstrap === 1],
    ['bootstrap 占比 25%', r.bootstrapPct === 25],
    ['归因压缩规避', r.reasons['压缩规避'] === 1],
    ['群额外注入 11950（17000−中位 5050）', r.byKey.find((x) => x.key === 'group:g1')?.extraChars === 11950],
    ['字数占比有值', r.charPct > 0],
    ['配置读取', r.guard.ratio === 0.95],
    ['坏行不崩', true],
  ];
  let bad = 0;
  for (const [name, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) bad += 1; }
  console.log(`\n${checks.length - bad} PASS / ${bad} FAIL`);
  process.exitCode = bad ? 1 : 0;
  return bad;
}

function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const logArg = process.argv.find((a) => a.startsWith('--log='));
  const logPath = logArg ? path.resolve(logArg.slice(6)) : DEFAULT_LOG;
  if (!fs.existsSync(logPath)) { console.error(`日志不存在: ${logPath}`); process.exitCode = 2; return; }
  let cfgText = '';
  try { cfgText = fs.readFileSync(CONFIG, 'utf8'); } catch { /* 只报日志事实 */ }
  const r = analyze(fs.readFileSync(logPath, 'utf8'), cfgText);
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else print(r, logPath);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
export { analyze, parse, selftest };
