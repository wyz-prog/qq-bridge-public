// 图书馆索引的 stale-while-revalidate 口径单测（2026-12-27）。
//
// 为什么值得测：这条改动的全部收益是「过期时不阻塞」。判据写反（返回 undefined、
// 或者 fresh 也直接吃旧值）时，页面会白屏或者又变回干等几秒，而单看 HTTP 200 看不出来。
//
// 注意：KNOWLEDGE_ROOT 在 library-index.mjs 里是硬编码常量（不读环境变量），
// 所以这里不做「造一个假知识库」的隔离，而是直接测**不依赖库内容**的缓存口径：
// 同一引用 = 没重建、force 后不同引用 = 真重建。内容正确性由库侧别的用例负责。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeSwr } from '../scripts/lib/swr-cache.mjs';

const mod = await import('../scripts/library-index.mjs');

test('冷启动返回完整结构（有 projects，不是 undefined/空壳）', async () => {
  const r = await mod.buildLibrary({ force: true });
  assert.equal(typeof r, 'object');
  assert.ok(r && typeof r === 'object');
  assert.ok(Array.isArray(r.projects), 'projects 必须是数组');
  assert.ok(JSON.stringify(r).length > 100, '结构不能是空对象');
});

test('TTL 内重复调用直接命中缓存：返回同一对象引用，说明没重建', async () => {
  const a = await mod.buildLibrary();
  const b = await mod.buildLibrary();
  assert.equal(a, b, 'TTL 内应返回同一个对象引用');
});

test('force:true 仍然强制重建：返回新对象', async () => {
  const a = await mod.buildLibrary();
  const b = await mod.buildLibrary({ force: true });
  assert.notEqual(a, b, 'force 必须真的重建');
});

test('fresh:true 在已经有缓存时等价于「等重建完再返回」，不会拿到 undefined', async () => {
  const r = await mod.buildLibrary({ fresh: true });
  assert.equal(typeof r, 'object');
  assert.ok(Array.isArray(r.projects));
});

// 以下三项用假 build 直测 makeSwr 本身，不碰真实知识库。
// 起因：审查 a79b5cfb 挑出两处——force 会复用后台那次在跑的的重建、构建失败会静默返回 null。

test('force 不复用后台已发起的那次重建（否则「写库后复查」会看到过期数据）', async () => {
  let n = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const swr = makeSwr({
    ttlMs: 0, // 永不新鲜，必走后段
    build: async () => {
      n += 1;
      if (n === 1) await gate; // 第一次卡住，模拟后台重建还在跑
      return { n };
    },
  });

  const bg = swr(); // 过期且无缓存 -> 走冷启动分支，卡在 build 里
  const forced = swr({ force: true }); // 必须另起一次 build，不能等 bg
  release();
  const [bgR, forceR] = await Promise.all([bg, forced]);
  assert.equal(n, 2, 'force 应该真的又调了一次 build');
  assert.equal(forceR.n, 2);
  assert.ok(bgR);
});

test('冷启动构建失败必须抛错，不能返回 null 让调用方去读 .projects', async () => {
  const swr = makeSwr({ ttlMs: 1000, build: async () => { throw new Error('boom'); } });
  await assert.rejects(() => swr(), /boom/);
});

test('有过期旧值时构建失败保留旧值（不清缓存、不抛）', async () => {
  let fail = false;
  let n = 0;
  const swr = makeSwr({
    ttlMs: 0,
    build: async () => {
      n += 1;
      if (fail) throw new Error('boom');
      return { n };
    },
  });
  const first = await swr();
  fail = true;
  const second = await swr({ fresh: true }); // 等那次失败的重建跑完
  assert.equal(second, first, '失败时应继续返回旧值');
});
