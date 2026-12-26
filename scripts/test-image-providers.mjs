// 生图 provider 路由判据（2026-12-10）：锁住「多路线声明 + 只派实装 + 冷却降级 + 配置路径正确」。
import assert from 'node:assert/strict';
import {
  IMAGE_PROVIDERS, listProviders, resolveRouting, planRoute, renderProviderGuide, DEFAULTS
} from '../src/autonomous/autonomous-image-providers-lib.js';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

check('声明 6 条路线：agnes/modelscope/zhipu/bailian 两条实装 + cloudflare 声明', () => {
  const ids = IMAGE_PROVIDERS.map((p) => p.id);
  // 2026-12-24：加了两档计费保底路线 bailian-turbo / bailian-plus，排在 zhipu 之后。
  assert.deepEqual(ids, ['agnes', 'cloudflare', 'modelscope', 'zhipu', 'bailian-turbo', 'bailian-plus']);
  // 2026-12-26：分组只看显式 free 字段，不再拿 needsKey 的中文文案、也不叠 id 前缀当判据——
  // 文案一改（加空格、换措辞）测试就会假红，而它要锁的是「哪两条是计费路线」这件事本身。
  // 注册表 6 条路线都显式给了 free（已核对：id 6 条 / free 6 条），所以单一判据就够。
  const isPaid = (p) => p.free === false;
  const free = IMAGE_PROVIDERS.filter((p) => !isPaid(p));
  assert.ok(free.every((p) => p.free === true), '免费路线应标 free');
  assert.ok(free.every((p) => p.recurring === true), '免费路线应是循环额度型');
  const paid = IMAGE_PROVIDERS.filter(isPaid);
  // 这一条同时钉住了「恰好两条计费路线」（deepEqual 比长度和内容），不用再单写 length 断言。
  assert.deepEqual(paid.map((p) => p.id).sort(), ['bailian-plus', 'bailian-turbo'], '计费路线就是百炼两档');
  assert.ok(paid.every((p) => p.free === false && p.recurring === false), '计费路线不该被当免费额度');
});
check('实装态是 agnes/modelscope/zhipu/bailian 两条，声明态是 cloudflare', () => {
  const active = IMAGE_PROVIDERS.filter((p) => p.status === 'active').map((p) => p.id);
  assert.deepEqual(active, ['agnes', 'modelscope', 'zhipu', 'bailian-turbo', 'bailian-plus']);
});
check('resolveRouting 读真实配置路径 draw.imageRouting', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['modelscope', 'agnes'] } } } } };
  const r = resolveRouting(cfg);
  assert.deepEqual(r.order, ['modelscope', 'agnes']);
  assert.deepEqual(r.deployed, ['modelscope', 'agnes']);
});
check('resolveRouting 也兼容旧路径 creative.imageRouting（向后兼容）', () => {
  const r = resolveRouting({ autonomous: { creative: { imageRouting: { order: ['agnes'] } } } });
  assert.deepEqual(r.order, ['agnes']);
});
check('resolveRouting 默认只派 agnes', () => {
  const r = resolveRouting({});
  assert.deepEqual(r.order, ['agnes']);
  assert.deepEqual(r.deployed, ['agnes']);
  assert.equal(r.fallbackOnError, true);
  assert.equal(r.cooldownMs, DEFAULTS.cooldownMs);
});
check('resolveRouting 过滤未知 provider，实装三条全进部署表', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['zhipu', 'unknown', 'agnes', 'modelscope'] } } } } };
  const r = resolveRouting(cfg);
  assert.deepEqual(r.order, ['zhipu', 'agnes', 'modelscope']);
  assert.deepEqual(r.deployed, ['zhipu', 'agnes', 'modelscope']);
});
check('resolveRouting 过滤声明态 cloudflare（未实装不派活）', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['cloudflare', 'agnes'] } } } } };
  const r = resolveRouting(cfg);
  assert.deepEqual(r.deployed, ['agnes'], '声明态 cloudflare 不该进部署表');
});
check('planRoute 默认返回 agnes', () => {
  const p = planRoute({});
  assert.equal(p.ok, true);
  assert.equal(p.provider, 'agnes');
  assert.deepEqual(p.chain, ['agnes']);
});
check('planRoute 多 provider 降级链：agnes → modelscope → zhipu', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['agnes', 'modelscope', 'zhipu'] } } } } };
  const p = planRoute(cfg);
  assert.equal(p.ok, true);
  assert.equal(p.provider, 'agnes');
  assert.deepEqual(p.chain, ['agnes', 'modelscope', 'zhipu']);
});
check('planRoute 前两条冷却后降级到 zhipu', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['agnes', 'modelscope', 'zhipu'] } } } } };
  const p = planRoute(cfg, { at: 1000, failures: { agnes: { until: 5000 }, modelscope: { until: 5000 } } });
  assert.equal(p.ok, true);
  assert.equal(p.provider, 'zhipu');
  assert.deepEqual(p.chain, ['zhipu']);
});
check('planRoute 全部冷却时 no-deployed-provider', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['agnes'] } } } } };
  const p = planRoute(cfg, { at: 1000, failures: { agnes: { until: 5000 } } });
  assert.equal(p.ok, false);
  assert.equal(p.reason, 'no-deployed-provider');
});
check('planRoute 冷却过期后恢复', () => {
  const cfg = { autonomous: { creative: { draw: { imageRouting: { order: ['agnes'] } } } } };
  const p = planRoute(cfg, { at: 6000, failures: { agnes: { until: 5000 } } });
  assert.equal(p.ok, true);
  assert.equal(p.provider, 'agnes');
});
check('renderProviderGuide 含全部路线且不泄露密钥', () => {
  const g = renderProviderGuide();
  for (const p of IMAGE_PROVIDERS) assert.ok(g.includes(p.id), `缺少 ${p.id}`);
  assert.ok(!/sk-[A-Za-z0-9]{8}/.test(g));
  assert.ok(!/ms-[A-Za-z0-9]{8}/.test(g));
});
check('listProviders 返回副本，改它不污染注册表', () => {
  const l = listProviders();
  l[0].status = 'hacked';
  assert.equal(IMAGE_PROVIDERS[0].status, 'active');
});

console.log(`\n结果 ${pass}/${pass + fail} 通过` + (fail ? `（${fail} 失败）` : ''));
process.exit(fail ? 1 : 0);
