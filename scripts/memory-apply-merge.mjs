// 把影子档的 2 条组写成 familyKey，交给官方 promoteExperiences 晋升（不删条目、不绕过层管理）。
// --dry 在隔离副本上预演；不带参数则对真库执行。familyKey 可删，完全可回退。
import fs from 'node:fs';
import path from 'node:path';
import { resolveExperienceConfig } from '../src/experience/experience-core.js';
import { promoteExperiences } from '../src/experience/experience-gc.js';

const DRY = process.argv.includes('--dry');
const ROOT = process.cwd();
const shadow = JSON.parse(fs.readFileSync(path.join(ROOT, 'state/experience/merge-shadow.json'), 'utf8'));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const ecfg = resolveExperienceConfig(cfg);
const groups = shadow.items.filter((g) => g.size === 2);
const bigGroups = shadow.items.filter((g) => g.size >= 3);

// --strict：3 条以上的组逐对过 LLM，全通过才合并（抽查发现大组会带边缘成员）。
async function verifyBigGroup(stateDir, ids) {
  const { bailianChat, extractJsonObject } = await import('../src/bailian-api.js');
  const pol = JSON.parse(fs.readFileSync(path.join(stateDir, 'experience', 'policy.json'), 'utf8'));
  const m = new Map(pol.items.map((i) => [i.id, i]));
  const cut = (s, n) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
  const SYSTEM = '你是经验归并审核员。判断两条经验是否属于同一族。同族 = 描述同一类处境，且应对属于同一种策略；合并成一条更概括的经验后不会丢掉任何一方的关键信息。只返回 JSON。';
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const A = m.get(ids[i]), B = m.get(ids[j]);
      if (!A || !B) return false;
      const prompt = `A. 处境:${cut(A.scene, 90)} / 应对:${cut(A.action, 70)}\nB. 处境:${cut(B.scene, 90)} / 应对:${cut(B.action, 70)}\n\n只返回 JSON：{"same":true 或 false,"why":"12字内"}`;
      let same = null;
      for (let t = 0; t < 2 && same === null; t++) {
        let res = null;
        try { res = await bailianChat({ system: SYSTEM, prompt, maxTokens: 120, temperature: 0, timeoutMs: 30000 }); } catch { res = null; }
        const obj = res ? extractJsonObject(res.text) : null;
        if (obj && typeof obj.same === 'boolean') same = obj.same;
      }
      if (same !== true) return false;
    }
  }
  return true;
}

let stateDir = path.join(ROOT, 'state');
if (DRY) {
  stateDir = path.join('D:', 'agent-data', 'tmp-merge-probe');
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'state'), stateDir, { recursive: true });
  // 副本里去掉向量缓存这类大而无用的
  fs.rmSync(path.join(stateDir, 'experience', 'vectors-query.json'), { force: true });
}

const polPath = path.join(stateDir, 'experience', 'policy.json');
const pol = JSON.parse(fs.readFileSync(polPath, 'utf8'));
const before = { total: pol.items.length };
for (const l of ['strategy', 'candidate', 'observe']) before[l] = pol.items.filter((i) => (i.layer || 'strategy') === l).length;

const STRICT = process.argv.includes('--strict');
let tagged = 0;
const seen = new Set();
const existIds = new Set(pol.items.map((i) => i.id));
for (const g of groups) {
  const key = `fam-${g.ids[0].slice(0, 6)}`;
  for (const id of g.ids) {
    if (seen.has(id)) continue;
    const it = pol.items.find((x) => x.id === id);
    if (it) { it.familyKey = key; seen.add(id); tagged++; }
  }
}
if (STRICT) {
  let passed = 0, rejected = 0;
  for (const g of bigGroups) {
    const ids = g.ids.filter((id) => existIds.has(id));
    if (ids.length < 2) continue;
    const ok = await verifyBigGroup(stateDir, ids);
    if (!ok) { rejected++; console.log(`  组 ${g.size} 条未通过复核，跳过`); continue; }
    const key = `famB-${ids[0].slice(0, 6)}`;
    for (const id of ids) { const it = pol.items.find((x) => x.id === id); if (it) { it.familyKey = key; if (!seen.has(id)) { seen.add(id); tagged++; } } }
    passed++;
  }
  console.log(`大组复核：通过 ${passed} / 拒绝 ${rejected}`);
}
fs.writeFileSync(polPath, JSON.stringify(pol, null, 1), 'utf8');

const r = promoteExperiences(stateDir, { ecfg });
const after = JSON.parse(fs.readFileSync(polPath, 'utf8'));
const stat = { total: after.items.length };
for (const l of ['strategy', 'candidate', 'observe']) stat[l] = after.items.filter((i) => (i.layer || 'strategy') === l).length;

console.log(`${DRY ? '[预演]' : '[真库]'} 打族键 ${tagged} 条（${groups.length} 组）`);
console.log(`promote: ${JSON.stringify({ ok: r.ok, promoted: r.promoted, toStrategy: r.toStrategy, mergedObserve: r.mergedObserve, expired: r.expired })}`);
console.log(`分层 before 总${before.total} 策略${before.strategy}/候选${before.candidate}/草稿${before.observe}`);
console.log(`分层 after  总${stat.total} 策略${stat.strategy}/候选${stat.candidate}/草稿${stat.observe}`);
if (DRY) console.log(`副本留在 ${stateDir}，确认后可删`);
