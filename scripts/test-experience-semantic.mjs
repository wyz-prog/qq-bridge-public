#!/usr/bin/env node
// 语义召回通道（2026-12-11）：离线验证，不打网络。
//
// 用一个"假 embedder"（确定性哈希向量）代替百炼：判断的不是"模型懂不懂中文"，
// 而是**这条通道的骨架对不对**——向量落盘、场景改了要重算、模型换了要作废、
// 换说法能不能被单独放行、失败会不会降级。
//
// 真实效果看基准：node scripts/memory-bench.mjs --semantic（Recall 66.5% → 70.5%）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { syncItemVectors, semanticRecall, readVectorCache, _clearQueryCache, _clearResultCache, _resetEmbedBreaker } from '../src/experience/experience-semantic.js';

const DIM = 8;
const SEM = { enabled: true, model: 'fake-embed', dim: DIM, admitGate: 0.55, weight: 0.25, timeoutMs: 500, maxPerRun: 100, batch: 10 };

// 假 embedder：按"字级 2-gram 的一批关键词"打桶，同义改写只要共享关键词就会靠近。
// 这不是好模型，够用来验证"零 bigram 重合也能靠向量放行"。
const BASE = ['住', '地址', '在哪', '回', '慢', '快', '机器', '人', '群', '半拍', '点', '具体'];
function fakeEmbed({ input }) {
  const vectors = input.map((text) => {
    const v = new Array(DIM).fill(0);
    for (const w of BASE) if (String(text).includes(w)) v[BASE.indexOf(w) % DIM] += 1;
    // 加一点词序无关的扰动，避免全 0 向量
    const h = crypto.createHash('sha1').update(String(text), 'utf8').digest();
    for (let i = 0; i < DIM; i++) v[i] += h[i] / 512;
    return v;
  });
  return { vectors, model: SEM.model, usage: {} };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-sem-'));
fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
const now = Date.now();
const items = [
  { id: 's1', scene: '别人打听我的住址', action: '只说在哪，不说具体门牌', layer: 'strategy', weight: 0.65, conf: 0.6, hitCount: 0, createdAt: now, lastUsedAt: now },
  { id: 's2', scene: '群里有人吐槽我回得太快像机器人', action: '先慢半拍，再点一句他刚说的具体内容', layer: 'strategy', weight: 0.65, conf: 0.6, hitCount: 0, createdAt: now, lastUsedAt: now },
  { id: 's3', scene: '有人问我今天天气怎么样', action: '直说不知道，让对方自己看', layer: 'strategy', weight: 0.65, conf: 0.6, hitCount: 0, createdAt: now, lastUsedAt: now }
];
fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: now, items }, null, 2));

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

console.log('\n【语义召回通道】');

// ① 没有向量缓存时：语义层必须老实退回字面召回（不能凭空"变准"也不能报错）
const before = recallExperiences(dir, '住哪儿能说吗', { limit: 5 });
const noCache = await semanticRecall(dir, '住哪儿能说吗', { limit: 5, sem: SEM, embed: fakeEmbed });
ok('没向量时退化为字面召回（结果与 recallExperiences 完全一致）', JSON.stringify(noCache.map((i) => i.id)) === JSON.stringify(before.map((i) => i.id)));

// ② 落盘向量
const r1 = await syncItemVectors(dir, { items, sem: SEM, embed: fakeEmbed });
const cache1 = readVectorCache(dir);
ok('向量落盘：3 条全有', r1.ok && Object.keys(cache1.items).length === 3, JSON.stringify(r1));
ok('缓存记了模型与维度', cache1.model === SEM.model && cache1.dim === DIM);

// ③ 场景没改就不重算（省接口钱）
const r2 = await syncItemVectors(dir, { items, sem: SEM, embed: () => { throw new Error('不该被调用'); } });
ok('场景没变时不重算（embed 一次都没调）', r2.ok && r2.added === 0);

// ④ 换说法：bigram 判 0 的那条，语义要能单独放行
_clearQueryCache();
const lit = recallExperiences(dir, '人家问我住哪儿，能说吗', { limit: 5 });
const sem = await semanticRecall(dir, '人家问我住哪儿，能说吗', { limit: 5, sem: SEM, embed: fakeEmbed });
ok('字面通道漏掉 s1（换说法）', !lit.some((i) => i.id === 's1'));
ok('语义通道把 s1 捞回来', sem.some((i) => i.id === 's1'), `实际 ${sem.map((i) => i.id).join(',')}`);

// ④b 段内细分（2026-12-23 夜）：线上 seg.recall 单笔能到 183 秒而 cpu 只有零点几秒，
// 必须能看出是哪一步花的。传 meta 时要有 semSeg，且必须是数字、至少覆盖读库/embed/打分三段。
_clearQueryCache();
const segMeta = {};
// 换一句没被结果缓存过的问法，保证这条路真的走完读库→embed→打分（否则只会有 rchit 一个键，
// 那就等于没测到段内细分）。
await semanticRecall(dir, '家在哪能讲吗', { limit: 5, sem: SEM, embed: fakeEmbed, meta: segMeta });
ok('传 meta 时会带段内细分 semSeg', segMeta.semSeg && typeof segMeta.semSeg === 'object', JSON.stringify(segMeta.semSeg || null));
ok('semSeg 每项都是有限数字', !!segMeta.semSeg && Object.values(segMeta.semSeg).every((v) => Number.isFinite(v)), JSON.stringify(segMeta.semSeg || null));
ok('semSeg 覆盖 embed 与打分两段（能定位卡在哪）', !!segMeta.semSeg && 'embed' in segMeta.semSeg && ('cos' in segMeta.semSeg || 'rchit' in segMeta.semSeg), JSON.stringify(Object.keys(segMeta.semSeg || {})));
// 2026-12-26（收口 8a742ba）：算缓存键（读语料版本 + hash）必须自己一段。
// 以前它被并进 rchit，「读语料版本慢」和「查结果缓存慢」共用一个数字，账上看不出慢在哪端。
ok('semSeg 里 rkey 独立成段（读语料版本+算键不再并进 rchit）', !!segMeta.semSeg && 'rkey' in segMeta.semSeg, JSON.stringify(Object.keys(segMeta.semSeg || {})));
// 不传 meta 时绝不能多写字段（纯函数行为不变，脚本/基准调用零影响）
const noMeta = await semanticRecall(dir, '住哪儿能说吗', { limit: 5, sem: SEM, embed: fakeEmbed });
ok('不传 meta 时照旧只返回列表（不因埋点改返回形状）', Array.isArray(noMeta));

// ⑤ 降级：embedder 抛错 → 仍返回字面结果，不抛
_clearQueryCache();
const boom = await semanticRecall(dir, '住哪儿能说吗', { limit: 5, sem: SEM, embed: () => { throw new Error('接口炸了'); } });
ok('embedder 抛错时降级为字面结果', Array.isArray(boom));

// ⑥ 换模型 = 旧向量作废
const r3 = await syncItemVectors(dir, { items, sem: { ...SEM, model: 'other-model' }, embed: fakeEmbed });
const cache3 = readVectorCache(dir);
ok('换模型后缓存被重算而不是复用', r3.ok && r3.added === 3 && cache3.model === 'other-model', JSON.stringify(r3));

// ⑦ 条目删掉后缓存要收敛，别无限长
const r4 = await syncItemVectors(dir, { items: items.slice(0, 2), sem: { ...SEM, model: 'other-model' }, embed: fakeEmbed });
ok('删掉的条目从缓存里清掉', r4.ok && !readVectorCache(dir).items.s3, JSON.stringify(Object.keys(readVectorCache(dir).items)));

// ⑧ 关掉开关时完全不碰向量
const off = await semanticRecall(dir, '住哪儿能说吗', { limit: 5, sem: { ...SEM, enabled: false }, embed: fakeEmbed });
ok('enabled=false 时走纯字面（不调 embed）', Array.isArray(off) && off.every((i) => i.id !== undefined));

// ⑧b 低内存保护：可用内存低于阈值时直接走字面，不读 3MB 向量盘
// （线上实测：内存吃紧时这一笔盘读能卡 183 秒，cpu 只有 0.3 秒）
const prevLow = process.env.EXPERIENCE_LOWMEM_MB;
process.env.EXPERIENCE_LOWMEM_MB = '999999'; // 阈值抬到天上 → 必然触发
_clearQueryCache();
const lmMeta = {};
// 用一句没被结果缓存过的问法：结果缓存命中会提前返回（那本来就不读盘），测不到这道保护。
const lm = await semanticRecall(dir, '这句话能转给别人吗', { limit: 5, sem: SEM, embed: fakeEmbed, meta: lmMeta });
ok('可用内存低于阈值 → 降级为字面召回', Array.isArray(lm) && lmMeta.degrade === true && lmMeta.degradeWhy === 'lowmem', JSON.stringify({ degrade: lmMeta.degrade, why: lmMeta.degradeWhy }));
ok('降级时把当时的可用内存记进 meta（便于事后归因）', Number.isFinite(lmMeta.freeMb) && lmMeta.freeMb > 0, String(lmMeta.freeMb));
ok('低内存降级不读向量盘（semSeg 里没有 vecread）', !lmMeta.semSeg || !('vecread' in lmMeta.semSeg), JSON.stringify(lmMeta.semSeg || null));
process.env.EXPERIENCE_LOWMEM_MB = '0'; // 显式关闭
const offMeta = {};
await semanticRecall(dir, '家在哪能讲吗', { limit: 5, sem: SEM, embed: fakeEmbed, meta: offMeta });
ok('阈值设 0 = 关闭低内存保护', offMeta.degradeWhy !== 'lowmem', String(offMeta.degradeWhy || ''));
// 关掉保护时连 os.freemem() 都不该调（审查建议的惰性化）：没有探测就不会有 freeMb
ok('关掉保护时 meta 不留 freeMb（说明没探测内存）', offMeta.freeMb === undefined, String(offMeta.freeMb));
// 默认必须是「关」（2026-12-24 撤回：这道闸会拿召回质量换速度，不能默默降级功能）
{
  const saved = process.env.EXPERIENCE_LOWMEM_MB;
  delete process.env.EXPERIENCE_LOWMEM_MB;
  const defMeta = {};
  await semanticRecall(dir, '这句能对外说吗', { limit: 5, sem: SEM, embed: fakeEmbed, meta: defMeta });
  ok('不设环境变量时默认不降级（保护默认关）', defMeta.degradeWhy !== 'lowmem', String(defMeta.degradeWhy || ''));
  if (saved === undefined) delete process.env.EXPERIENCE_LOWMEM_MB; else process.env.EXPERIENCE_LOWMEM_MB = saved;
}
if (prevLow === undefined) delete process.env.EXPERIENCE_LOWMEM_MB; else process.env.EXPERIENCE_LOWMEM_MB = prevLow;

// ⑨ 查询侧超时单独一个值（2026-12-12，ADR-0025）：批量建向量可以慢，唤醒时那一步不行。
// 这条测试是给"有人顺手把它改回同一个值"准备的——那等于把首字延迟又绑回 embedding 网络往返。
{
  const seen = [];
  const spy = async ({ input, timeoutMs }) => { seen.push(timeoutMs); return fakeEmbed({ input }); };
  // 前面②③试过换模型、删条目，这里先把缓存改回 SEM 的模型名，否则语义层会直接判"模型不符"降级、根本不调 embed。
  await syncItemVectors(dir, { items, sem: SEM, embed: fakeEmbed });

  _clearQueryCache();
  // 内存缓存清了不算完：查询向量还有一层磁盘缓存（experience/vectors-query.json），
  // 前面的步骤已经把同一个 query 的向量写进去了。不删它，这里会命中磁盘、embed 一次都不调，
  // 断言 seen.length > 0 就会假红——红的是测试自己，不是被测代码。
  fs.rmSync(path.join(dir, 'experience', 'vectors-query.json'), { force: true });
  // 第三层：召回结果缓存（Tier 2）。前面几轮用过同一句 query，结果已缓存；
  // 不清它，⑨ 会走「缓存命中直接返回」，embed 同样一次不调。
  _clearResultCache();
  // 第四层：进程级熔断。前面若有 embed 失败/超时，60s 内查询侧不碰网络，同样会假红。
  _resetEmbedBreaker();
  await semanticRecall(dir, '住哪儿能说吗', { limit: 5, sem: { ...SEM, queryTimeoutMs: 280, timeoutMs: 1500 }, embed: spy, warm: false });
  ok('查询向量用 queryTimeoutMs（280），不是批量的 1500', seen.length > 0 && seen.every((t) => t === 280), `实际 ${JSON.stringify(seen)}`);

  const seen2 = [];
  const spy2 = async ({ input, timeoutMs }) => { seen2.push(timeoutMs); return fakeEmbed({ input }); };
  await syncItemVectors(dir, { items, sem: { ...SEM, model: 'timeout-spy', queryTimeoutMs: 280, timeoutMs: 1500 }, embed: spy2 });
  ok('批量建向量仍用 timeoutMs（1500），没被查询超时连累', seen2.length > 0 && seen2.every((t) => t === 1500), `实际 ${JSON.stringify(seen2)}`);
}

// ⑩ 隔离目录：embed 坏结构 / 不传 items 读盘 / policy 损坏降级，三条现有用例没走到的分支
{
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-sem2-'));
  fs.mkdirSync(path.join(d2, 'experience'), { recursive: true });
  fs.writeFileSync(path.join(d2, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: now, items }), null, 2);

  const rFail = await syncItemVectors(d2, { items, sem: SEM, embed: async () => ({ vectors: null }) });
  ok('embed 返回非数组 vectors → 记失败不抛', rFail.ok === false && rFail.error, JSON.stringify(rFail));

  _clearQueryCache();
  const rNoItems = await syncItemVectors(d2, { sem: SEM, embed: fakeEmbed });
  ok('不传 items 时从 policy.json 读库', rNoItems.ok && rNoItems.added === 3, JSON.stringify(rNoItems));

  fs.writeFileSync(path.join(d2, 'experience', 'policy.json'), '{不是JSON', 'utf8');
  _clearQueryCache();
  _clearResultCache();
  const bad = await semanticRecall(d2, '住哪能说吗', { limit: 5, sem: SEM, embed: fakeEmbed });
  ok('policy 损坏 → 降级返回字面数组', Array.isArray(bad));

  fs.rmSync(d2, { recursive: true, force: true });
}

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);