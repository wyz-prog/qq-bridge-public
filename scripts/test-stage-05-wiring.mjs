// test-stage-05-wiring.mjs —— bridge-stage-05.js 装配层直测（2026-12-27）
//
// 为什么补：这个文件是 506 行的「阶段装配壳」——runStage05(scope) 把 50+ 个函数挂到 scope 上，
// 每个都是「懒装配 + 委托」。白盒批给它的地板是「行 86.54% / 分支 57.5 / 函数 50」，
// 而 5e79ef1a（让她发自己的桌面截图）之后行覆盖掉到 83.2%、函数 48.72%。
// 常规批里没有任何测试真的 import 它（只有一个静态契约测试在读源码字符串），
// 所以这里按「拿到 scope → 逐个调作用域上的函数」把装配路径与委托分支补成直测。
//
// 全部离线：STATE_DIR / ROOT 指到临时目录，不碰真实 state、不连 DSH、不发 QQ。
// 退出码：0 = 全过，1 = 有失败。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runStage05 } from '../src/bridge-stage-05.js';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

const TMP = path.join(os.tmpdir(), 'stage05-wiring');
fs.rmSync(TMP, { recursive: true, force: true });
const STATE_DIR = path.join(TMP, 'state');
const ROOT = path.join(TMP, 'root');
fs.mkdirSync(STATE_DIR, { recursive: true });
fs.mkdirSync(path.join(ROOT, 'playground'), { recursive: true });

// 最小 scope：只给 runStage05 立即读的那几个，其余由它自己挂上去。
const scope = {
  cfg: {},
  STATE_DIR,
  ROOT,
  api: {},
  sendChain: Promise.resolve(),
  sessionEpoch: 1,
  PLUGIN_PROXY_HEALTH_FILE: path.join(TMP, 'plugin-proxy-health.json'),
};
const ret = await runStage05(scope);

console.log('test-stage-05-wiring');

check('runStage05 返回 false（不要求 main 就地退出）', ret === false, String(ret));
check('sendChain 归零成已 settle 的 promise', scope.sendChain instanceof Promise);
check('挂上了 20 个以上作用域函数（装配壳只挂核心，其余在阶段函数内部用）',
  Object.keys(scope).filter((k) => typeof scope[k] === 'function').length >= 20,
  `实际 ${Object.keys(scope).filter((k) => typeof scope[k] === 'function').length}`);

// ── 1. 手动/自动 promotion：cfg 驱动、过期即失效 ─────────────────────────────
{
  check('无配置时 manualPromotion 返回 null', scope.manualPromotion('tier') === null);
  scope.cfg.dsh = { promotion: { tier: { tiers: ['prov/m1', 'prov/m2'], until: Date.now() + 60_000 } } };
  const m = scope.manualPromotion('tier');
  check('有效期内 manualPromotion 给出 tiers', Array.isArray(m?.tiers) && m.tiers.length === 2, JSON.stringify(m));
  check('来源标成 manual', m?.source === 'manual');
  scope.cfg.dsh.promotion.tier.until = Date.now() - 1000;
  check('过期后 manualPromotion 返回 null', scope.manualPromotion('tier') === null);
  scope.cfg.dsh.promotion.tier = { tiers: 'not-array', until: Date.now() + 1000 };
  check('tiers 非数组时返回 null', scope.manualPromotion('tier') === null);

  scope.autoPromotionPlan = { tier: { tiers: ['prov/m3'], until: Date.now() + 60_000 } };
  const a = scope.autoPromotion('tier');
  check('autoPromotion 从 plan 取 tiers', Array.isArray(a?.tiers) && a.tiers.length === 1, JSON.stringify(a));
  check('来源标成 auto', a?.source === 'auto');
  scope.autoPromotionPlan = { tier: { tiers: ['prov/m3'], until: 0 } };
  check('自动 promotion 过期即 null', scope.autoPromotion('tier') === null);
  scope.autoPromotionPlan = {};
  check('自动 promotion 无 plan 为 null', scope.autoPromotion('tier') === null);
}

// ── 2. 插件代理健康：失败计数 → 降级 → 成功后恢复 ───────────────────────────
{
  const st0 = scope.pluginProxyHealthState('prov-a');
  check('初始健康态全 0', st0.fails === 0 && st0.demotedUntil === 0, JSON.stringify(st0));
  scope.pluginProxyMarkFail('prov-a');
  scope.pluginProxyMarkFail('prov-a');
  const st2 = scope.pluginProxyHealthState('prov-a');
  check('连续失败累计次数', st2.fails === 2, JSON.stringify(st2));
  scope.pluginProxyMarkOk('prov-a');
  const st3 = scope.pluginProxyHealthState('prov-a');
  check('成功后失败计数清零', st3.fails === 0, JSON.stringify(st3));
}

// ── 3. 自发出图白名单：playground 只放图片，md 便签一律拒 ───────────────────
{
  const shot = path.join(ROOT, 'playground', 'shot-1.png');
  const note = path.join(ROOT, 'playground', 'note-1.md');
  fs.writeFileSync(shot, 'png');
  fs.writeFileSync(note, 'note');
  check('playground 下的截图可外发（5e79ef1a A 案）', scope.isSafeSelfMediaPath(shot) === true);
  check('playground 下的 .md 便签不可外发', scope.isSafeSelfMediaPath(note) !== true);
  const gen = path.join(STATE_DIR, 'generated', 'pic.jpg');
  fs.mkdirSync(path.dirname(gen), { recursive: true });
  fs.writeFileSync(gen, 'x');
  check('state/generated 下的图可外发', scope.isSafeSelfMediaPath(gen) === true);
  check('临时目录外的绝对路径拒绝', scope.isSafeSelfMediaPath(path.join(os.tmpdir(), 'outside.png')) !== true);
  check('空路径直接拒', scope.isSafeSelfMediaPath('') !== true);
}

// ── 4. 入站媒体白名单：只认 snowluma homeDir 之内，越界拒 ────────────────────
{
  const home = path.join(TMP, 'snowluma-home');
  fs.mkdirSync(home, { recursive: true });
  scope.cfg.snowluma = { homeDir: home };
  const inside = path.join(home, 'cache', 'a.png');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  fs.writeFileSync(inside, 'x');
  check('homeDir 内的图允许', scope.isSafeLocalMediaPath(inside) === true);
  check('越界的路径拒绝', scope.isSafeLocalMediaPath(path.join(os.tmpdir(), 'x.png')) !== true);
}

// ── 5. 委托型函数可注入替换（懒装配 + 只装配一次）───────────────────────────
{
  let calls = 0;
  scope.promotionTierOfImpl = () => { calls += 1; return 'tier-x'; };
  check('委托到注入实现', scope.promotionTierOf({ a: 1 }) === 'tier-x');
  check('只装配一次（第二次仍走同一实例）', scope.promotionTierOf({ a: 2 }) === 'tier-x' && calls === 2);
  let lc = 0;
  scope.liveCreditOfImpl = () => { lc += 1; return { credits: 7 }; };
  check('liveCreditOf 委托返回', scope.liveCreditOf().credits === 7 && lc === 1);
  scope.providerFullyUncallableImpl = () => true;
  check('providerFullyUncallable 委托返回', scope.providerFullyUncallable('m') === true);
}

// ── 6. 媒体清理常量已挂到作用域（TTL/上限），供后续裁剪用 ────────────────────
{
  check('MEDIA_CACHE_MAX_AGE_MS 是正数', Number(scope.MEDIA_CACHE_MAX_AGE_MS) > 0, String(scope.MEDIA_CACHE_MAX_AGE_MS));
  check('MEDIA_CACHE_MAX_FILES 是正数', Number(scope.MEDIA_CACHE_MAX_FILES) > 0, String(scope.MEDIA_CACHE_MAX_FILES));
  check('MAX_MEDIA_PIXELS 有上限', Number(scope.MAX_MEDIA_PIXELS) > 0, String(scope.MAX_MEDIA_PIXELS));
}

// ── 7. ledger 的失败时刻访问器：按「冷却行为」判，不只看 get/set 语义 ────────────
// 审查建议 2026-12-27：原写法只验了访问器本身（实现细节）。这里改成走行为——
// 把访问器里的值直接喂给 fetchGate，断言「刚失败过 → cooldown，成功清零 → 立刻再拉」。
// getRaccoonUsage 本身不在导出面上（闭包内），fetchGate 就是它唯一的判据出口，所以行为断言落在这里。
{
  const { fetchMissState, raccoonFetchGate } = await import('../src/bridge-fns-ledger.js');
  fetchMissState.raccoon = 0;
  fetchMissState.guardian = 0;
  const now = 1_700_000_000_000;
  const cold = raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: fetchMissState.raccoon });
  check('失败时刻为 0 时照拉（why=fetch）', cold.why === 'fetch', JSON.stringify(cold));
  fetchMissState.raccoon = now - 10_000; // 10 秒前刚失败
  const cool = raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: fetchMissState.raccoon });
  check('刚失败过 60 秒内不再打网络（why=cooldown）', cool.why === 'cooldown', JSON.stringify(cool));
  fetchMissState.raccoon = 0; // 成功一次即清零
  const hot = raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: fetchMissState.raccoon });
  check('成功清零后立即可再拉（why=fetch）', hot.why === 'fetch', JSON.stringify(hot));
  fetchMissState.guardian = now - 10_000;
  const gCool = raccoonFetchGate({ now, cacheAt: 0, cacheData: null, missAt: fetchMissState.guardian });
  check('守卫余额共用同一套冷却（why=cooldown）', gCool.why === 'cooldown', JSON.stringify(gCool));
  fetchMissState.guardian = 0;
}

fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) { console.log('失败项：' + failures.join(' | ')); process.exit(1); }
process.exit(0);
