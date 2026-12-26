#!/usr/bin/env node
// 多证据召回（2026-12-12，对标 LoCoMo 的「一个问题要两条证据」）。
//
// 要防的不是"召回不到"，而是**召回到三条几乎一样的**：它们把 topN 占满，
// 真正讲另一面的那条被挤掉，于是组合型问题只能答一半。
// 判据：给 3 条近似重复 + 1 条同族但讲另一面的，top2 里必须出现后者。
//
// 注意边界：这里做到的是"同一问题需要多条不同侧面"这一层；
// 「A 依赖 B、B 又依赖 C」那种跨实体关系推理链仍然没有（要靠图结构，不是字面重排）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addExperience, recallExperiences, buildExperienceBlock } from '../src/experience/experience-lib.js';
import { resolveExperienceConfig } from '../src/experience/experience-core.js';

let pass = 0;
let fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

function tmpState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-mh-'));
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  return dir;
}

const ECFG = resolveExperienceConfig({ minHits: 1, minSim: 0, injectTopN: 3, minScore: 0 });

console.log('\n【多证据召回】');

// ① 三条近似重复不该占满名额
{
  const dir = tmpState();
  const base = '群里有人问重启后连不上怎么办';
  addExperience(dir, { scene: `${base}（A 次）`, action: '先看 bridge.lock 有没有被别的进程占着', outcome: 'good', tag: 'a' });
  addExperience(dir, { scene: `${base}（A 次）`, action: '先看 bridge.lock 有没有被别的进程占着', outcome: 'good', tag: 'a' });
  addExperience(dir, { scene: `${base}（A 次）`, action: '先看 bridge.lock 有没有被别的进程占着', outcome: 'good', tag: 'a' });
  addExperience(dir, { scene: '重启后连不上，发现是 DSH 还指着旧端口', action: '重启 DSH 之后必须再 bridge-daemon --stop 重起一次', outcome: 'good', tag: 'b' });
  const got = recallExperiences(dir, base, { ecfg: ECFG });
  ok(got.length >= 2, '至少召回两条', String(got.length));
  const hasB = got.some((it) => /旧端口/.test(it.scene));
  ok(hasB, 'topN 里出现了讲另一面的那条（不被近似重复挤掉）', got.map((i) => i.scene.slice(0, 12)).join(' | '));
  const scenes = got.map((it) => it.scene);
  const dupCount = scenes.filter((s) => s.includes('（A 次）')).length;
  ok(dupCount <= 1, '同一条重复最多只占一个名额', String(dupCount));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ② 真的只讲同一件事时，不许为了"多样性"凭空补一条不相干的
{
  const dir = tmpState();
  addExperience(dir, { scene: '群里有人问重启后连不上怎么办', action: '先看 bridge.lock 有没有被占', outcome: 'good' });
  addExperience(dir, { scene: '群里有人问重启后连不上怎么办', action: '先看 bridge.lock 有没有被占', outcome: 'good' });
  addExperience(dir, { scene: '换头像要用本地图片路径', action: 'qq_set_avatar 喂本地路径', outcome: 'good' });
  const got = recallExperiences(dir, '群里有人问重启后连不上怎么办', { ecfg: ECFG });
  ok(!got.some((it) => /换头像/.test(it.scene)), '不相干的条目不会被"凑多样性"拉进来', got.map((i) => i.scene.slice(0, 10)).join(' | '));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ③ 注入文本里，同场景仍然只念一遍（多样重排不许把去重搞坏）
{
  const dir = tmpState();
  const scene = '群里有人深夜吐槽我回得太快';
  for (let i = 0; i < 3; i++) addExperience(dir, { scene, action: `先慢半拍再点一句细节（第 ${i} 版）`, outcome: 'good' });
  const got = recallExperiences(dir, scene, { ecfg: ECFG });
  const block = String(buildExperienceBlock(got, { ecfg: ECFG }));
  const hits = (block.match(/先慢半拍/g) || []).length;
  ok(hits <= 1, '同一场景的近似条目在注入里只出现一次', `出现 ${hits} 次`);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ④ diversitySim 可关：设成 2 就等于关掉惩罚（老行为可复现，证明这道闸真的在起作用）。
{
  const dir = tmpState();
  const base = '重启之后群里收不到消息';
  // 走 addExperience 写不出"重复条"（同 scene 同 action 会当场去重/强化），
  // 所以直接铺库——线上这种重复是历次强化攒出来的历史数据，不是写入口能造出来的。
  const t0 = Date.now() - 3600_000;
  const seed = (id, scene, action, weight) => ({
    id, scene, action, outcome: 'good', layer: 'strategy', weight, conf: 0.7, hitCount: 2,
    createdAt: t0, lastUsedAt: t0, validAt: t0, source: { kind: 'self', ref: '', trust: 0.9 }
  });
  const dirStore = path.join(dir, 'experience');
  fs.writeFileSync(path.join(dirStore, 'policy.json'), JSON.stringify({
    version: 1, updatedAt: t0,
    items: [
      // 重复条权重刻意更高：线上重复就是这么来的——被反复印证，权重被强化到比"另一面"还高，
      // 于是光按分排就一定被它们占满。少了这个设定，测试会因为排序细节偶发通过，证明不了什么。
      seed('d1', base, '先查 bridge.lock', 0.95),
      seed('d2', base, '先查 bridge.lock', 0.95),
      // 同题不同侧面：字面上认得出来（都能过准入门），做法完全不同
      seed('b1', `${base}，DSH 还指着旧端口`, '重起 bridge-daemon', 0.55),
      // 换个说法讲同一件事：字面几乎不重叠，只能靠语义通道放进来
      seed('c1', '群安静得像没人，其实是桥接连的还是老端口', '把 daemon 按新端口重起', 0.55)
    ]
  }, null, 2));
  const off = recallExperiences(dir, base, { ecfg: { ...ECFG, injectTopN: 2, diversitySim: 2 } });
  const on = recallExperiences(dir, base, { ecfg: { ...ECFG, injectTopN: 2 } });
  const dupOff = off.filter((it) => it.id === 'd1' || it.id === 'd2').length;
  const dupOn = on.filter((it) => it.id === 'd1' || it.id === 'd2').length;
  ok(dupOff === 2, '关掉多样性惩罚：两条重复占满名额', String(dupOff));
  ok(dupOn === 1, '打开时同一条重复只占一个名额', String(dupOn));
  ok(on.some((it) => it.id === 'b1'), '另一面（同题不同做法）在打开时进得了 topN');

  // ⑤ 第二条证据从语义通道来：换说法那条字面过不了闸，只能靠 admitExtra 点名放行
  const noSem = recallExperiences(dir, base, { ecfg: { ...ECFG, injectTopN: 3 } });
  ok(!noSem.some((it) => it.id === 'c1'), '换说法那条字面通道进不来（说明多跳不是靠字面凑）');
  const withSem = recallExperiences(dir, base, {
    ecfg: { ...ECFG, injectTopN: 3 },
    admitExtra: new Set(['c1'])
  });
  ok(withSem.some((it) => it.id === 'c1'), '语义通道点名放行时，换说法的那条能进 topN（多跳靠这条链）');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n多证据召回：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);