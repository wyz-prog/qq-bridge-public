// D 期（三层代谢）+ E 期（主体性收尾）回归测试。
//
// 和本仓库其它测试同一约定：import 真实源码、mkdtemp 隔离、跑完删。
// 覆盖：D1 层字段 / D3 observe 不注入与 TTL / D4 同族升级 / D5 用对升级 /
//      D6 冲突合并 / D7 权重由使用信号决定 / D8+D9 压力 GC 与诊断 /
//      E1 改写单据 / E2 拒注入 / E3 三计数。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  addExperience, loadExperiences, recallExperiences, buildExperienceBlock,
  decayExperiences, promoteExperiences, mergeExperiences, gcExperiences,
  proposeRevise, applyRevise, markExperienceNoInject, metabolismSummary,
  readArchive, resolveExperienceConfig
} from '../src/experience/experience-lib.js';
import { recordUsage } from '../src/experience/experience-feedback.js';

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`); }
}
function checkTruthy(name, v) {
  if (v) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}（假值：${JSON.stringify(v)}）`); }
}

function makeState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'exp-meta-'));
}
// 直接落库（绕过 addExperience 的写时去重）：升级测试要的是"库里已经有 3 条同族草稿"这个前提。
function seed(dir, items) {
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({
    version: 1, updatedAt: Date.now(), items
  }), 'utf8');
}
const ECFG = resolveExperienceConfig({
  experience: {
    decayPerWake: 0,
    layers: { enabled: true, observeTTLDays: 14, promoteFamilyCount: 3, strategyRepeats: 2, gcPressureRatio: 0.8 }
  }
});
const DAY = 86400000;

console.log('\n=== D1 层字段：旧条目默认 strategy，新写入可指定层 ===');
{
  const dir = makeState();
  // 手工造一条"旧库"条目（没有 layer/when/conf 字段）
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({
    version: 1, updatedAt: 0,
    items: [{ id: 'legacy1', scene: '他半夜问我睡没睡时', action: '随口回一句', outcome: 'good', weight: 0.6, hitCount: 2 }]
  }), 'utf8');
  const old = loadExperiences(dir, ECFG).items[0];
  check('旧条目 layer 默认 strategy', old.layer, 'strategy');
  check('旧条目 when 默认空串', old.when, '');
  check('旧条目 conf 默认 0.5', old.conf, 0.5);

  const r = addExperience(dir, { scene: '群友问我是不是 AI 时', action: '用玩笑带过去', outcome: 'good', layer: 'observe', conf: 0.4 }, { ecfg: ECFG });
  checkTruthy('新条目可写 observe 层', r.ok && r.item.layer === 'observe');
  check('新条目 when 默认空串', r.item.when, '');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== D3/D4：observe 不注入；同族 3 次合成 1 条 candidate（倾向措辞）===');
{
  const dir = makeState();
  const now = Date.now();
  seed(dir, [0, 1, 2].map((i) => ({
    id: `obs${i}`,
    scene: `群里有人问我在干嘛${i === 0 ? '' : i === 1 ? '啊' : '的时候'}`,
    action: `随口说在忙第${i}件事然后顺势问他要不要一起凑个热闹再说`,
    outcome: 'good', evidence: '在忙呢', when: '闲聊时',
    layer: 'observe', conf: 0.5, weight: 0.5, hitCount: 0,
    createdAt: now, lastUsedAt: now
  })));
  const before = recallExperiences(dir, '群里有人问我在干嘛', { ecfg: ECFG });
  check('observe 不参与召回', before.length, 0);

  // 双时态（2026-12-12）之后，合成条的 createdAt 就是它的"生效时刻"，
  // 传 now+1000 等于约好 1 秒后才生效，紧接着的召回当然看不见它——
  // 那是正确行为，不是回归。这里要验的是"升级后能召回"，所以用当下时刻。
  const r = promoteExperiences(dir, { ecfg: ECFG, at: now });
  check('3 条同族 observe → 1 条 candidate', r.promoted, 1);
  check('原始 observe 被合并归档', r.mergedObserve, 3);
  const store = loadExperiences(dir, ECFG);
  check('库里只剩 1 条', store.items.length, 1);
  check('升级到 candidate', store.items[0].layer, 'candidate');
  checkTruthy('记录了合并来源条数', (store.items[0].observeCount || 0) >= 3);

  const hits = recallExperiences(dir, '群里有人问我在干嘛', { ecfg: ECFG });
  check('candidate 参与召回', hits.length, 1);
  const block = buildExperienceBlock(hits, { ecfg: ECFG });
  checkTruthy('candidate 用"倾向"措辞', block.includes('我有点倾向'));
  const fullAction = hits[0].action;
  check('candidate 不念完整做法（超 15 字被截）', block.includes(fullAction), false);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== D3：observe TTL 14 天，过期归档（不硬删）===');
{
  const dir = makeState();
  const old = Date.now() - 15 * DAY;
  addExperience(dir, { scene: '很久以前的草稿场景', action: '当时随手记的', outcome: 'neutral', layer: 'observe' }, { ecfg: ECFG, at: old });
  const r = promoteExperiences(dir, { ecfg: ECFG, at: Date.now() });
  check('过期草稿被清', r.expired, 1);
  check('库里不再有它', loadExperiences(dir, ECFG).items.length, 0);
  const arch = readArchive(dir, { limit: 10 });
  // 2026-12-12（ADR-0029）：归档原因拆开——过期丢弃记 observe-expired，
// 晋升/合并记 observe-merged。以前两者共用一个标签，事后审计分不清是"内容已晋升"还是"真丢了"。
  check('归档里能找到（不是硬删）', arch.rows.some((x) => x.reason === 'observe-expired'), true);
  check('过期归档不混晋升标签', arch.rows.every((x) => x.reason !== 'observe-merged'), true);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== D5：candidate 被用对 ≥2 次 → strategy ===');
{
  const dir = makeState();
  const now = Date.now();
  seed(dir, [0, 1, 2].map((i) => ({
    id: `obs2${i}`,
    scene: `他加班到很晚还嘴硬${i === 0 ? '' : i === 1 ? '时' : '的时候'}`,
    action: `先递台阶第${i}句`,
    outcome: 'good', evidence: '早点睡',
    layer: 'observe', conf: 0.5, weight: 0.5, hitCount: 0,
    // 2026-12-15：前两条带来源，第三条故意不带——晋升后 origin 应继承同族里
    // 出现最多的那个（2 票 grp-a），不能因为合并就整条变"无来源"。
    ...(i < 2 ? { origin: 'grp-a', source: { kind: 'chat', ref: 'grp-a', trust: 0.7 } } : {}),
    createdAt: now, lastUsedAt: now
  })));
  promoteExperiences(dir, { ecfg: ECFG, at: now + 10 });
  const cand = loadExperiences(dir, ECFG).items.find((i) => i.layer === 'candidate');
  check('晋升后 origin 继承同族多数', cand && cand.origin, 'grp-a');
  check('晋升后 source 一起带过来', cand && cand.source && cand.source.kind, 'chat');
  checkTruthy('先有 candidate', !!cand);

  recordUsage(dir, { at: now + 20, key: 'k', ids: [cand.id], signal: 'repeat', attribution: 'strategy', sim: 0.5 }, {});
  recordUsage(dir, { at: now + 30, key: 'k', ids: [cand.id], signal: 'repeat', attribution: 'strategy', sim: 0.5 }, {});
  const r = promoteExperiences(dir, { ecfg: ECFG, at: now + 40 });
  check('用对 2 次升 strategy', r.toStrategy, 1);
  check('层已变 strategy', loadExperiences(dir, ECFG).items.find((i) => i.id === cand.id).layer, 'strategy');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== D6：同族合并 / 冲突留证据更新的 ===');
{
  const dir = makeState();
  const now = Date.now();
  seed(dir, [
    { id: 'm1', scene: '他问我吃没吃饭时', action: '说吃了并反问他', outcome: 'good', evidence: '我吃过了你呢', when: '饭点', layer: 'strategy', conf: 0.5, weight: 0.6, hitCount: 2, createdAt: now, lastUsedAt: now },
    { id: 'm2', scene: '他问我在不在吃饭的时候', action: '说吃了并反问他', outcome: 'good', evidence: '刚吃完，你呢', when: '饭点时他先问', layer: 'strategy', conf: 0.5, weight: 0.5, hitCount: 1, createdAt: now + 10, lastUsedAt: now + 10 }
  ]);
  const r = mergeExperiences(dir, { ecfg: ECFG, at: now + 20 });
  check('同结论两条合并成 1', r.merged, 1);
  const one = loadExperiences(dir, ECFG).items[0];
  checkTruthy('when 取更具体的', String(one.when).length >= 6);

  const dir2 = makeState();
  seed(dir2, [
    { id: 'c1', scene: '他吐槽工作累时', action: '先附和再讲道理', outcome: 'good', evidence: '确实累', when: '刚下班', layer: 'strategy', conf: 0.5, weight: 0.6, hitCount: 1, createdAt: now, lastUsedAt: now },
    { id: 'c2', scene: '他吐槽工作累的时候', action: '直接讲道理', outcome: 'bad', evidence: '你就是不努力', when: '刚下班且情绪高', layer: 'strategy', conf: 0.5, weight: 0.5, hitCount: 0, createdAt: now + 5000, lastUsedAt: now + 5000 }
  ]);
  const r2 = mergeExperiences(dir2, { ecfg: ECFG, at: now + 9000 });
  check('冲突按冲突处理', r2.conflicts, 1);
  const kept = loadExperiences(dir2, ECFG).items;
  check('冲突只留 1 条', kept.length, 1);
  check('留的是证据更新的那条', kept[0].outcome, 'bad');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log('\n=== D7：权重由使用信号决定（decayPerWake=0 不再匀速掉）===');
{
  const dir = makeState();
  const now = Date.now();
  addExperience(dir, { scene: '没人用的场景甲', action: '做法甲', outcome: 'good' }, { ecfg: ECFG, at: now });
  const used = addExperience(dir, { scene: '被用对的场景乙', action: '做法乙', outcome: 'good' }, { ecfg: ECFG, at: now }).item;
  for (let i = 0; i < 3; i++) recordUsage(dir, { at: now + i, key: 'k', ids: [used.id], signal: 'repeat', attribution: 'strategy', sim: 0.5 }, {});
  decayExperiences(dir, [], { ecfg: ECFG, at: now + 100 });
  const items = loadExperiences(dir, ECFG).items;
  const idle = items.find((i) => i.scene === '没人用的场景甲');
  const hot = items.find((i) => i.id === used.id);
  check('没人用的不因时间掉权重', idle.weight, 0.65);
  checkTruthy('被用对的权重上调', hot.weight >= 0.9);
  check('没被淘汰', items.length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== D8/D9：没到压力不 GC；强制 GC 先写诊断 ===');
{
  const dir = makeState();
  const now = Date.now();
  addExperience(dir, { scene: '普通场景', action: '普通做法', outcome: 'good' }, { ecfg: ECFG, at: now });
  const idle = gcExperiences(dir, { ecfg: ECFG, at: now + 10 });
  check('没到阈值不跑', idle.ran, false);

  addExperience(dir, { scene: '过期草稿场景', action: '草稿做法', outcome: 'neutral', layer: 'observe' }, { ecfg: ECFG, at: now - 20 * DAY });
  const forced = gcExperiences(dir, { ecfg: ECFG, at: now + 20, force: true });
  check('强制 GC 会跑', forced.ran, true);
  checkTruthy('已清过期草稿', forced.expiredObserve >= 1);
  const notes = fs.readFileSync(path.join(dir, 'experience', 'gc-notes.jsonl'), 'utf8').split('\n').filter(Boolean);
  checkTruthy('诊断先落一行', notes.length >= 1);
  checkTruthy('诊断含原因', JSON.parse(notes[0]).reason === 'manual');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== E1：改写单据（开单 → 兑现 → 只能一次）===');
{
  const dir = makeState();
  const now = Date.now();
  const it = addExperience(dir, { scene: '他问我周末干嘛时', action: '说在家躺着', outcome: 'neutral' }, { ecfg: ECFG, at: now }).item;
  const bad = proposeRevise(dir, { id: it.id, patch: { action: '改成约他吃饭' }, expectedText: '完全对不上的原话', ecfg: ECFG, at: now });
  check('乐观锁对不上就拒', bad.ok, false);

  const p = proposeRevise(dir, { id: it.id, patch: { action: '改成约他吃饭', when: '周末前' }, expectedText: it.scene, ecfg: ECFG, at: now });
  checkTruthy('开单成功', p.ok && p.proposalId);
  check('开单不落库', loadExperiences(dir, ECFG).items.find((i) => i.id === it.id).action, '说在家躺着');

  const a = applyRevise(dir, { proposalId: p.proposalId, ecfg: ECFG, at: now + 1000 });
  checkTruthy('兑现成功', a.ok);
  const after = loadExperiences(dir, ECFG).items.find((i) => i.id === it.id);
  check('做法已改', after.action, '改成约他吃饭');
  check('适用条件已写', after.when, '周末前');

  const again = applyRevise(dir, { proposalId: p.proposalId, ecfg: ECFG, at: now + 2000 });
  check('同一张单只能用一次', again.ok, false);

  const p2 = proposeRevise(dir, { id: it.id, patch: { action: '再改一次' }, ecfg: ECFG, at: now });
  const expired = applyRevise(dir, { proposalId: p2.proposalId, ecfg: ECFG, at: now + 31 * 60_000 });
  check('超过 30 分钟作废', expired.ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== E2：拒注入标记（不删、可查、不再念）===');
{
  const dir = makeState();
  const now = Date.now();
  const it = addExperience(dir, { scene: '他开玩笑说要打我时', action: '回一句"来啊"', outcome: 'bad' }, { ecfg: ECFG, at: now }).item;
  checkTruthy('标记前能召回', recallExperiences(dir, '他开玩笑说要打我', { ecfg: ECFG }).length === 1);
  const r = markExperienceNoInject(dir, { id: it.id, reason: '别再拿这个套我', ecfg: ECFG, at: now + 10 });
  checkTruthy('标记成功', r.ok && r.noInject === true);
  check('标记后不再召回', recallExperiences(dir, '他开玩笑说要打我', { ecfg: ECFG }).length, 0);
  check('条目仍在库里', loadExperiences(dir, ECFG).items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\n=== E3：控制台三计数（采纳 / 改写 / 弃用）===');
{
  const dir = makeState();
  const now = Date.now();
  const a = addExperience(dir, { scene: '被用过的场景', action: '做法一', outcome: 'good' }, { ecfg: ECFG, at: now }).item;
  recordUsage(dir, { at: now + 1, key: 'k', ids: [a.id], signal: 'repeat', attribution: 'strategy', sim: 0.5 }, {});
  decayExperiences(dir, [a.id], { ecfg: ECFG, at: now + 2 });
  const b = addExperience(dir, { scene: '要改的场景', action: '旧做法', outcome: 'neutral' }, { ecfg: ECFG, at: now }).item;
  const p = proposeRevise(dir, { id: b.id, patch: { action: '新做法' }, ecfg: ECFG, at: now });
  applyRevise(dir, { proposalId: p.proposalId, ecfg: ECFG, at: now + 3 });
  markExperienceNoInject(dir, { id: b.id, ecfg: ECFG, at: now + 4 });
  const s = metabolismSummary(dir, { ecfg: ECFG });
  checkTruthy('采纳 ≥1', s.adopted >= 1);
  check('改写计数 1', s.revised, 1);
  checkTruthy('弃用含拒注入', s.discarded >= 1);
  checkTruthy('三层分布齐全', s.layers.strategy >= 2 && Number.isFinite(s.layers.observe));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
