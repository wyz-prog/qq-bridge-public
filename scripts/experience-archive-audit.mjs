import fs from 'fs';
const p = 'state/experience/archive.jsonl';
const rows = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const byReason = {};
const byLayer = {};
let hit0 = 0, hit12 = 0, hit3 = 0, risky = 0;
const riskSamples = [];
for (const r of rows) {
  const it = r.item || {};
  byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  byLayer[it.layer] = (byLayer[it.layer] || 0) + 1;
  const h = Number(it.hitCount) || 0;
  if (h === 0) hit0 += 1; else if (h < 3) hit12 += 1; else hit3 += 1;
  // 误忘风险：被"过期/容量/冲突"清掉，但已经被人用过 >=2 次
  if (/expired|capacity|conflict|superseded/i.test(String(r.reason)) && h >= 2) {
    risky += 1;
    if (riskSamples.length < 5) riskSamples.push({ reason: r.reason, hit: h, layer: it.layer, scene: String(it.scene || '').slice(0, 40) });
  }
}
console.log(`归档总数 ${rows.length}`);
console.log(`原因分布 ${JSON.stringify(byReason)}`);
console.log(`层级分布 ${JSON.stringify(byLayer)}`);
console.log(`hitCount 分布 0=${hit0} 1-2=${hit12} >=3=${hit3}`);
console.log(`误忘风险（过期/容量/冲突 且 hit>=2）：${risky}`);
for (const s of riskSamples) console.log(`  - ${s.reason} hit=${s.hit} [${s.layer}] ${s.scene}`);
