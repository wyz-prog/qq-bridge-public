// experience-gc.js（晋升与回收）直测 —— 2026-12-15 建。
//
// 为什么要单开这一份：这个模块 329 行、5 个导出函数，长期只有 12% 行覆盖、**0% 函数覆盖**。
// 原来的入口（test-experience-split.mjs）只 import 它验"拆分没出错"，一次都没真跑过
// 「同族晋升 / TTL 过期 / 用进废退 / 跨条合并 / 容量回收」。而这几条恰好会**写库**——
// 写错的后果是静默丢记忆，不会报错。
//
// 口径：mkdtemp 一个隔离根，通过真实 experience-store 落盘/读回，不碰生产 state/experience/。
// 跑法：node scripts/test-experience-gc.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

import {
  familyGroups, countLayers, promoteExperiences, mergeExperiences, gcExperiences,
  familyKeyOf, labelGroups,
} from '../src/experience/experience-gc.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';
import { persist, loadExperiences } from '../src/experience/experience-store.js';

let passed = 0;
let failed = 0;
function ok(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}
async function okAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

const mkRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'expgc-'));
const DAY = 86400000;

// 落一份库（走真实 persist，不手写 JSON 格式）
const seed = (root, items, ecfg = EXPERIENCE_DEFAULTS) => {
  const r = persist(root, { version: 1, updatedAt: 0, items }, ecfg, {});
  assert.equal(r.ok, true, `seed 落盘失败：${JSON.stringify(r)}`);
  return loadExperiences(root, ecfg);
};

const item = (over = {}) => ({
  id: over.id || Math.random().toString(16).slice(2, 10),
  scene: '对接第三方接口时对方超时',
  action: '先自己重试一次再报错',
  outcome: 'ok',
  evidence: '原话：再试一下再说话',
  layer: 'observe',
  createdAt: 1000,
  weight: 0.5,
  ...over,
});

console.log('## familyGroups（同族聚合）');
ok('同层 + 场景 bigram 重叠 ≥ 门槛 → 归一组', () => {
  const g = familyGroups([
    item({ id: 'a', scene: '接口超时了怎么办' }),
    item({ id: 'b', scene: '接口超时怎么办啊' }),
    item({ id: 'c', scene: '接口又超时' }),
  ]);
  assert.equal(g.length, 1);
  assert.equal(g[0].items.length, 3);
});

ok('跨层不合并（observe 与 candidate 场景再像也各成一组）', () => {
  const g = familyGroups([
    item({ id: 'a', layer: 'observe' }),
    item({ id: 'b', layer: 'candidate' }),
  ]);
  assert.equal(g.length, 2);
});

ok('提高 threshold → 同一对句子也会被拆开（门槛是生效的，不是摆设）', () => {
  const items = [
    item({ id: 'a', scene: '接口超时了怎么办' }),
    item({ id: 'b', scene: '接口超时怎么办啊' }),
  ];
  assert.equal(familyGroups(items, { threshold: 0.35 }).length, 1);
  assert.equal(familyGroups(items, { threshold: 0.99 }).length, 2);
});

console.log('## countLayers');
ok('按层计数；未知层归到 strategy（normalizeLayer 的兜底）', () => {
  const c = countLayers([
    item({ layer: 'observe' }), item({ layer: 'observe' }),
    item({ layer: 'candidate' }), item({ layer: 'strategy' }),
    item({ layer: '乱写' }),
  ]);
  assert.deepEqual(c, { observe: 2, candidate: 1, strategy: 2 });
});

console.log('## promoteExperiences');
await okAsync('经验层总开关关了 → ok:false 且不写盘', async () => {
  const root = mkRoot();
  const r = promoteExperiences(root, { ecfg: { ...EXPERIENCE_DEFAULTS, enabled: false } });
  assert.equal(r.ok, false);
  assert.match(r.error, /关着/);
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('layers 子层关了 → skipped=layers-off、promoted=0', async () => {
  const root = mkRoot();
  const ecfg = { ...EXPERIENCE_DEFAULTS, layers: { ...EXPERIENCE_DEFAULTS.layers, enabled: false } };
  const r = promoteExperiences(root, { ecfg });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, 'layers-off');
  assert.equal(r.promoted, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('空库 → total=0，不抛错', async () => {
  const root = mkRoot();
  const r = promoteExperiences(root, { at: 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.total, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('observe 超过 TTL → 归档（reason=observe-expired），不是硬删', async () => {
  const root = mkRoot();
  const at = 20 * DAY;
  seed(root, [
    item({ id: 'old', layer: 'observe', createdAt: 1000 }),
    item({ id: 'fresh', layer: 'observe', createdAt: at - DAY }),
  ]);
  const r = promoteExperiences(root, { at });
  assert.equal(r.expired, 1);
  const left = loadExperiences(root).items.map((i) => i.id);
  assert.deepEqual(left, ['fresh'], '过期那条必须离开主库');
  const notes = fs.readFileSync(path.join(root, 'experience', 'archive.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(notes.some((n) => n.reason === 'observe-expired' && n.item?.id === 'old'),
    '归档里要能按 reason 分开看出"过期丢的"');
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('同族 3 条 observe → 合成 1 条 candidate，原条归档为 observe-merged', async () => {
  const root = mkRoot();
  const created = 1000;
  seed(root, [
    item({ id: 'm1', scene: '接口超时了怎么办', createdAt: created, origin: 'chat' }),
    item({ id: 'm2', scene: '接口超时怎么办啊', createdAt: created + 1, origin: 'chat' }),
    item({ id: 'm3', scene: '接口又超时', createdAt: created + 2 }),
  ]);
  const r = promoteExperiences(root, { at: created + 100 });
  assert.equal(r.promoted, 1);
  assert.equal(r.mergedObserve, 3);
  const store = loadExperiences(root);
  const cand = store.items.filter((i) => i.layer === 'candidate');
  assert.equal(cand.length, 1);
  assert.equal(cand[0].observeCount, 3);
  assert.equal(cand[0].origin, 'chat', '来源必须随晋升带走（否则 origin-dist 会记成"无来源"）');
  assert.equal(store.items.filter((i) => i.layer === 'observe').length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('candidate 被用且结果正面 ≥2 次 → 升 strategy', async () => {
  const root = mkRoot();
  seed(root, [item({ id: 'c1', layer: 'candidate', createdAt: 1000 })]);
  const r = promoteExperiences(root, {
    at: 5000,
    usageStats: { byId: { c1: { repeat: 2, bad: 0 } } },
  });
  assert.equal(r.toStrategy, 1);
  const it = loadExperiences(root).items.find((i) => i.id === 'c1');
  assert.equal(it.layer, 'strategy');
  assert.ok(it.promotedAt === 5000);
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('candidate 反复被否定（bad≥2 且 repeat 不占优）→ 退回 observe 并重新计时', async () => {
  const root = mkRoot();
  seed(root, [item({ id: 'c2', layer: 'candidate', createdAt: 1000 })]);
  const at = 9000;
  const r = promoteExperiences(root, { at, usageStats: { byId: { c2: { repeat: 0, bad: 3 } } } });
  assert.equal(r.demoted, 1);
  const it = loadExperiences(root).items.find((i) => i.id === 'c2');
  assert.equal(it.layer, 'observe');
  assert.equal(it.observeClock, at, '退回草稿要用观察钟重新计时，否则立刻被 TTL 清掉');
  assert.equal(it.createdAt, 1000, 'createdAt 是"最初记下的时刻"，退回草稿不许改写它（否则审计把老条目当新写入）');
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('层级统计随报告返回（layers 字段与实际库一致）', async () => {
  const root = mkRoot();
  seed(root, [
    item({ id: 's1', layer: 'strategy', createdAt: 1000 }),
    item({ id: 'o1', layer: 'observe', createdAt: 1000 }),
  ]);
  const r = promoteExperiences(root, { at: 2000 });
  assert.deepEqual(r.layers, { observe: 1, candidate: 0, strategy: 1 });
  fs.rmSync(root, { recursive: true, force: true });
});

console.log('## mergeExperiences（冲突合并）');
await okAsync('同层同族、结论相同 → 合成一条：hitCount 求和、evidence 取最新、旧条进归档', async () => {
  const root = mkRoot();
  seed(root, [
    item({ id: 'k1', layer: 'strategy', scene: '接口超时了怎么办', outcome: 'ok', hitCount: 3, createdAt: 1000, evidence: '老证据' }),
    item({ id: 'k2', layer: 'strategy', scene: '接口超时怎么办啊', outcome: 'ok', hitCount: 4, createdAt: 2000, evidence: '新证据' }),
  ]);
  const r = mergeExperiences(root, { at: 3000 });
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.removed, 1);
  const left = loadExperiences(root).items;
  assert.equal(left.length, 1);
  assert.equal(left[0].hitCount, 7, 'hitCount 必须求和，否则"用过多少次"的记忆会被合并抹掉');
  const notes = fs.readFileSync(path.join(root, 'experience', 'archive.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(notes.some((n) => n.reason === 'merged-or-superseded-conflict'));
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('结论相反（ok vs failed）→ 不算合并，算冲突：留证据最新的那条', async () => {
  const root = mkRoot();
  seed(root, [
    item({ id: 'x1', layer: 'strategy', scene: '接口超时了怎么办', outcome: 'ok', createdAt: 1000 }),
    item({ id: 'x2', layer: 'strategy', scene: '接口超时怎么办啊', outcome: 'failed', createdAt: 2000, when: '对方在赶时间' }),
  ]);
  const r = mergeExperiences(root, { at: 3000 });
  assert.equal(r.conflicts, 1);
  assert.equal(r.merged, 0);
  const left = loadExperiences(root).items;
  assert.equal(left.length, 1);
  assert.equal(left[0].id, 'x2', '留证据更新的那条');
  assert.equal(left[0].when, '对方在赶时间', '冲突留档时要把适用条件写清楚');
  fs.rmSync(root, { recursive: true, force: true });
});

ok('库里同族不足两条 → merged=0，不写盘', () => {
  const root = mkRoot();
  seed(root, [item({ id: 'solo', layer: 'strategy' })]);
  const r = mergeExperiences(root, { at: 3000 });
  assert.equal(r.merged, 0);
  assert.equal(r.total, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

console.log('## gcExperiences（容量回收）');
ok('总开关关 → ok:false', () => {
  const root = mkRoot();
  const r = gcExperiences(root, { ecfg: { ...EXPERIENCE_DEFAULTS, enabled: false } });
  assert.equal(r.ok, false);
  fs.rmSync(root, { recursive: true, force: true });
});

ok('layers 关 → ran:false、skipped=layers-off', () => {
  const root = mkRoot();
  const r = gcExperiences(root, { ecfg: { ...EXPERIENCE_DEFAULTS, layers: { ...EXPERIENCE_DEFAULTS.layers, enabled: false } } });
  assert.equal(r.ran, false);
  assert.equal(r.skipped, 'layers-off');
  fs.rmSync(root, { recursive: true, force: true });
});

ok('无容量压力且非强制 → ran:false pressure:false（不空转）', () => {
  const root = mkRoot();
  seed(root, [item({ id: 'a', layer: 'strategy', createdAt: 1000 })]);
  const r = gcExperiences(root, { at: 5000 });
  assert.equal(r.ran, false);
  assert.equal(r.pressure, false);
  assert.equal(r.counted, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

ok('force=true → 真跑一轮：写诊断行 + gc-state，返回前后计数', () => {
  const root = mkRoot();
  seed(root, [
    item({ id: 'a', layer: 'strategy', createdAt: 1000 }),
    item({ id: 'b', layer: 'observe', createdAt: 6000 - DAY }),
  ]);
  const r = gcExperiences(root, { at: 6000, force: true });
  assert.equal(r.ran, true);
  assert.equal(r.reason, 'manual');
  assert.equal(typeof r.before, 'number');
  assert.ok(r.diagnosis && r.diagnosis.reason === 'manual', '诊断行必须写清"为什么跑"');
  const state = JSON.parse(fs.readFileSync(path.join(root, 'experience', 'gc-state.json'), 'utf8'));
  assert.equal(state.lastGcAt, 6000);
  const notes = fs.readFileSync(path.join(root, 'experience', 'gc-notes.jsonl'), 'utf8').trim().split('\n');
  assert.ok(notes.length >= 1);
  fs.rmSync(root, { recursive: true, force: true });
});

ok('容量压力（live ≥ max×0.8）→ 按价值淘汰到 target，被淘汰的进归档', () => {
  const root = mkRoot();
  const ecfg = { ...EXPERIENCE_DEFAULTS, maxItems: 50 };
  const Items = [];
  for (let i = 0; i < 45; i += 1) {
    Items.push(item({
      // 场景名必须彼此"不像"：全用中文（如「场景0/场景1」）会被 familyGroups 判成同族，
      // GC 第一步 merge 就把它们并成一条，后面就测不到淘汰了。改用 ASCII 整词（bigrams 对
      // 非中文按整词切，evt0/evt1 是两个不同词 → 相似度 0）。
      id: `e${i}`, layer: 'strategy', scene: `evt${i}`, createdAt: 1000,
      importance: i / 100, hitCount: 0,
    }));
  }
  seed(root, Items, ecfg);
  const r = gcExperiences(root, { at: 5000, ecfg });
  assert.equal(r.ran, true);
  assert.equal(r.reason, 'pressure');
  assert.equal(r.evicted, 5, '45 条 live、target=40 → 淘汰 5 条');
  assert.equal(r.after, 40);
  const notes = fs.readFileSync(path.join(root, 'experience', 'archive.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(notes.filter((n) => n.reason === 'gc').length, 5);
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('已有同族 candidate → 不新建，累加 observeCount 并抬证据', async () => {
  const root = mkRoot();
  seed(root, [
    item({ id: 'cand', layer: 'candidate', scene: '接口超时了怎么办', outcome: 'ok', observeCount: 2, createdAt: 500 }),
    item({ id: 'n1', scene: '接口超时怎么办啊', createdAt: 1000 }),
    item({ id: 'n2', scene: '接口又超时', createdAt: 1001 }),
    item({ id: 'n3', scene: '接口超时了', createdAt: 1002, evidence: '很长的证据：这次对方先骂人再超时' }),
  ]);
  const r = promoteExperiences(root, { at: 2000 });
  assert.equal(r.promoted, 0, '已有同族 candidate 时不该再新建一条');
  assert.equal(r.mergedObserve, 3);
  const cand = loadExperiences(root).items.filter((i) => i.layer === 'candidate');
  assert.equal(cand.length, 1);
  assert.equal(cand[0].observeCount, 5, 'observeCount 要累加（原 2 + 新 3）');
  assert.match(cand[0].evidence, /对方先骂人/, '证据要取更长的那条');
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('GC 间隔未到（gap）→ ran:false、reason=gap，不空转', async () => {
  const root = mkRoot();
  const ecfg = { ...EXPERIENCE_DEFAULTS, maxItems: 50 };
  const Items = [];
  for (let i = 0; i < 45; i += 1) Items.push(item({ id: `g${i}`, layer: 'strategy', scene: `gvt${i}`, createdAt: 1000, importance: 0.1 }));
  seed(root, Items, ecfg);
  const first = gcExperiences(root, { at: 10000, ecfg });
  assert.equal(first.ran, true);
  // 紧接着再跑一次：6 小时冷却未到
  const second = gcExperiences(root, { at: 10000 + 60_000, ecfg });
  assert.equal(second.ran, false);
  assert.equal(second.reason, 'gap');
  fs.rmSync(root, { recursive: true, force: true });
});

await okAsync('GC 顺手清过期草稿：expiredObserve 计入返回值且进归档', async () => {
  const root = mkRoot();
  const at = 30 * DAY;
  seed(root, [
    item({ id: 's1', layer: 'strategy', scene: 'evtold', createdAt: 1000 }),
    item({ id: 'o1', layer: 'observe', scene: 'evtobs', createdAt: 1000 }),
  ]);
  const r = gcExperiences(root, { at, force: true });
  assert.equal(r.ran, true);
  assert.equal(r.expiredObserve, 1);
  const left = loadExperiences(root).items.map((i) => i.id);
  assert.deepEqual(left, ['s1']);
  fs.rmSync(root, { recursive: true, force: true });
});

console.log('## ③b 观察期到期：候选降回草稿（2026-12-16 夜）');

ok('超期 + 同族证据够 + repeat/bad 全 0 → 降回观察层并标 stale-no-repeat', () => {
  const root = mkRoot();
  const now = 1000 + 20 * DAY;
  seed(root, [item({ id: 'c1', layer: 'candidate', createdAt: 1000, observeCount: 4, conf: 0.7 })], EXPERIENCE_DEFAULTS);
  const r = promoteExperiences(root, { at: now, usageStats: { byId: {} } });
  assert.equal(r.ok, true);
  assert.equal(r.demotedStale, 1);
  assert.equal(r.toStrategy, 0);
  const it = loadExperiences(root, EXPERIENCE_DEFAULTS).items.find((x) => x.id === 'c1');
  assert.equal(it.layer, 'observe');
  assert.equal(it.demoteReason, 'stale-no-repeat');
  assert.ok(it.observeClock >= now - 1, '降级后必须重新计时，否则下一轮立刻被 observe TTL 归档');
  assert.equal(it.createdAt, 1000, '降级不许改写 createdAt（envelope 审计按它划契约窗口）');
  fs.rmSync(root, { recursive: true, force: true });
});

ok('降级后 TTL 按观察钟算：12 天后还在，16 天后才过期', () => {
  const root = mkRoot();
  const now = 1000 + 20 * DAY;
  seed(root, [item({ id: 'c1', layer: 'candidate', createdAt: 1000, observeCount: 4 })], EXPERIENCE_DEFAULTS);
  promoteExperiences(root, { at: now, usageStats: { byId: {} } });
  // 12 天：观察钟未到 TTL（14 天），但 createdAt 已经 32 天——旧写法会在这里被清掉
  const mid = promoteExperiences(root, { at: now + 12 * DAY, usageStats: { byId: {} } });
  assert.equal(mid.expired, 0, '按 createdAt 算会误杀刚降级的草稿');
  assert.equal(loadExperiences(root, EXPERIENCE_DEFAULTS).items.filter((x) => x.id === 'c1').length, 1);
  // 16 天：观察钟也过期了，该归档
  const late = promoteExperiences(root, { at: now + 16 * DAY, usageStats: { byId: {} } });
  assert.equal(late.expired, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

ok('未超期 / 证据不足 → 一条都不动（"还没轮上"不等于"过期"）', () => {
  const root = mkRoot();
  seed(root, [
    item({ id: 'fresh', layer: 'candidate', createdAt: 1000 + 12 * DAY, observeCount: 5 }),
    item({ id: 'thin', layer: 'candidate', createdAt: 1000, observeCount: 1 }),
  ], EXPERIENCE_DEFAULTS);
  const r = promoteExperiences(root, { at: 1000 + 20 * DAY, usageStats: { byId: {} } });
  assert.equal(r.demotedStale, 0);
  assert.equal(loadExperiences(root, EXPERIENCE_DEFAULTS).items.filter((x) => x.layer === 'candidate').length, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

ok('有 repeat 信号 → 走上层判据（升 strategy），③b 不抢', () => {
  const root = mkRoot();
  seed(root, [item({ id: 'used', layer: 'candidate', createdAt: 1000, observeCount: 5 })], EXPERIENCE_DEFAULTS);
  const r = promoteExperiences(root, { at: 1000 + 20 * DAY, usageStats: { byId: { used: { repeat: 2, bad: 0 } } } });
  assert.equal(r.demotedStale, 0);
  assert.equal(r.toStrategy, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

ok('familyKeyOf：显式族键优先；词表法双键命中；认不出返回 null', () => {
  assert.equal(familyKeyOf({ familyKey: 'offline-1' }), 'offline-1');
  assert.equal(familyKeyOf({ scene: '对方嘴硬时', action: '我也没硬顶，用了点调侃' }), '嘴硬/调侃');
  assert.equal(familyKeyOf({ scene: '聊天气', action: '接了句' }), null);
  assert.equal(familyKeyOf(null), null);
});

ok('labelGroups：按族键聚组，认不出的不入族也不丢原条目', () => {
  const items = [
    { id: 'a', scene: '对方嘴硬时', action: '用调侃化解' },
    { id: 'b', scene: '他又嘴硬', action: '继续调侃' },
    { id: 'c', scene: '认不出', action: '认不出' },
    { id: 'd', familyKey: 'explicit-k', scene: '', action: '' },
    { id: 'e', familyKey: 'explicit-k', scene: '', action: '' },
  ];
  const groups = labelGroups(items);
  const byKey = Object.fromEntries(groups.map((g) => [g.key, g.items.map((it) => it.id)]));
  assert.deepEqual(byKey['嘴硬/调侃'], ['a', 'b']);
  assert.deepEqual(byKey['explicit-k'], ['d', 'e']);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((g) => g.rep && Array.isArray(g.items)));
  assert.deepEqual(labelGroups([]), []);
});

console.log(`\n${passed} 通过 / ${failed} 失败`);
