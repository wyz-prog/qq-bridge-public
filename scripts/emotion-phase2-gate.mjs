#!/usr/bin/env node
/**
 * 情绪第二阶段启动判据。
 *
 * 只读 state/emotion-semantic-shadow.jsonl，不写任何状态、不改配置。
 * 统计窗口从 2026-12-11 00:00 (+08) 起——那是 sampleEvery=3 + directed 全判
 * 真正生效的时刻，之前的行是旧口径，不能算进样本。
 *
 * 用法：node scripts/emotion-phase2-gate.mjs
 * 退出码：0 = 四条判据全过（可以启动第二阶段）；1 = 未达标
 */
import fs from 'node:fs';
import path from 'node:path';

const START_MS = Date.parse('2026-12-11T00:00:00+08:00');
// 2026-12-11 22:05：独立判定换成「先判指向性 + expectation 只写预期」的新提示词，
// 之前的行是旧判定产出的（「没往心里去」当默认答案），拿它们凑 400 条等于自己骗自己。
// 所以 22:05 之前的行只做对照，不进任何一条判据。
const FIX_MS = Date.parse('2026-12-11T22:05:00+08:00');
const TARGET = { independent: 400, people: 8, peakDays: 3, agree: 0.75 };
const PEAK_MIN_ROWS = 120;
const SHADOW = path.resolve('state/emotion-semantic-shadow.jsonl');
const REVIEW = path.resolve('state/emotion-phase2-review.json');

const toMs = (v) => (typeof v === 'number' ? v : Date.parse(String(v || '')));
const dayOf = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

function readRows() {
  if (!fs.existsSync(SHADOW)) return [];
  return fs
    .readFileSync(SHADOW, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .filter((r) => Number.isFinite(toMs(r.at)) && toMs(r.at) >= START_MS);
}

function readReview() {
  if (!fs.existsSync(REVIEW)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(REVIEW, 'utf8'));
    const total = Number(j.total) || 0;
    const agreed = Number(j.agreed) || 0;
    if (!total) return null;
    return { total, agreed, rate: agreed / total, at: j.at || '' };
  } catch {
    return null;
  }
}

const rows = readRows();
const legacy = rows.filter((r) => toMs(r.at) < FIX_MS);
const clean = rows.filter((r) => toMs(r.at) >= FIX_MS);
const perDay = new Map();
const perPerson = new Map();
let independent = 0;
for (const r of clean) {
  const d = dayOf(toMs(r.at));
  perDay.set(d, (perDay.get(d) || 0) + 1);
  if (r.sender) perPerson.set(r.sender, (perPerson.get(r.sender) || 0) + 1);
  if (r.mode === 'independent') independent += 1;
}
const peakDays = [...perDay.values()].filter((n) => n >= PEAK_MIN_ROWS).length;
const people = [...perPerson.values()].filter((n) => n >= 5).length;

const days = [...perDay.keys()].sort();
const _firstDay = days[0] || '2026-12-11'; // 保留作口径说明，暂未参与计算
// 新口径第一天不足 24 小时，按实际经过时长折算日均会严重高估（凌晨群里最活跃）。
// 这里用保守值 80 条/天做估算，只用来给"还需要几天"一个量级，不当作预测。
const CONSERVATIVE_PER_DAY = 80;

const review = readReview();
// 抽检若在改判定之前做的，代表的是旧判定的水平，不能当这次的通行证。
const reviewAt = review ? Date.parse(String(review.at || '')) : NaN;
const reviewStale = review && Number.isFinite(reviewAt) && reviewAt < FIX_MS;
const checks = [
  { name: '独立判定条数', now: independent, target: `>=${TARGET.independent}`, ok: independent >= TARGET.independent },
  { name: '群内≥5条的人数', now: people, target: `>=${TARGET.people}`, ok: people >= TARGET.people },
  { name: '情绪峰值日', now: peakDays, target: `>=${TARGET.peakDays}`, ok: peakDays >= TARGET.peakDays },
  {
    name: '抽检一致率',
    now: reviewStale
      ? `${(review.rate * 100).toFixed(1)}% (${review.agreed}/${review.total})·改判定前的旧分，不算`
      : review ? `${(review.rate * 100).toFixed(1)}% (${review.agreed}/${review.total})` : '未评',
    target: `>=${(TARGET.agree * 100).toFixed(0)}%`,
    ok: review && !reviewStale ? review.rate >= TARGET.agree : false
  }
];

console.log(`情绪第二阶段启动判据｜新判定（${new Date(FIX_MS + 8 * 3600e3).toISOString().slice(5, 16).replace('T', ' ')} 起）${clean.length} 行｜旧判定 ${legacy.length} 行只作对照`);
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'WAIT'}  ${c.name}: ${c.now}  目标 ${c.target}`);
}
const daily = [...perDay.entries()].sort();
console.log(`每日分布: ${daily.map(([d, n]) => `${d.slice(5)}=${n}`).join('  ') || '无'}`);

const okAll = checks.every((c) => c.ok);
if (!okAll) {
  const gap = TARGET.independent - independent;
  if (gap > 0) {
    const needDays = Math.ceil(gap / CONSERVATIVE_PER_DAY);
    console.log(`按保守 80 条/天估，还差约 ${needDays} 天（${gap} 条）`);
  }
  if (!review) console.log('抽检未做：要跑第二阶段前，先按 REMP 四维抽 20 条打分，结果写 state/emotion-phase2-review.json {"total":20,"agreed":N}');
  console.log('NOT_READY');
  process.exit(1);
}
console.log('READY');