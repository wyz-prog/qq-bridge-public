#!/usr/bin/env node
/**
 * 控制台路由耗时排行（2026-12-27）。
 *
 * 为什么要单成一个脚本：账号总览那次「点开要等十几秒」是纯靠人肉读代码猜出来的
 * （串行三次网络往返）。桥接现在每请求都会把 pathname + 耗时并进
 * state/console-route-timing.json（见 src/console-routes/console-route-table.js
 * 的 recordRouteTiming），但那份是 JSON 平铺，几十条路由没法一眼看出谁最慢。
 * 这里把口径固定成一条命令：按平均耗时排序、标出超过 1 秒的，谁来看都是同一个答案。
 *
 * 口径：
 *   · avgMs = round(sumMs / n)，按进程生命周期累计（桥接重启后清零重来）；
 *   · over1s 是单次 >= 1000ms 的次数，用来区分「偶发一次慢」和「每次都慢」；
 *   · miss 是这条路由没命中的次数（派发链走到它但没处理），排查「404 也慢」时看这个。
 *
 * 用法：node scripts/console-route-timing.mjs [--json] [--top=20] [--min-ms=200]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const FILE = path.join(ROOT, 'state', 'console-route-timing.json');

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
// 2026-12-27：先判参数在不在、再 Number，坏值落回默认。
// 原写法 Number(x) || dflt 有两处不老实：--top=0 会被当成没给（0 是 falsy），
// --min-ms=-5 会被当合法传下去。
function numFlag(prefix, dflt) {
  const hit = argv.find((a) => a.startsWith(prefix));
  if (!hit) return dflt;
  const n = Number(hit.slice(prefix.length));
  return Number.isFinite(n) && n >= 0 ? n : dflt;
}
const TOP = numFlag('--top=', 20);
const MIN_MS = numFlag('--min-ms=', 0);

if (!fs.existsSync(FILE)) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, reason: '还没有耗时快照（桥接跑过请求后每 30 秒落一次）', file: FILE }));
  else console.log(`[console-route] 还没有耗时快照：${FILE}\n  桥接每 30 秒落一次；控制台打开几个页面后再跑本命令就有了。`);
  process.exit(0);
}

let snap;
try {
  snap = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch (e) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, reason: `快照解析失败：${e.message}` }));
  else console.log(`[console-route] ✘ 快照解析失败：${e.message}`);
  process.exit(1);
}

const routes = Object.entries(snap.routes || {})
  .map(([p, v]) => ({ path: p, ...v }))
  .filter((r) => Number(r.avgMs) >= MIN_MS)
  .sort((a, b) => b.avgMs - a.avgMs);

const slow = routes.filter((r) => r.avgMs >= 1000);
const out = { ok: true, file: FILE, at: snap.at || null, routes: routes.length, slow1s: slow.length, top: routes.slice(0, TOP) };

if (JSON_OUT) {
  console.log(JSON.stringify(out, null, 2));
} else {
  const ts = snap.at ? new Date(snap.at).toLocaleString('zh-CN', { hour12: false }) : '—';
  console.log(`[console-route] 快照时间 ${ts}；共 ${out.routes} 条路由，平均超过 1 秒的 ${out.slow1s} 条（按 avgMs 排序前 ${Math.min(TOP, routes.length)}）`);
  if (!routes.length) {
    console.log('  · 还没有超过阈值的样本（默认 --min-ms=0，全部列出）');
  } else {
    for (const r of routes.slice(0, TOP)) {
      const flag = r.avgMs >= 1000 ? '  ⚠慢' : '';
      console.log(`  ${String(r.avgMs).padStart(6)}ms  avg   max ${String(r.maxMs).padStart(6)}ms   n=${r.n}  超1s ${r.over1s}  未命中 ${r.miss}   ${r.path}${flag}`);
    }
  }
}
