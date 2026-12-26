// 记忆区体检（2026-10-30）：库长到多大、每轮注进去多少、有没有顶到预算。
//
// 用法：node scripts/memory-watch.mjs [--limit 30] [--json]
//
// 背景：老大要求"允许她自主扩大记忆区，但别注入过量"。容量她自己调（qq_learn_capacity），
// 注入预算写死在 config 里——所以这里要能一眼看出两件事：
//   · 库是不是在长（items / maxItems）
//   · 注入是不是在失控（peakTotalChars 逼近 budget、overBudget 有没有出现）
// 只读，不改任何东西。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveExperienceConfig, loadExperiences, effectiveMaxItems, loadCapacity, readInjectStats } from '../src/experience/experience-lib.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const STATE_DIR = path.join(ROOT, 'state');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const limitArg = argv.indexOf('--limit');
const limit = limitArg >= 0 ? Math.max(1, Number(argv[limitArg + 1]) || 30) : 30;

let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { /* 缺 config 也能看统计 */ }
const ecfg = resolveExperienceConfig(cfg);
const store = loadExperiences(STATE_DIR, ecfg);
const capacity = {
  items: store.items.length,
  maxItems: effectiveMaxItems(STATE_DIR, ecfg),
  configMaxItems: Number(ecfg.maxItems) || 0,
  hardCap: ecfg.maxItemsHardCap,
  floor: ecfg.minItemsFloor,
  adjustedByHer: loadCapacity(STATE_DIR).maxItems > 0,
  adjustedAt: loadCapacity(STATE_DIR).updatedAt || 0,
  adjustedNote: loadCapacity(STATE_DIR).note || ''
};
const stats = readInjectStats(STATE_DIR, { limit });

// 权重分布：太低说明她在疯狂写没人用的东西，太高说明样本太少。
const weights = store.items.map((i) => Number(i.weight) || 0);
const avgWeight = weights.length ? Number((weights.reduce((a, b) => a + b, 0) / weights.length).toFixed(2)) : 0;
const weak = weights.filter((w) => w < 0.3).length;

const budget = Number(ecfg.memoryInjectBudgetChars) || 0;
const usage = budget > 0 ? Number(((stats.peakTotalChars || 0) / budget * 100).toFixed(1)) : 0;

const verdict = (() => {
  if (!stats.count) return { level: 'idle', text: '还没有注入记录（她这段时间可能没被唤醒）' };
  if (stats.overBudget > 0) return { level: 'alert', text: `有 ${stats.overBudget} 轮记忆区超预算——经验已按剩余额度压过，事实记忆未裁；连续出现说明预算该调，或者事实记忆在膨胀` };
  if (usage >= 85) return { level: 'watch', text: `峰值已用掉预算的 ${usage}%——快顶了，留意事实记忆那侧是不是在变长` };
  if (stats.squeezed > 0) return { level: 'ok', text: '经验偶有裁剪（正常，说明召回多于注入额度），总量安全' };
  return { level: 'ok', text: '注入量健康，长期低于预算' };
})();

if (asJson) {
  console.log(JSON.stringify({ capacity, inject: { ...stats, rows: stats.rows.slice(-limit) }, budget, usagePercent: usage, avgWeight, weak, verdict }, null, 2));
  process.exit(0);
}

console.log('\n=== 记忆区（经验层）===');
console.log(`  条目        ${capacity.items} / ${capacity.maxItems}（config ${capacity.configMaxItems}，硬顶 ${capacity.hardCap}，地板 ${capacity.floor}）`);
console.log(`  她调过容量  ${capacity.adjustedByHer ? `是 → ${capacity.maxItems} 条${capacity.adjustedNote ? `（${capacity.adjustedNote}）` : ''}` : '否'}`);
console.log(`  平均权重    ${avgWeight}${weak ? `（${weak} 条低于 0.3，快淡出了）` : ''}`);
console.log(`  占用率      ${capacity.maxItems ? Number((capacity.items / capacity.maxItems * 100).toFixed(1)) : 0}%`);

console.log('\n=== 注入（近 ' + stats.count + ' 轮）===');
console.log(`  单块上限    ${ecfg.injectMaxChars} 字 × 最多 ${ecfg.injectTopN} 条`);
console.log(`  记忆区预算  ${budget} 字（经验 + 最近的我 + 事实记忆）`);
console.log(`  经验       平均 ${stats.avgExpChars} / 峰值 ${stats.peakExpChars} 字`);
console.log(`  记忆+人格  平均 ${stats.avgMemChars} / 峰值 ${stats.peakMemChars} 字`);
console.log(`  合计       平均 ${stats.avgTotalChars} / 峰值 ${stats.peakTotalChars} 字（占预算 ${usage}%）`);
console.log(`  被压 ${stats.squeezed} 轮 / 超预算 ${stats.overBudget} 轮`);
console.log(`  自省提示 ${stats.nudge} 次 / 共 ${stats.count} 轮`);

if (stats.rows.length) {
  console.log('\n=== 最近几轮 ===');
  const fmt = (ts) => {
    const d = new Date(Number(ts) || 0);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('zh-CN', { hour12: false });
  };
  for (const r of stats.rows.slice(-8)) {
    const flag = r.overBudget ? ' ❗超预算' : r.squeezed ? ' ·被压' : '';
    console.log(`  ${fmt(r.at)}  ${String(r.key ?? '').slice(0, 22).padEnd(22)} 经验 ${String(r.expChars ?? 0).padStart(4)}（${r.expKept ?? 0}/${r.expHits ?? 0} 条） 记忆 ${String(r.memChars ?? 0).padStart(4)} 合计 ${String(r.totalChars ?? 0).padStart(4)}${flag}`);
  }
}

console.log(`\n结论：${verdict.text}\n`);
