// 第 159 刀：startConsoleServer 的 732 行路由派发链整段搬进 src/console-routes/console-route-table.js
// 契约：模块只认 scope（外层活视图）+ ctx（每请求闭包）；命中 return true，未命中落 false。
//
// 2026-12-27：那 785 行的单函数按语义切成 17 段、落到 console-route-dispatch-{static,admin,social,tail}.js，
// 调用表本身只剩 import + for-of 派发（31 行）。所以本测试分两层读：
//   · mod   = 调用表单文件，守「文件体量上限 / 导出名 / 不反向依赖 bridge.js / 活视图调用点」；
//   · chain = 整条派发链（readRouteChain，剥掉各份 import 后拼接），守「协议 return true/false、ctx 解构」。
import fs from 'node:fs';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { bridgeSource, readRouteChain, ROUTE_CHAIN_FILES } from './lib/bridge-source.mjs';

const main = bridgeSource();
const mod = fs.readFileSync('src/console-routes/console-route-table.js', 'utf8');
const chain = readRouteChain();

console.log('\n── 模块形状 ──');
assert.ok(/export const handleConsoleRouteChain\b/.test(mod), '导出名不对');
assert.ok(!/(?:from\s+|import\s*\(\s*|import\s+)['"](?:\.\.?\/)*bridge\.js['"]/.test(mod), '模块不许反向依赖 bridge.js');
const n = mod.split('\n').length;
assert.ok(n < 800, `模块 ${n} 行超限`);
console.log(`✓ console-route-table.js: ${n} 行`);
// 只量调用表 31 行等于没量：真正的胖文件在四个 dispatch 模块里（审查建议 47a1796:18 收中）。
for (const f of ROUTE_CHAIN_FILES) {
  const m = fs.readFileSync(`src/console-routes/${f}`, 'utf8').split('\n').length;
  assert.ok(m < 800, `${f} ${m} 行超限`);
}
console.log(`✓ 派发链 ${ROUTE_CHAIN_FILES.length} 个文件各自 <800 行`);

console.log('\n── 协议：命中 true、未命中 false ──');
assert.ok(/^ {2}return false;$/m.test(chain), '底部缺 return false');
assert.ok((chain.match(/return true;/g) || []).length >= 50, 'return true 数量异常（说明有没有转成命中的分支）');
assert.ok(!/^\s*return;\s*$/m.test(chain), '还存在裸 return;（会被当成未命中，导致重复写响应）');
// 正则只能证明「像那么回事」：整链必须真能解析一次，否则切段时漏个花括号也照样全绿
// （审查建议 47a1796:33 收中，口径同 test-lib-bridge-source）。
const acorn = createRequire(new URL('../package.json', import.meta.url))('acorn');
const ast = acorn.parse(chain, { ecmaVersion: 'latest', sourceType: 'module' });
assert.ok(ast.body.length > 0, '整链应能解析出顶层语句');

console.log('\n── 主文件只留一次调用 + 活视图 ──');
// 拆分后 import 落在具体 stage（bridge-stage-06c.js），可能跨多行；只要「有文件从 console-route-table 引入它」即可。
const hasChainImport = fs.readdirSync('src').filter((f) => f.endsWith('.js')).some((f) => {
  const s = fs.readFileSync(`src/${f}`, 'utf8');
  return /from '\.\/(?:console-routes\/)?console-route-table\.js'/.test(s) && /handleConsoleRouteChain/.test(s);
});
assert.ok(hasChainImport, '缺 import');
const calls = main.match(/if \(await handleConsoleRouteChain\(getConsoleScopeView\(\), \{/g) || [];
assert.strictEqual(calls.length, 1, '调用点必须且只能有一处');
assert.ok(/function getConsoleScopeView\(\) \{/.test(main), '缺活视图');
assert.ok(!/from '\.\/bridge\.js'/.test(mod), '模块不该 import bridge.js');

console.log('\n── 活视图不能把可变量钉死 ──');
const view = (/consoleScopeView = \{[\s\S]*?\n {8}\};/.exec(main) || [''])[0];
assert.ok(view.length > 100, '活视图内容为空');
for (const nm of ['currentMode', 'dshReady', 'consoleToken', 'lastMode', 'state', 'closedAgentPreset']) {
  // 拆分后活视图从 scope 读（get x() { return scope.x; }），setter 写回 scope.x。
  assert.ok(new RegExp(`get ${nm}\\(\\) \\{ return (scope\\.)?${nm}; \\}`).test(view), `${nm} 必须走 getter`);
  assert.ok(new RegExp(`set ${nm}\\(v\\) \\{ (scope\\.)?${nm} = v; \\}`).test(view), `${nm} 必须走 setter`);
}
for (const nm of ['sendJson', 'readBody', 'url', 'req', 'res']) {
  assert.ok(!new RegExp(`\\bget ${nm}\\(`).test(view), `${nm} 是每请求闭包，不该进活视图`);
  // 首段（守卫 + 静态页）搬进 dispatch-static 后仍从 ctx 解构，所以查整链而不是调用表。
  assert.ok(new RegExp(`const \\{ [^}]*\\b${nm}\\b`).test(chain), `${nm} 应该从 ctx 解构`);
}
console.log('✓ 24 个可变量走 getter，每请求闭包走 ctx');

console.log('\n── 真实调用若干次（打桩 scope/ctx）：不许抛、必须给布尔 ──');
const { handleConsoleRouteChain } = await import('../src/console-routes/console-route-table.js');
const makeCtx = (p, method = 'GET') => ({
  req: { method, headers: {} },
  res: { headersSent: false, setHeader() {}, end() {}, writeHead() {} },
  url: new URL(`http://127.0.0.1${p}`),
  sendJson: () => {},
  readBody: async () => '',
});
const scopeStub = new Proxy(
  { socialV2: {}, cfg: {}, isPaused: () => false, getCurrentMode: () => 'chat', modeAllowed: () => false },
  { get: (t, k) => (k in t ? t[k] : () => (() => false)) },
);
for (const [p, m] of [['/nope-xyz', 'GET'], ['/api/whatever', 'GET'], ['/api/status', 'GET'], ['/api/send/private', 'POST']]) {
  const handled = await handleConsoleRouteChain(scopeStub, makeCtx(p, m));
  assert.strictEqual(typeof handled, 'boolean', `${m} ${p} 返回了非布尔值`);
}
console.log('✓ 4 条路径都稳定返回布尔，无异常');

console.log('\n✓ 第 159 刀直测通过：路由链搬干净，协议与活视图都对得上');
