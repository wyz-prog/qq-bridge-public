// 自有时间线影子报告：node scripts/plan-shadow-report.mjs [--days=3]
// 只读 state/autonomous/plan-shadow.jsonl，出「如果 until 真接管，能省多少唤醒」+「她到底拖不拖」。
//
// 2026-12-14：overrun 拆 fresh（超点 <=10 分，账还有效、她真在忙）和 stale（超点更久 = 账没结）。
// 判据线与 attention-lib 的 10 分钟失效线同源，不另定。
// 教训：第一次定成 240 分钟，报出"真拖 431 次"，其实 435 次是 9 个动作做完后 focus 挂着没被覆盖。
import fs from 'node:fs';
import path from 'node:path';
import { summarize } from '../src/plan/plan-shadow.js';

const arg = process.argv.find((a) => a.startsWith('--days='));
const days = arg ? Math.max(1, Number(arg.split('=')[1]) || 3) : 3;
// 2026-12-14：--late-only 只统计带 lateMin 的新代码样本（自动结账上线后），
// 用来判断"账没结"是否真的收口；不带这个开关时新旧混算，老陈账会一直挂在报告里。
const lateOnly = process.argv.includes('--late-only');
const root = path.resolve(import.meta.dirname, '..');
const file = path.join(root, 'state', 'autonomous', 'plan-shadow.jsonl');

if (!fs.existsSync(file)) {
  console.log('还没有影子记录（' + file + '）。桥接跑过几轮之后再来看。');
  process.exit(0);
}

let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')); } catch { cfg = {}; }

const since = Date.now() - days * 864e5;
let rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((r) => r && r.at >= since);
if (lateOnly) rows = rows.filter((r) => Number.isFinite(r.lateMin));
const s = summarize(rows, cfg);

// 2026-12-14：账没结必须按「有没有 lateMin」切成新老两段。
// 自动结账 12-14 16:55 上线，新记录都带 lateMin，老记录只能靠 -leftMin 兜底判 stale；
// 混算的话 --days=3 每天都会把同一批历史陈账报成现状，收口判据永远看不出变化。
const staleSplit = (() => {
  const c = (cfg && cfg.socialV2 && cfg.socialV2.planShadow) || {};
  const thr = Number(c.staleAfterOverrunMin) > 0
    ? Number(c.staleAfterOverrunMin)
    : (Number(c.staleFocusMin) > 0 ? Number(c.staleFocusMin) : 10);
  const lateOf = (e) => (Number.isFinite(Number(e.lateMin))
    ? Number(e.lateMin)
    : (Number.isFinite(Number(e.leftMin)) ? -Number(e.leftMin) : null));
  const stale = rows.filter((e) => e.state === 'overrun' && lateOf(e) !== null && lateOf(e) > thr);
  return {
    thr,
    legacy: stale.filter((e) => !Number.isFinite(Number(e.lateMin))).length,
    fresh: stale.filter((e) => Number.isFinite(Number(e.lateMin))).length,
    hasLate: rows.filter((e) => Number.isFinite(Number(e.lateMin))).length
  };
})();

const pct = (x) => (x * 100).toFixed(1) + '%';
console.log(`近 ${days} 天影子样本：${s.total} 次唤醒（自主类 ${s.selfWakes} 次 / 其余 ${s.socialWakes} 次）${lateOnly ? '  [只算新代码样本]' : ''}`);
console.log('─'.repeat(56));
console.log('  状态分布    ' + Object.entries(s.byState).map(([k, v]) => `${k}=${v}`).join('  '));
console.log('  动作未到终点就被叫（inside）    ' + s.inside + ' 次，其中自主类 ' + s.selfInside + ' 次');
console.log('  她在忙时被叫（inside + 超点<=10）  ' + s.busyWakes + ' 次（占全体 ' + pct(s.busyWakes / Math.max(1, s.total)) + '）');
console.log('  账没结（超点>' + staleSplit.thr + '，裁决侧早不认）  ' + s.staleWakes + ' 次 —— 旧记录 ' + staleSplit.legacy + ' / 新代码后 ' + staleSplit.fresh);
console.log('  带 lateMin 的新样本             ' + staleSplit.hasLate + ' 条（' + pct(staleSplit.hasLate / Math.max(1, s.total)) + '）');
console.log('  若 until 接管可省的唤醒          ' + s.skippable + ' 次，占自主类 ' + pct(s.saveRate));
console.log('─'.repeat(56));

// 按 reason 列自主类明细：0 的时候要能看出「是没样本」还是「名单没算」
const selfRows = Object.entries(s.byReason).filter(([, v]) => v.self).sort((a, b) => b[1].total - a[1].total);
if (selfRows.length) {
  console.log('自主类按原因：' + selfRows.map(([k, v]) => `${k}=${v.total}(inside ${v.inside}/拖 ${v.overrunFresh}/陈 ${v.overrunStale})`).join('  '));
} else {
  console.log('自主类按原因：（没有任何一条自主类唤醒）');
}

console.log('─'.repeat(56));
if (!rows.length) console.log('样本为 0：先确认桥接已加载本次代码（plan-shadow.jsonl 是否在增长）。');
else if (s.total < 20) console.log('样本偏少（<20），再攒两天更稳。');
else if (s.selfInside === 0) {
  console.log('结论倾向：不做 until —— 自主类唤醒从没在动作中途叫过她，接管省不到东西。');
  if (staleSplit.legacy > 0 && staleSplit.fresh === 0) {
    console.log(`账没结已收口：${staleSplit.legacy} 次陈账都在自动结账上线前，新代码后（带 lateMin）0 次。`);
  } else if (staleSplit.fresh > 0) {
    console.log(`账没结还没收口：新代码后仍有 ${staleSplit.fresh} 次超点>${staleSplit.thr} 分钟没结账，要看自动结账为什么漏。`);
  }
  console.log(`主线：她在忙时被叫 ${s.busyWakes} 次，靠 nudge 收尾。`);
} else if (s.saveRate >= 0.3) console.log('结论倾向：可以试真接管 —— 自主类唤醒里有三成以上是"她本来还在做事"时被叫起来的。');
else if (s.saveRate < 0.1) console.log('结论倾向：先不做 until 接管 —— 打断比例很低，收益撑不起调度复杂度；改做「提前停下 nudge」更值。');
else console.log('结论倾向：收益中等，建议只对 30 分钟以上的动作启用 until，短动作不动。');
