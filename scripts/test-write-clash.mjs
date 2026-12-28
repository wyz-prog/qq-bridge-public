#!/usr/bin/env node
/**
 * 写入查重影子单测（2026-12-14 夜）
 * 钉四件事：
 *   ① 近似（0.444）+ 未到 dedupe 阈值 → 新增并记一条影子；
 *   ② 无关场景不记（影子不能拿任何新条都算一次）；
 *   ③ 同场景同做法走强化分支，不产生影子（否则每次印证都算一条"查重失败"）；
 *   ④ --check 有牙：关掉 dedupe 再写一条 0.875 相似的 → 新增落下 ≥0.7 样本，exit 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { addExperience } from '../src/experience/experience-lib.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { writeClashStats } from '../src/experience/experience-write-clash.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

const dirA = path.resolve('tmp', `clash-a-${Date.now()}`);
const dirB = path.resolve('tmp', `clash-b-${Date.now()}`);
for (const d of [dirA, dirB]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(path.join(d, 'experience'), { recursive: true }); }

const base = { outcome: 'good', evidence: '现场原话：又熬夜了还嘴硬', source: { kind: 'chat', ref: 'tmp', trust: 0.7 } };

// ① 近似场景（overlapScore 0.444，低于 dedupe 默认 0.7）
const r1 = addExperience(dirA, { scene: '他熬夜还嘴硬时怎么回', action: '先说早安别问成绩', ...base });
const r2 = addExperience(dirA, { scene: '他熬夜的时候怎么回话', action: '换个轻松的话题', ...base });
const sA = writeClashStats(dirA);
ok('近似新增产生了影子', r1.ok && r2.ok && !r2.deduped && sA.n === 1, JSON.stringify(sA));
ok('分桶落在 0.35~0.5', (sA.buckets['0.35~0.5'] || 0) === 1, JSON.stringify(sA.buckets));

// ② 无关场景不记
const r3 = addExperience(dirA, { scene: 'nasdaq 指数代码是多少', action: '报代码', ...base });
const sA2 = writeClashStats(dirA);
ok('无关场景不记影子', r3.ok && sA2.n === 1, `n=${sA2.n}`);

// ③ 同场景同做法走强化，不记
addExperience(dirA, { scene: '他熬夜还嘴硬时怎么回', action: '先说早安别问成绩', ...base });
const sA3 = writeClashStats(dirA);
ok('强化不出影子', sA3.n === 1, `n=${sA3.n}`);

// ④ --check 有牙：关 dedupe，写两条场景 0.875 相似、做法也几乎相同的 → 真绕过。
//    做法必须同样相似：写成另一套做法（"先问睡没睡"）会落进 12-18 新增的三道复核闸里的
//    「做法不同 → 设计内该新增」，那是放行分支，测不到"牙"。
const noDedup = { ...EXPERIENCE_DEFAULTS, dedupSimilarity: 0 };
addExperience(dirB, { scene: '他熬夜还嘴硬时怎么回', action: '先说早安别问成绩', ...base }, { ecfg: noDedup });
const r5 = addExperience(dirB, { scene: '他熬夜嘴硬时怎么回', action: '先说早安，别问成绩', ...base }, { ecfg: noDedup });
const sB = writeClashStats(dirB);
const audit = spawnSync(process.execPath, ['scripts/write-clash-audit.mjs', `--state=${dirB}`, '--check'], { encoding: 'utf8' });
ok('绕过 dedupe 的新增被记 ≥0.7', r5.ok && !r5.deduped && (sB.buckets['≥0.7'] || 0) >= 1, JSON.stringify(sB));
ok('--check 判红（exit 1）', audit.status === 1, `exit=${audit.status}`);

fs.rmSync(dirA, { recursive: true, force: true });
fs.rmSync(dirB, { recursive: true, force: true });
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
