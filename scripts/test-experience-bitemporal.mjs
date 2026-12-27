#!/usr/bin/env node
// 双时态（2026-12-12，对标 Zep 的 valid_at / invalid_at / expired_at）：判据必须先于入口。
// 这里只测「一条经验在某个时刻算不算数」，不测业务动作——业务动作各有各的测试。
//
// 判据：validAt ≤ at 且 at 早于 min(invalidAt, expiredAt)。四件事必须成立：
//   ① 新条目 validAt 落在写入时刻，expiredAt 为空；
//   ② 墓碑（invalidAt）只对"之后"生效——倒查过去时它当时是算数的；
//   ③ expiredAt 是数据层过期，和"事实错了"分开，两种都不注入；
//   ④ 还没生效的（validAt 在未来）不许提前念。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addExperience, recallExperiences, buildExperienceBlock, liveAt, loadExperiences } from '../src/experience/experience-lib.js';
import { persist } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

let pass = 0;
let fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

function tmpState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-bt-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  return dir;
}

const SCENE = '群里有人半夜 @ 我，我却回得很官方';

console.log('\n【双时态】');

// ① 写入：validAt 落在写入时刻，expiredAt 为空
{
  const dir = tmpState();
  const t0 = Date.now();
  const r = addExperience(dir, { scene: SCENE, action: '先说一句人话，再处理正事', outcome: 'good' });
  const it = loadExperiences(dir, EXPERIENCE_DEFAULTS).items.find((i) => i.id === r.item.id);
  ok(it && it.validAt >= t0 && it.validAt <= Date.now(), '新条目 validAt = 写入时刻', String(it?.validAt));
  ok(it.expiredAt === null, '新条目 expiredAt 为空');
  ok(liveAt(it) === true, '刚写的条目现在就算数');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ② 墓碑只对未来生效：倒查过去时它当时算数
{
  const dir = tmpState();
  const tA = Date.now() - 3 * 60 * 60 * 1000; // 3 小时前学到
  const tB = tA + 60 * 60 * 1000;             // 2 小时前被推翻
  const store = {
    version: 1,
    updatedAt: tB,
    items: [{
      id: 'old1', scene: SCENE, action: '照旧回官方话术', outcome: 'bad', layer: 'strategy',
      weight: 0.6, conf: 0.6, hitCount: 1, createdAt: tA, lastUsedAt: tA,
      validAt: tA, invalidAt: tB, invalidReason: 'superseded:new1',
      source: { kind: 'self', ref: '', trust: 0.9 }
    }]
  };
  persist(dir, store, EXPERIENCE_DEFAULTS, { action: 'seed' });
  const it = loadExperiences(dir, EXPERIENCE_DEFAULTS).items[0];
  ok(liveAt(it, tA) === true, '墓碑之前（刚学到）算数');
  ok(liveAt(it, tA + 1000) === true, '墓碑前一秒仍算数');
  ok(liveAt(it, tB) === false, '墓碑那一刻起不算数（边界取 <）');
  ok(liveAt(it, Date.now()) === false, '现在不算数');
  const hitNow = recallExperiences(dir, '半夜 @ 我 回得很官方', { ecfg: { ...EXPERIENCE_DEFAULTS, minHits: 1, minSim: 0 } });
  ok(hitNow.length === 0, '墓碑条目不进召回');
  ok(String(buildExperienceBlock([it], { ecfg: EXPERIENCE_DEFAULTS })).trim() === '', '墓碑条目不进注入文本');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ③ expiredAt：数据层过期，与"事实错了"分开，但同样不念
{
  const dir = tmpState();
  const t0 = Date.now() - 2 * 3600_000;
  const tEnd = Date.now() - 3600_000;
  persist(dir, {
    version: 1, updatedAt: tEnd,
    items: [{
      id: 'exp1', scene: SCENE, action: '先说人话', outcome: 'good', layer: 'strategy',
      weight: 0.7, conf: 0.7, hitCount: 2, createdAt: t0, lastUsedAt: t0,
      validAt: t0, expiredAt: tEnd, invalidAt: null,
      source: { kind: 'self', ref: '', trust: 0.9 }
    }]
  }, EXPERIENCE_DEFAULTS, { action: 'seed' });
  const it = loadExperiences(dir, EXPERIENCE_DEFAULTS).items[0];
  ok(liveAt(it, t0) === true, '过期前算数');
  ok(liveAt(it, tEnd) === false, '过期那一刻起不算数');
  ok(recallExperiences(dir, '半夜 @ 回官方', { ecfg: { ...EXPERIENCE_DEFAULTS, minHits: 1, minSim: 0 } }).length === 0, '过期条目不进召回');
  ok(String(buildExperienceBlock([it], { ecfg: EXPERIENCE_DEFAULTS })).trim() === '', '过期条目不进注入文本');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ④ 未来才生效的（validAt 在未来）不许提前念
{
  const dir = tmpState();
  const future = Date.now() + 24 * 3600_000;
  const r = addExperience(dir, { scene: SCENE, action: '先说人话', outcome: 'good', validAt: future });
  ok(r.ok === true, '允许带 validAt 写入（补录/预约）');
  const it = loadExperiences(dir, EXPERIENCE_DEFAULTS).items[0];
  ok(liveAt(it) === false, '还没生效 → 现在不算数');
  ok(liveAt(it, future + 1000) === true, '到了生效时刻才算数');
  ok(recallExperiences(dir, '半夜 @ 我 回官方', { ecfg: { ...EXPERIENCE_DEFAULTS, minHits: 1, minSim: 0 } }).length === 0, '未生效条目不进召回');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑤ 补录旧事：validAt 早于 createdAt，两个时间各司其职
{
  const dir = tmpState();
  const lastWeek = Date.now() - 7 * 24 * 3600_000;
  const r = addExperience(dir, { scene: '重启前要先看锁有没有释放', action: '先看锁再重启', outcome: 'good', validAt: lastWeek });
  const it = loadExperiences(dir, EXPERIENCE_DEFAULTS).items.find((i) => i.id === r.item.id);
  ok(it.validAt === lastWeek, 'validAt 可以早于 createdAt（补录）', String(it.validAt));
  ok(it.createdAt > lastWeek, 'createdAt 仍是记录时刻');
  ok(liveAt(it, lastWeek + 1000) === true && liveAt(it, lastWeek - 1000) === false, '按 validAt 判生效区间');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑥ 老条目没有任何时间字段：按 createdAt 算，不会被"补 0"坑成 1970 年就生效
{
  const dir = tmpState();
  const t0 = Date.now() - 60000;
  persist(dir, {
    version: 1, updatedAt: t0,
    items: [{ id: 'legacy1', scene: SCENE, action: '先说人话', outcome: 'good', layer: 'strategy', createdAt: t0 }]
  }, EXPERIENCE_DEFAULTS, { action: 'seed' });
  const it = loadExperiences(dir, EXPERIENCE_DEFAULTS).items[0];
  ok(it.validAt === null && it.expiredAt === null, '缺字段读出来是 null，不是 0');
  ok(liveAt(it, t0 - 1000) === false, 'createdAt 之前不算数（没被补成 1970）');
  ok(liveAt(it) === true, '现在算数');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ⑦ 两个结束时间取更早的那个（墓碑与过期都标了）
{
  const now = Date.now();
  const older = now - 7200_000;
  const newer = now - 3600_000;
  ok(liveAt({ validAt: now - 9000_000, invalidAt: older, expiredAt: newer }, now - 8000_000) === true, '两个结束时间都在未来 → 算数');
  ok(liveAt({ validAt: now - 9000_000, invalidAt: older, expiredAt: newer }, older) === false, '取更早的 invalidAt 生效');
  ok(liveAt({}, now) === false, '空对象不算数（不猜）');
  fs.rmSync(tmpState(), { recursive: true, force: true });
}

// ⑧ 注入文本必须带「这是多久以前的事」（2026-12-12 LoCoMo 端到端实测：
//    记忆块不带时间，temporal 类准确率 5.3%；带上会话时间戳后 39.3%，整体 13.5% → 32.8%）
{
  const now = Date.now();
  const mk = (id, scene, days) => ({
    id, scene, action: '先说人话', outcome: 'good', layer: 'strategy',
    weight: 0.6, conf: 0.6, createdAt: now - days * 86400000
  });
  const block = String(buildExperienceBlock(
    [mk('t1', '上周那个活动', 7), mk('t2', '昨天那个报错', 1), mk('t3', '刚才问的事', 0)],
    { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 3000 }
  ));
  ok(block.includes('【7天前】'), '7 天前的条目带「7天前」');
  ok(block.includes('【昨天】'), '昨天的条目带「昨天」');
  ok(block.includes('【今天】'), '当天的条目带「今天」');
  const noTs = String(buildExperienceBlock(
    [{ id: 'n1', scene: '没有时间戳的一条', action: '先说人话', outcome: 'good', layer: 'strategy', weight: 0.6 }],
    { ecfg: EXPERIENCE_DEFAULTS, budgetChars: 3000 }
  ));
  ok(!/(今天|昨天|天前|个月前|年前)/.test(noTs), '没时间戳就不硬编时间（宁缺勿造）');
}

console.log(`\n双时态：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);