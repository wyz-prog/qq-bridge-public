#!/usr/bin/env node
/**
 * 压力消融实验（只读，2026-12-14，参社区 ZenBrain「cooperative masking」启示）
 *
 * 为什么做：ZenBrain 的消融实验发现——轻载下 15 项机制里 14 项看起来"没差别"，
 * 把 decay 调到 0.25/天、跑 60 天后，9 项立刻变关键（最多 -93.7%）。
 * 意思是：在"库还新"的稳态下给机制打 4.5/5，很可能高估。要检验分数真实性，
 * 得把时间推到未来，看这套衰减/时效机制还撑不撑得住。
 *
 * 做法：复制真库到临时目录，把所有条目的时间戳统一往前推 N 天（模拟"库放了 N 天没动"），
 * 再跑同一套拒答基准（正例命中 / 对抗拒答），对比基线。只读，不写真库。
 *
 * 用法：
 *   node scripts/memory-stress-ablation.mjs                    # 默认 0/90/180/365 天
 *   node scripts/memory-stress-ablation.mjs --drifts=0,180     # 指定档位
 *   node scripts/memory-stress-ablation.mjs --sample=40 --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const asJson = argv.includes('--json');
const sample = Math.max(5, Number(flag('sample', 30)) || 30);
const drifts = (flag('drifts', '0,90,180,365')).split(',').map((x) => Math.max(0, Number(x) || 0));

const SRC = path.join(ROOT, 'state');
const benchScript = path.join(HERE, 'memory-abs-bench.mjs');
const TIME_KEYS = ['createdAt', 'lastUsedAt', 'touchedAt', 'validAt', 'updatedAt', 'invalidAt', 'expiredAt'];

const shift = (v, days) => {
  if (v === null || v === undefined) return v;
  const ms = days * 86400000;
  if (typeof v === 'number' && Number.isFinite(v)) return v - ms;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    if (Number.isNaN(t)) return v;
    const iso = v.length <= 10 ? new Date(t - ms).toISOString().slice(0, 10) : new Date(t - ms).toISOString();
    return iso;
  }
  return v;
};

const runOne = (days) => {
  const tmp = path.join(ROOT, 'tmp', `stress-${days}d`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'experience'), { recursive: true });
  for (const f of ['policy.json', 'vectors.json']) {
    const src = path.join(SRC, 'experience', f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, 'experience', f));
  }
  if (days > 0) {
    const p = path.join(tmp, 'experience', 'policy.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (const it of j.items || []) for (const k of TIME_KEYS) if (it[k] !== undefined) it[k] = shift(it[k], days);
    fs.writeFileSync(p, JSON.stringify(j), 'utf8');
  }
  const r = spawnSync(process.execPath, [benchScript, `--state=${tmp}`, `--sample=${sample}`, '--json'], { encoding: 'utf8', timeout: 120000 });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
};

const rows = [];
for (const d of drifts) {
  const o = runOne(d);
  rows.push({
    driftDays: d,
    live: o?.library?.live ?? null,
    pos: o ? `${o.positive.hit}/${o.positive.n}` : 'n/a',
    posRate: o?.positive?.hitRate ?? null,
    adv: o ? `${o.adversarial.abstained}/${o.adversarial.n}` : 'n/a',
    advRate: o?.adversarial?.abstainRate ?? null
  });
}

if (asJson) {
  console.log(JSON.stringify({ at: new Date().toISOString(), sample, rows }));
} else {
  console.log(`压力消融（时间漂移 · 纯字面通道 · 每档 ${sample} 正例）`);
  for (const r of rows) {
    const pp = r.posRate === null ? '—' : (r.posRate * 100).toFixed(1) + '%';
    const ap = r.advRate === null ? '—' : (r.advRate * 100).toFixed(1) + '%';
    console.log(`  漂移 ${String(r.driftDays).padStart(3)} 天 · 正例命中 ${r.pos}（${pp}）· 对抗拒答 ${r.adv}（${ap}）`);
  }
  const base = rows.find((r) => r.driftDays === 0);
  const worst = rows.reduce((a, b) => ((a.posRate ?? 0) <= (b.posRate ?? 0) ? a : b), rows[0]);
  if (base && worst && base.posRate !== null && worst.posRate !== null && worst.driftDays > 0) {
    const drop = (base.posRate - worst.posRate) * 100;
    console.log(`  结论：最差档（${worst.driftDays} 天）正例命中比基线掉 ${drop.toFixed(1)}pp${drop > 5 ? ' —— 说明时效/衰减机制在长周期下会伤召回，分数需下修' : ' —— 衰减地板没压垮召回，机制在长周期下仍稳'}`);
  }
}
