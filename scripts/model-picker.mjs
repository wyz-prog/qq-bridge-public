#!/usr/bin/env node
// model-picker.mjs — 打印「现在哪些模型档可选」，给人和脚本共用。
//
// 两个来源，优先级：本地落盘文件 > HTTP 端点。
//   · state/tier-selection.json 由桥接每 15s 复核、变了才写（没人开控制台也在算）；
//   · 端点 /api/model-picker 是同一份逻辑的实时版，但需要桥接活着 + 可能带 token。
// 落盘文件存在但比 2 分钟还旧（桥接停了/挂了）会明确说"数据是旧的"，不会装作实时。
//
// 退出码：0 = 读到了；1 = 两个来源都拿不到；2 = 有不可选的档（给 CI/守护当判据用）。
//   --json   只输出 JSON（给程序消费）
//   --quiet  只打不可选的行
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state', 'tier-selection.json');
const STALE_MS = 120_000;

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const quiet = argv.includes('--quiet');

const REASON = { blocked: '隔离/冷却', 'tier-full': '本档并发满', 'provider-full': '同账号并发满' };

function readFileSnapshot() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    if (!j || !Array.isArray(j.tiers)) return null;
    return { ...j, source: 'file', ageMs: Date.now() - Number(j.at || 0) };
  } catch { return null; }
}

async function readHttpSnapshot() {
  try {
    const cfgPath = path.join(ROOT, 'config.json');
    let port = 3100;
    let token = '';
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      port = Number(cfg?.dsh?.console?.port) || port;
      token = String(cfg?.consoleToken || '');
    } catch { /* 配置读不到就用默认端口，端点会自己 401 */ }
    const r = await fetch(`http://127.0.0.1:${port}/api/model-picker`, {
      headers: token ? { 'x-console-token': token } : {},
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || !Array.isArray(j.tiers)) return null;
    return { ...j, source: 'http', ageMs: 0 };
  } catch { return null; }
}

const snap = readFileSnapshot();
const live = snap && snap.ageMs <= STALE_MS ? snap : (await readHttpSnapshot()) || snap;

if (!live) {
  console.error('拿不到可选择性清单：state/tier-selection.json 不存在，端点也读不到。');
  console.error('→ 桥接还没跑过带这个功能的版本？重启一次桥接（node scripts/ops.mjs restart）后再看。');
  process.exit(1);
}

const bad = live.tiers.filter((t) => !t.selectable);

if (asJson) {
  console.log(JSON.stringify(live, null, 2));
} else {
  const stale = live.source === 'file' && live.ageMs > STALE_MS;
  const when = new Date(Number(live.at) || 0).toLocaleString();
  console.log(`来源=${live.source} 时间=${when}${stale ? `  ⚠️ 数据旧了 ${Math.round(live.ageMs / 1000)}s（桥接可能已停）` : ''}`);
  console.log(`合计 ${live.tiers.length} 档，不可选 ${bad.length} 档\n`);
  const rows = quiet ? bad : live.tiers;
  for (const t of rows) {
    const mark = t.selectable ? '✓' : '✗';
    const cap = t.providerLimit ? `${t.providerInUse}/${t.providerLimit}` : '不限';
    const why = t.selectable ? '' : `  ← ${String(t.reason || '').split('+').filter(Boolean).map((r) => REASON[r] || r).join(' + ')}`;
    console.log(`${mark} ${t.tier.padEnd(44)} 本档 ${t.inUse}/${t.limit}  账号 ${cap}${why}`);
  }
  if (quiet && bad.length === 0) console.log('（全部可选）');
}

process.exit(bad.length ? 2 : 0);
