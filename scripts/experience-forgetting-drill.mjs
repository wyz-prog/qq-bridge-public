// 遗忘层压测（2026-12-14 固化）：把"容量淘汰会不会误伤"变成一条可重复命令。
// 两个场景：
//   unit    —— 30 条合成条目（hit 与 importance 正交、scene 互不重叠），maxItems=15，
//              断言"排序严格单调、无错位"；scene 必须互不重叠，否则同族合并会把整库合成一条。
//   capacity—— 真实库沙盒副本（默认 maxItems 压到 live 的 60%，比真实 80% 触发线更狠），
//              报告淘汰/合并数、被淘汰与保留的 val 边界、高频项被淘汰时的质量分。
// 用法：node scripts/experience-forgetting-drill.mjs [--mode=unit|capacity|all] [--json]
//      [--shrink=0.6] [--state=state]
import fs from 'node:fs';
import path from 'node:path';
import { gcExperiences } from '../src/experience/experience-gc.js';
import { loadExperiences } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const arg = (k, d) => {
  const pre = `--${k}=`;
  const hit = process.argv.find((a) => a.startsWith(pre));
  return hit ? hit.slice(pre.length) : d;
};
const MODE = arg('mode', 'all');
const SHRINK = Math.max(0.2, Math.min(0.95, Number(arg('shrink', '0.6')) || 0.6));
const STATE = arg('state', 'state');
const AS_JSON = process.argv.includes('--json');
const MAX_ITEMS = Number(arg('maxItems', '15')) || 15;

const hitBoost = (i) => 1 + Math.min(2, Math.log10(1 + (Number(i.hitCount) || 0)) / 2);
const valOf = (i) => {
  const imp = Number.isFinite(Number(i.importance)) ? Number(i.importance) : 0;
  return imp * hitBoost(i);
};

function runUnit() {
  const SB = 'tmp/drill-unit';
  fs.rmSync(SB, { recursive: true, force: true });
  fs.mkdirSync(path.join(SB, 'experience'), { recursive: true });
  const at = Date.now();
  // 30 个互不重叠的单字词，scene 用同字重复——保证任意两条 bigram 不重叠，不触发同族合并
  const words = ['猫', '狗', '桥', '税', '梨', '鹰', '盐', '钟', '扇', '船', '井', '藤', '砖', '炉', '镜', '伞', '绳', '桶', '钉', '饼', '旗', '锁', '鞭', '雨', '雪', '浪', '岩', '枫', '鼓', '笛'];
  const items = [];
  for (let k = 0; k < words.length; k += 1) {
    const w = words[k];
    items.push({
      id: `t${String(k).padStart(2, '0')}`, scene: w.repeat(8), action: '', layer: 'candidate',
      conf: 0.6, hitCount: (k * 7) % 101, importance: 0.5 + ((k * 3) % 11) / 20,
      outcome: k % 2 ? 'good' : 'bad', evidence: (w + '证').repeat((k % 4) + 1),
      createdAt: at - ((k * 2) % 60) * 86400000, lastUsedAt: at - ((k * 5) % 60) * 86400000,
      source: 'self', tags: [w]
    });
  }
  fs.writeFileSync(path.join(SB, 'experience', 'policy.json'), JSON.stringify({ items, updatedAt: at }));
  const r = gcExperiences(SB, { ecfg: { ...EXPERIENCE_DEFAULTS, maxItems: MAX_ITEMS }, force: true, at });
  const archPath = path.join(SB, 'experience', 'archive.jsonl');
  const arch = fs.existsSync(archPath)
    ? fs.readFileSync(archPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const gone = arch.map((a) => a.item);
  const kept = items.filter((i) => !gone.some((g) => g.id === i.id));
  const bad = kept.length ? gone.filter((i) => valOf(i) > Math.min(...kept.map(valOf)) + 0.05) : [];
  const pass = r.evicted > 0 && bad.length === 0 && gone.every((g) => arch[0].reason !== 'merged-or-superseded-conflict');
  return {
    mode: 'unit', ok: r.ok, evicted: r.evicted, merged: r.merged,
    removed: gone.length, kept: kept.length,
    goneValRange: gone.length ? [Math.min(...gone.map(valOf)).toFixed(3), Math.max(...gone.map(valOf)).toFixed(3)] : [],
    keptMinVal: kept.length ? Math.min(...kept.map(valOf)).toFixed(3) : null,
    outOfOrder: bad.length, pass
  };
}

function runCapacity() {
  const REAL = path.join(STATE, 'experience');
  const SB = 'tmp/drill-capacity';
  const SB_EXP = path.join(SB, 'experience');
  fs.rmSync(SB, { recursive: true, force: true });
  fs.mkdirSync(SB_EXP, { recursive: true });
  const polSrc = path.join(REAL, 'policy.json');
  if (!fs.existsSync(polSrc)) return { mode: 'capacity', skipped: 'no-policy' };
  fs.copyFileSync(polSrc, path.join(SB_EXP, 'policy.json'));
  const items = JSON.parse(fs.readFileSync(polSrc, 'utf8')).items || [];
  const live = items.filter((i) => (i.layer || '') !== 'observe' && !i.noInject);
  if (!live.length) return { mode: 'capacity', skipped: 'no-live' };
  const maxItems = Math.max(5, Math.floor(live.length * SHRINK));
  const r = gcExperiences(SB, { ecfg: { ...EXPERIENCE_DEFAULTS, maxItems }, force: true });
  const archPath = path.join(SB_EXP, 'archive.jsonl');
  const arch = fs.existsSync(archPath)
    ? fs.readFileSync(archPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const gcGone = arch.filter((a) => a.reason === 'gc').map((a) => a.item);
  const after = loadExperiences(SB, EXPERIENCE_DEFAULTS).items;
  // 口径修正：只和"可注入 live 条目"比价值边界——observe 草稿本来就不参与淘汰，
  // 拿它的低分去当"保留最低"会误报错位（2026-12-14 首次跑就是这个问题）。
  const kept = items.filter((i) => (i.layer || '') !== 'observe' && !i.noInject && after.some((x) => x.id === i.id));
  const bad = kept.length ? gcGone.filter((i) => valOf(i) > Math.min(...kept.map(valOf)) + 0.05) : [];
  const hiHit = gcGone.filter((i) => (Number(i.hitCount) || 0) >= 10);
  return {
    mode: 'capacity', liveBefore: live.length, maxItems, evicted: r.evicted, merged: r.merged,
    gcRemoved: gcGone.length, kept: kept.length,
    goneValRange: gcGone.length ? [Math.min(...gcGone.map(valOf)).toFixed(3), Math.max(...gcGone.map(valOf)).toFixed(3)] : [],
    keptMinVal: kept.length ? Math.min(...kept.map(valOf)).toFixed(3) : null,
    outOfOrder: bad.length,
    hiHitEvicted: hiHit.length,
    hiHitLowQuality: hiHit.filter((i) => Number(i.importance) < 0.7).length,
    pass: bad.length === 0
  };
}

const results = [];
if (MODE === 'unit' || MODE === 'all') results.push(runUnit());
if (MODE === 'capacity' || MODE === 'all') results.push(runCapacity());

if (AS_JSON) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) {
    if (r.skipped) { console.log(`[${r.mode}] 跳过：${r.skipped}`); continue; }
    console.log(`[${r.mode}] ${r.pass ? 'PASS' : 'FAIL'}  evicted=${r.evicted} merged=${r.merged} removed=${r.removed ?? r.gcRemoved} kept=${r.kept}`);
    if (r.goneValRange?.length) console.log(`  删除 val ${r.goneValRange[0]}~${r.goneValRange[1]} ｜ 保留最低 val ${r.keptMinVal} ｜ 排序错位 ${r.outOfOrder}`);
    if (r.mode === 'capacity') console.log(`  hit>=10 被淘汰 ${r.hiHitEvicted} 条（其中低质量 imp<0.7：${r.hiHitLowQuality}）`);
  }
}
process.exit(results.every((r) => r.skipped || r.pass) ? 0 : 1);
