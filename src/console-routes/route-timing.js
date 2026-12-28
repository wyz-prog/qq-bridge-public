// 控制台每路由耗时留痕（2026-12-27）。
//
// 为什么单独成模块：账号总览那次「点开某一块要等十几秒」，是全靠人肉读代码猜出来的
// （串行三次网络往返）。下一次哪块慢还得再猜一遍，这不叫排查，这叫碰运气。
// 但这段聚合逻辑放在 console-route-table.js 里会让那个文件超行数上限（892 > 826），
// 所以按 file-cap 闸给的解法①拆出来：派发链只负责回调，聚合与落盘在这里。
//
// 成本：每次请求一次 Date.now() + 一次 Map 自增；落盘失败静默，绝不影响请求。

const routeTimingAgg = new Map();
let routeTimingIo = null;
let routeTimingTimer = null;

// 纯函数：把一次耗时并进聚合表。拆出来是为了能单独测（不碰 IO、不碰进程）。
export function bumpRouteTiming(agg, pathname, ms, hit) {
  const key = String(pathname || '?');
  const cur = agg.get(key) || { n: 0, sumMs: 0, maxMs: 0, over1s: 0, miss: 0 };
  cur.n += 1;
  cur.sumMs += ms;
  if (ms > cur.maxMs) cur.maxMs = ms;
  if (ms >= 1000) cur.over1s += 1;
  if (!hit) cur.miss += 1;
  agg.set(key, cur);
  return cur;
}

// 纯函数：聚合表 → 可直接落盘的快照（avgMs 取整，便于人眼排）。
export function summarizeRouteTiming(agg) {
  const routes = {};
  for (const [k, v] of agg) {
    routes[k] = { ...v, avgMs: v.n > 0 ? Math.round(v.sumMs / v.n) : 0 };
  }
  return routes;
}

// 派发链只需要传 pair：计时、取值、留痕都在这里，主文件保持一行调用（file-cap 只剩 1 行余量）。
export async function withRouteTiming(scope, ctx, fn) {
  const t0 = Date.now();
  let hit = false;
  try { hit = await fn(); return hit; } finally { try { recordRouteTiming(scope, ctx, Date.now() - t0, hit); } catch { /* noop */ } }
}

function recordRouteTiming(scope, ctx, ms, hit) {
  // 只在第一次取到可用 scope 时存一份：每请求重复解构 fs/path/ROOT 是无谓的对象分配，
  // 而 scope 是外层闭包的活视图，进程生命周期内不变（重启会重新 import 本模块）。
  if (!routeTimingIo && scope && scope.fs && scope.path && scope.ROOT) {
    routeTimingIo = { fs: scope.fs, path: scope.path, ROOT: scope.ROOT };
  }
  bumpRouteTiming(routeTimingAgg, ctx?.url?.pathname, ms, hit);
  if (!routeTimingTimer) {
    routeTimingTimer = setInterval(flushRouteTiming, 30_000);
    if (typeof routeTimingTimer.unref === 'function') routeTimingTimer.unref();
  }
}

function flushRouteTiming() {
  if (!routeTimingIo || routeTimingAgg.size === 0) return;
  try {
    const { fs, path, ROOT } = routeTimingIo;
    const dir = path.join(ROOT, 'state');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'console-route-timing.json'),
      JSON.stringify({ at: new Date().toISOString(), routes: summarizeRouteTiming(routeTimingAgg) }, null, 2),
    );
  } catch { /* 留痕是附加物，写不进去就不写 */ }
}
