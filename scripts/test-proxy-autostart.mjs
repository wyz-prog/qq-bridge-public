// scripts/lib/proxy-autostart.mjs 的单测：探端口 / 已就绪直接返回 / 入口缺失明确上报。
// 不测「真把客户端拉起来」那条：会弹窗且要等 20 秒以上，属于手工实测（见工作日志）。
import net from 'node:net';
import { ensureProxyReady, portOpen, isNetworkFailure } from '../scripts/lib/proxy-autostart.mjs';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`);
}

// 用系统分配的空闲端口：不写死 28089，免得撞上本机真在跑的代理（CI 上也更稳）
const srv = net.createServer((c) => c.end());
await new Promise((res) => srv.listen(0, '127.0.0.1', res));
const livePort = srv.address().port;
await new Promise((res) => srv.close(res));
const livePortDead = livePort;

// 1) 端口探测：没人监听 → false
ok('portOpen：空端口返回 false', (await portOpen('127.0.0.1', livePortDead, 300)) === false);

// 2) 有人监听 → true
const srv2 = net.createServer((c) => c.end());
await new Promise((res) => srv2.listen(0, '127.0.0.1', res));
const openPort = srv2.address().port;
ok('portOpen：已监听返回 true', (await portOpen('127.0.0.1', openPort, 300)) === true);

// 3) ensureProxyReady：端口已在 → ok 且 started=false、零等待
const r3 = await ensureProxyReady(`http://127.0.0.1:${openPort}`);
ok('ensureProxyReady：已在监听时直接返回', r3.ok === true && r3.started === false && r3.waitedMs === 0, JSON.stringify(r3));

await new Promise((res) => srv2.close(res));

// 4) ensureProxyReady：没监听 + 客户端路径不存在 → ok=false 且说清哪个路径，不卡住
const t4 = Date.now();
const r4 = await ensureProxyReady(`http://127.0.0.1:${livePortDead}`, { exe: 'D:/definitely-not-here/FastSurf.exe' });
const cost4 = Date.now() - t4;
const expectWhy = process.platform === 'win32' ? /definitely-not-here/ : /非 Windows/;
ok('ensureProxyReady：没入口/非 Windows 都要明确说清原因', r4.ok === false && expectWhy.test(r4.why), JSON.stringify(r4));
ok('ensureProxyReady：入口不存在时不该等轮询', cost4 < 1500, `耗时 ${cost4}ms`);

// 5) 代理地址非法 → 明确报错而不是抛
const r5 = await ensureProxyReady('not-a-url');
ok('ensureProxyReady：坏地址返回 ok=false', r5.ok === false && /解析不了/.test(r5.why), JSON.stringify(r5));

// 6) 网络类失败识别：真事故那一条必须算网络失败，认证失败不能算（否则会白等代理 25s）
ok('isNetworkFailure：schannel 被掐断算网络失败', isNetworkFailure({ stderr: "fatal: unable to access 'https://github.com/x/y.git/': schannel: server closed abruptly (missing close_notify)" }) === true);
ok('isNetworkFailure：Connection reset 算网络失败', isNetworkFailure({ stderr: 'fatal: the remote end hung up unexpectedly: Connection reset by peer' }) === true);
ok('isNetworkFailure：认证失败不算网络失败', isNetworkFailure({ stderr: 'fatal: Authentication failed for https://github.com/x/y.git/' }) === false);
ok('isNetworkFailure：空输出不算网络失败', isNetworkFailure({}) === false);
ok('isNetworkFailure：非零退出但原因是钩子/权限，不误判', isNetworkFailure({ stderr: 'remote: Permission to x/y.git denied to z.' }) === false);

// 7) 2026-12-23 关掉自动拉起：端口没监听 + 客户端存在 → 默认只报原因、绝不 spawn（用户要求不弹窗）
//    用「自己这台 node」当假客户端路径，确保「入口存在」这一关过得去，走到开关判断。
{
  const oldEnv = process.env.DSH_PROXY_AUTOSTART;
  delete process.env.DSH_PROXY_AUTOSTART;
  const r7 = await ensureProxyReady(`http://127.0.0.1:${livePortDead}`, { exe: process.execPath, waitMs: 1500 });
  // 2026-12-23 修（CI 在 Linux 上红）：产品在非 Windows 上根本不会自启，直接短路报「非 Windows 不自启」，
  // 走到「自动拉起已关闭」那条文案要 Windows。原来只认 Windows 文案，Linux 干净检出必红。
  const why = String(r7.why);
  const offBySwitch = /自动拉起已关闭/.test(why);
  const offByPlatform = process.platform !== 'win32' && /非 Windows/.test(why);
  const whyOk = r7.ok === false && (offBySwitch || offByPlatform) && r7.started === undefined;
  ok('ensureProxyReady：默认不再自动拉起 FastSurf（只报原因）', whyOk, JSON.stringify(r7));
  if (oldEnv !== undefined) process.env.DSH_PROXY_AUTOSTART = oldEnv;
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fails.length) { fails.forEach((f) => console.log(`  ✗ ${f}`)); process.exit(1); }