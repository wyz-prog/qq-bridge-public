#!/usr/bin/env node
// 记忆规模与换库判据 CLI（2026-12-11 夜，ADR-0011 的执行侧）。
//
// 用法：
//   node scripts/memory-scale.mjs                 # 人看的：条目 / 单文件 / 向量 / 重写耗时
//   node scripts/memory-scale.mjs --json          # 给控制台或定时任务吃
//   node scripts/memory-scale.mjs --fail-on-breach  # 到硬线才 exit 1（watch 不拦）
//   node scripts/memory-scale.mjs --state=<dir>
//
// 为什么要有它：换不换存储过去只靠"感觉"，谁都说不出到多大规模必须换。
// 这里把四条硬线量出来，到 70% 就 watch，到线就 breach —— 判据先于争执。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureScale, assessScale, formatScale, SCALE_DEFAULTS } from '../src/memory/memory-scale.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};

function resolveStateDir() {
  const explicit = flag('state', '');
  if (explicit) return explicit;
  if (process.env.QQ_BRIDGE_STATE) return process.env.QQ_BRIDGE_STATE;
  const a = path.join(ROOT, 'state');
  if (fs.existsSync(path.join(a, 'experience'))) return a;
  const b = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'state');
  return fs.existsSync(path.join(b, 'experience')) ? b : a;
}

const stateDir = resolveStateDir();
const scale = measureScale({ stateDir });
const verdict = assessScale(scale);

// 增长趋势（2026-12-12，ADR-0028）：四条硬线只回答"现在用了多少"，不回答"还有多久"。
// 补上按天速率的外推，才能提前知道"什么时候必须换"，而不是等到 breach 才动。
function growthForecast(dir, lineEntries) {
  const p = path.join(dir, 'experience', 'policy.json');
  let items = [];
  try { items = JSON.parse(fs.readFileSync(p, 'utf8')).items || []; } catch { return null; }
  const now = Date.now();
  const DAY = 86400000;
  const stamps = items.map((x) => Number(x && x.createdAt)).filter((t) => Number.isFinite(t) && t > 0);
  if (!stamps.length) return { perDay: 0, recent: 0, have: items.length, daysToLine: null };
  // 用近 14 天新增速率；库太年轻（跨度不足 14 天）就按实际跨度算，否则分母灌水会低估风险。
  const recent = stamps.filter((t) => now - t <= 14 * DAY).length;
  const spanDays = Math.max(1, (now - Math.min(...stamps)) / DAY);
  const denom = Math.min(14, spanDays);
  let perDay = recent / denom;
  if (!perDay) perDay = stamps.length / spanDays;
  const room = Math.max(0, Number(lineEntries) - items.length);
  // 条目数受代谢上限压制（EXPERIENCE_DEFAULTS.maxItems），不压制的话外推会算出一个假的触线日。
  let cap = 200;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config.json'), 'utf8'));
    cap = Number(c?.experience?.maxItems) || cap;
  } catch { /* 没配置就用默认 200 */ }
  const capped = cap > 0 && cap < Number(lineEntries);
  return {
    perDay: Number(perDay.toFixed(2)),
    recent,
    have: items.length,
    spanDays: Number(spanDays.toFixed(1)),
    young: spanDays < 14,
    cap,
    capped,
    daysToLine: capped ? null : (perDay > 0 ? Math.round(room / perDay) : null)
  };
}

const forecast = growthForecast(stateDir, SCALE_DEFAULTS.items || 3000);

if (args.includes('--json')) {
  process.stdout.write(JSON.stringify({ stateDir, limits: SCALE_DEFAULTS, scale, verdict, forecast }, null, 2) + '\n');
} else {
  let f;
  if (!forecast) f = ' 增长：读不到 policy.json，跳过趋势\n';
  else if (forecast.capped) {
    const gap = Math.max(0, forecast.cap - forecast.have);
    const daysToCap = forecast.perDay > 0 ? Math.round(gap / forecast.perDay) : null;
    const when = daysToCap === null ? '增速接近 0' : `约 ${daysToCap} 天后顶到`;
    f = ` 增长：近 14 天新增 ${forecast.recent} 条（约 ${forecast.perDay} 条/天）· 条目 ${forecast.have}/${forecast.cap} 条上限，${when}\n`
      + `        → 条目数被淘汰压住，3000 条换库线不会因自然增长触发；真触发只会来自单文件或向量缓存\n`;
  } else if (forecast.daysToLine === null) f = ` 增长：近 14 天新增 ${forecast.recent} 条 · 增速几乎为 0，暂无触线压力\n`;
  else {
    const caveat = forecast.young ? `（库才 ${forecast.spanDays} 天，外推偏保守，仅供预警）` : '';
    f = ` 增长：近 14 天新增 ${forecast.recent} 条（约 ${forecast.perDay} 条/天）→ 按此速度约 ${forecast.daysToLine} 天触及 3000 条线${caveat}\n`;
  }
  process.stdout.write(`记忆规模 · ${stateDir}\n${formatScale(scale, verdict)}\n${f}`);
}

if (args.includes('--fail-on-breach') && verdict.level === 'breach') process.exit(1);