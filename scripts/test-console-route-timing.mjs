// 控制台每路由耗时留痕：聚合口径的单测。
// 只测纯函数（bumpRouteTiming / summarizeRouteTiming），不碰 IO、不启进程、不发请求。
// 为什么值得单独测：这份聚合是「下次哪块慢」的唯一数据源，
// 计数口径写错（比如 >=1000 写成 >1000、avgMs 用 maxMs 算）就会指向错的路由，比没有更糟。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bumpRouteTiming, summarizeRouteTiming, withRouteTiming } from '../src/console-routes/route-timing.js';

test('同一 path 的多次请求累加 n / sumMs，avgMs 取整', () => {
  const agg = new Map();
  bumpRouteTiming(agg, '/api/a', 100, true);
  bumpRouteTiming(agg, '/api/a', 201, true);
  const s = summarizeRouteTiming(agg);
  assert.equal(s['/api/a'].n, 2);
  assert.equal(s['/api/a'].sumMs, 301);
  assert.equal(s['/api/a'].avgMs, 151); // 150.5 四舍五入成 151
});

test('maxMs 记最大值而不是最后一次', () => {
  const agg = new Map();
  bumpRouteTiming(agg, '/api/b', 900, true);
  bumpRouteTiming(agg, '/api/b', 50, true);
  assert.equal(summarizeRouteTiming(agg)['/api/b'].maxMs, 900);
});

test('over1s 用 >=1000 判，正好 1000ms 也算慢', () => {
  const agg = new Map();
  bumpRouteTiming(agg, '/api/c', 999, true);
  bumpRouteTiming(agg, '/api/c', 1000, true); // 边界：等于 1000 必须计入
  assert.equal(summarizeRouteTiming(agg)['/api/c'].over1s, 1);
});

test('未命中（hit=false）单独计数，不影响耗时统计', () => {
  const agg = new Map();
  bumpRouteTiming(agg, '/api/d', 10, false);
  bumpRouteTiming(agg, '/api/d', 20, true);
  const d = summarizeRouteTiming(agg)['/api/d'];
  assert.equal(d.miss, 1);
  assert.equal(d.n, 2);
  assert.equal(d.avgMs, 15);
});

test('不同 path 各自独立记，不串味', () => {
  const agg = new Map();
  bumpRouteTiming(agg, '/x', 5, true);
  bumpRouteTiming(agg, '/y', 7, true);
  const s = summarizeRouteTiming(agg);
  assert.equal(s['/x'].n, 1);
  assert.equal(s['/y'].n, 1);
  assert.equal(s['/x'].avgMs, 5);
});

test('pathname 缺失时兜到 ? 键，不抛错', () => {
  const agg = new Map();
  bumpRouteTiming(agg, undefined, 3, true);
  assert.equal(summarizeRouteTiming(agg)['?'].n, 1);
});

test('空聚合表出空对象，不是 undefined', () => {
  assert.deepEqual(summarizeRouteTiming(new Map()), {});
});

test('withRouteTiming 原样透传 fn 的返回值（true/false 都算「命中了这条路由」）', async () => {
  const ctx = { url: { pathname: '/t/return' } };
  assert.equal(await withRouteTiming({}, ctx, async () => true), true);
  assert.equal(await withRouteTiming({}, ctx, async () => false), false);
});

test('withRouteTiming 里 fn 抛错必须原样往外抛（留痕绝不吃掉业务异常）', async () => {
  const ctx = { url: { pathname: '/t/throw' } };
  await assert.rejects(
    withRouteTiming({}, ctx, async () => { throw new Error('boom'); }),
    /boom/,
  );
});

test('withRouteTiming 在 scope 缺 fs/path/ROOT 时不写盘也不抛错', async () => {
  const ctx = { url: { pathname: '/t/noscope' } };
  await assert.doesNotReject(withRouteTiming({}, ctx, async () => true));
});

