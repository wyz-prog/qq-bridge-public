// 结构进度条：把「社交接口有多少已经搬出 bridge.js」变成一个可复算的数。
//
// 为什么需要它：结构维的门槛是「startConsoleServer 匿名处理器 < 5 000 行」，
// 而那个处理器现在还有 1 万行——按行数看，每搬 50 行几乎看不出变化，
// 于是「这刀有没有进展」只能靠感觉。这个脚本换一个可数的口径：
// **端点数**。已经由 src/console-routes-*.js 接管的社交端点 / 全部社交端点。
//
// 它不判红、不进 verify（第一版先观测，等口径稳定再决定要不要设棘轮）。
// 用法：
//   node scripts/route-modularity.mjs          打印明细
//   node scripts/route-modularity.mjs --json   只出 JSON（给 maint / 文档取数）
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const RE = /\/api\/[a-zA-Z0-9/_\-]+/g;

function pathsIn(file) {
  const s = fs.readFileSync(file, 'utf8');
  return new Set((s.match(RE) || []).map((p) => p.replace(/\/$/, '')));
}

const routesDir = path.join(ROOT, 'src');
const external = new Map(); // 端点 → 模块
for (const f of fs.readdirSync(routesDir).sort()) {
  if (!/^console-routes-.*\.js$/.test(f)) continue;
  for (const p of pathsIn(path.join(routesDir, f))) {
    // 裸前缀不是端点
    if (p === '/api/socialV2' || p === '/api') continue;
    if (!external.has(p)) external.set(p, f);
  }
}

const inBridge = pathsIn(path.join(ROOT, 'src', 'bridge.js'));

// 只看社交族：结构维的问题全在 socialV2 这一坨
const isSocial = (p) => p.startsWith('/api/socialV2/');
const ext = [...external.keys()].filter(isSocial).sort();
const rest = [...inBridge].filter(isSocial).sort();
const total = ext.length + rest.length;
const ratio = total ? ext.length / total : 0;

const out = {
  external: ext.length,
  remaining: rest.length,
  total,
  ratio: Number((ratio * 100).toFixed(1)),
  modules: {},
  remainingPaths: rest,
};
for (const p of ext) {
  const m = external.get(p);
  out.modules[m] = (out.modules[m] || 0) + 1;
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`【端点模块化率】${ext.length}/${total} = ${out.ratio}%`);
  console.log('  已搬出：');
  for (const [m, n] of Object.entries(out.modules).sort((a, b) => b[1] - a[1])) {
    console.log(`    ${m}  ${n} 个`);
  }
  console.log(`  bridge.js 内还剩 ${rest.length} 个社交端点`);
  console.log('  （口径：只数路径字面量，不算同名重复；裸 /api/socialV2 前缀不计）');
}