#!/usr/bin/env node
/**
 * 归档再激活影子（2026-12-14 夜，ADR-0075 探路）
 *
 * 问题：归档条目（过期 / 合并 / 配额回收）现在能查，但查回来就到头了——召回永远看不见。
 * 遗忘这一维缺的就是「回到热区」这条路。
 *
 * 这里先用真实数据量一件事：拿最近的原句库里对方说过的话当查询，去归档里撞，
 * 看「有多少条冷层经验其实还在被提」。默认只算不写（dryRun），确认比例后再决定接不接自动复活。
 *
 * 用法：node scripts/revive-shadow.mjs [--n=30] [--state=state] [--json] [--apply] [--min=0.15]
 * --apply 才真复活（进 candidate、weight 0.4），每次落 revival.jsonl。
 * --min 是复活门槛（默认 0.15，与内核同值）：2026-12-23 加，为了能只放高分那条——
 *   影子读数最高分只有 0.33~0.5，全量放会把一堆"半像"的冷条塞回注入面。默认值不变。
 */
import path from 'node:path';
import { loadEpisodes } from './memory-episode-store.mjs';
import { reviveFromArchive, revivalStats } from '../src/experience/experience-revive.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const stateDir = path.resolve(ROOT, flag('state', 'state'));
const N = Math.max(5, Number(flag('n', 30)) || 30);
const MIN = Number(flag('min', 0.15));
const MIN_SCORE = Number.isFinite(MIN) && MIN > 0 ? MIN : 0.15;
const asJson = argv.includes('--json');
const apply = argv.includes('--apply');

let queries = [];
try {
  const list = loadEpisodes(path.join(stateDir, 'experience'));
  const pieces = [];
  for (const e of (Array.isArray(list) ? list : []).slice(-N)) {
    const sub = Array.isArray(e.sentences) ? e.sentences : [];
    for (const x of sub) { const s = String(x || '').trim(); if (s.length >= 4) pieces.push(s); }
    if (!sub.length) { const s = String(e.text || '').trim(); if (s.length >= 4) pieces.push(s); }
  }
  queries = pieces.slice(-N);
} catch { queries = []; }

if (!queries.length) {
  console.log('归档再激活影子：没有可用查询（episode 库为空或读不到），本轮不测');
  if (asJson) console.log(JSON.stringify({ queries: 0, hit: 0, revivable: 0 }));
  process.exit(0);
}

let hitQ = 0;
let skipDup = 0;
const ids = new Set();
let maxScore = 0;
for (const q of queries) {
  const r = reviveFromArchive(stateDir, q, { ecfg: EXPERIENCE_DEFAULTS, k: 3, minScore: MIN_SCORE, dryRun: !apply });
  if (r.matched > 0) hitQ += 1;
  skipDup += Number(r.skippedDup) || 0;
  for (const v of r.revived) { ids.add(v.id); if (v.score > maxScore) maxScore = v.score; }
}

const s = revivalStats(stateDir);
const out = { queries: queries.length, hit: hitQ, hitRate: Number((hitQ / queries.length).toFixed(3)), revivable: ids.size, skippedDup: skipDup, maxScore: Number(maxScore.toFixed(3)), applied: apply, ledger: s };

if (asJson) console.log(JSON.stringify(out));
else {
  console.log(`归档再激活${apply ? '' : '影子'}：查询 ${out.queries} 条（取最近原句）· 命中 ${out.hit}（${(out.hitRate * 100).toFixed(1)}%）· ${apply ? '已复活' : '可复活'}条目 ${out.revivable} 条 · 最高分 ${out.maxScore}${skipDup ? ` · 近重复跳过 ${skipDup} 条` : ''}`);
  console.log(`  ${apply ? '复活账本' : '账本'}：累计 ${s.n} 次 / ${s.items} 条${s.n ? ` · 最高 ${s.maxScore}` : ''}`);
  if (!apply) console.log('  口径：这次只算不写。确认比例后再用 --apply 真复活。');
}
