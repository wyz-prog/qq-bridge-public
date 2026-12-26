#!/usr/bin/env node
// 交叉验证接进写入热路径（ADR-0044）：同一做法被另一个来源再印证一次，来源信任才抬。
//
// 为什么单独测这一条：算法本身在 test-experience-corroboration.mjs 里测过；
// 这里要证的是「它真的接在 addExperience 的强化分支上」，而不是躺在模块里没人调用。
// 反例同样重要：同一个 host 换个页面再写一遍，trust 必须纹丝不动。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadExperiences } from '../src/experience/experience-store.js';
import { addExperience, EXPERIENCE_DEFAULTS } from '../src/experience/experience-lib.js';

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-corr-'));
const findOne = (dir) => loadExperiences(dir, EXPERIENCE_DEFAULTS).items.filter((i) => i.scene === '部署脚本跑完但群里没人确认');

try {
  // ① 第一条：web 来源，trust 0.6
  addExperience(base, {
    scene: '部署脚本跑完但群里没人确认',
    action: '先自己看一眼日志再回，别把不确定性丢给别人',
    source: { kind: 'web', ref: 'https://blog.a.example.com/deploy', trust: 0.6 },
    layer: 'strategy'
  });
  let got = findOne(base);
  ok(got.length === 1 && got[0].source.trust === 0.6, '第一条落库，trust 0.60', JSON.stringify(got.map((i) => i.source)));

  // ② 同一个 host 换页面再写：同一张嘴说第二遍，不动 trust
  addExperience(base, {
    scene: '部署脚本跑完但群里没人确认',
    action: '先自己看一眼日志再回，别把不确定性丢给别人',
    source: { kind: 'web', ref: 'https://blog.a.example.com/deploy-2', trust: 0.6 },
    layer: 'strategy'
  });
  got = findOne(base);
  ok(got.length === 1 && got[0].source.trust === 0.6, '同 host 二次印证：trust 仍 0.60', JSON.stringify(got.map((i) => i.source)));
  ok(got[0].reinforcedCount === 1, '但 reinforcedCount 照常 +1（印证发生了，只是不算独立来源）');

  // ③ 另一个来源（chat）也这么说：抬到 0.70
  addExperience(base, {
    scene: '部署脚本跑完但群里没人确认',
    action: '先自己看一眼日志再回，别把不确定性丢给别人',
    source: { kind: 'chat', ref: 'https://chat.b.example.com/thread/9', trust: 0.7 },
    layer: 'strategy'
  });
  got = findOne(base);
  ok(got.length === 1 && got[0].source.trust === 0.7, '跨来源印证：0.60 → 0.70', JSON.stringify(got.map((i) => i.source)));

  // ④ 再来两个不同来源：继续抬，但封顶 0.85
  addExperience(base, {
    scene: '部署脚本跑完但群里没人确认',
    action: '先自己看一眼日志再回，别把不确定性丢给别人',
    source: { kind: 'doc', ref: 'https://docs.c.example.com/runbook', trust: 0.7 },
    layer: 'strategy'
  });
  addExperience(base, {
    scene: '部署脚本跑完但群里没人确认',
    action: '先自己看一眼日志再回，别把不确定性丢给别人',
    source: { kind: 'msg', ref: 'https://m.d.example.com/1', trust: 0.7 },
    layer: 'strategy'
  });
  got = findOne(base);
  ok(got[0].source.trust === 0.85, '多来源继续抬，封顶 0.85', JSON.stringify(got.map((i) => i.source)));

  // ⑤ 信任抬升必须留痕
  const logPath = path.join(base, 'experience', 'trust-review.jsonl');
  const rows = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const corr = rows.filter((r) => r.action === 'corroborate');
  ok(corr.length >= 2, '每次抬升都在 trust-review.jsonl 里留了 corroborate 记录', JSON.stringify(corr.map((r) => [r.beforeTrust, r.incomingTrust])));
} finally {
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 临时库清不掉不影响结论 */ }
}

console.log(`\n${fail ? '✗' : '✓'} 交叉验证入写入路径 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);