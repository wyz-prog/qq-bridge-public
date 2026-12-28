// DSH 鉴权适配回归测试（0.1.7 起）。
//
// 为什么需要这个测试：桥接过去靠「从 ~/.dsh/guard/logs/server-*.out.log 里读
// `?token=`」来拿 DSH 的进程启动 token。DSH 0.1.7 把那个 token 改成
// processLaunchToken() 现生成的 32 字节随机数（只在内存 WeakMap 里，不落盘、
// 不可推导），而 guard 插件退役后也没有启动器再把 stdout 重定向到那个目录 ——
// 于是自动发现会读到**上一个进程的陈旧 token**，换 Cookie 得到 401，
// 整个桥接静默失联。
//
// 现方案：用 ~/.dsh/.credentials.yaml 里持久化的
// `client-connection/browser-session` 签名密钥离线铸造会话 Cookie（见
// src/dsh-client.js）。本测试断言这条路在真实运行的 DSH 上确实通，
// 并且陈旧 token 确实不通（防止有人把发现逻辑改回去而不自知）。
//
// 用法：node scripts/test-dsh-auth.mjs   （需要 DSH 正在运行）
import {
  NodeApiClient, discoverDshLaunchToken, discoverDshSessionCookie,
  readBrowserSessionSecret, resolveDshHome, mintBrowserSessionCookie, isLoopbackBase
} from '../src/dsh/dsh-client.js';
import fs from 'node:fs';

// DSH 每次重启都会换端口（见 archive/08），硬编码端口必然在端口变了后失败。
// 优先用环境变量，其次读本机 config.json 的 dsh.baseUrl（与 detect-dsh-port 同步），
// 最后才 fallback 到 3080。
function resolveDshBase() {
  if (process.env.DSH_BASE_URL) return process.env.DSH_BASE_URL;
  try {
    const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
    if (cfg?.dsh?.baseUrl) return cfg.dsh.baseUrl;
  } catch {}
  return 'http://127.0.0.1:3080';
}
const BASE = resolveDshBase();

let pass = 0;
let fail = 0;
const results = [];
function check(label, cond, extra = '') {
  if (cond) { pass += 1; results.push(`OK   ${label}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; results.push(`FAIL ${label}${extra ? ' — ' + extra : ''}`); }
  return cond;
}

// ── 纯函数层（不需要 DSH 在线）────────────────────────────────────────────
check('isLoopbackBase 认回环', isLoopbackBase('http://127.0.0.1:3080') === true);
check('isLoopbackBase 拒非回环', isLoopbackBase('http://10.0.0.5:3080') === false);

const secret = readBrowserSessionSecret();
// 干净检出 / CI 上没有 ~/.dsh，读不到密钥是**环境缺失**不是产品缺陷：
// 这里必须 SKIP。2026-12-20 之前它写的是 check()=FAIL，于是这份测试只在本机能过，
// 一登记进覆盖率清单就把 CI 打红（run 50595611550 not ok 45）。凡断言"本机存在的事实"的段落，一律 SKIP 收口。
if (!secret) {
  results.push(`SKIP  签名密钥（${resolveDshHome()} 下没有 browser-session，本机才有，CI 跳过）`);
} else {
  check('读到 browser-session 签名密钥（32 字节）', secret.byteLength === 32, `${secret.byteLength} bytes`);
}

if (secret) {
  // Cookie 的形状必须与服务端 decodeCookie/isAuthenticated 的校验一致：
  //   name = 'dsh-auth-' + base64url(sha256(authority))
  //   value = v1.<base64url(json payload)>.<base64url(hmac-sha256)>
  const cookie = mintBrowserSessionCookie(BASE, secret);
  const [name, value] = cookie.split('=');
  const parts = value.split('.');
  check('Cookie 名以 dsh-auth- 开头', name.startsWith('dsh-auth-'));
  check('Cookie 值形如 v1.<body>.<sig>', parts.length === 3 && parts[0] === 'v1');
  const payload = JSON.parse(Buffer.from(parts[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8'));
  check('payload.authority 等于 baseUrl 的 authority', payload.authority === new URL(BASE).host, payload.authority);
  check('payload 有效期为正且不超过 30 天上限', payload.expiresAt > payload.issuedAt && (payload.expiresAt - payload.issuedAt) <= 30 * 86400000);
}

// ── 端到端（需要 DSH 在线）────────────────────────────────────────────────
// DSH 不在线（重启中 / 端口漂移）时跳过端到端校验，而非误报红。
let dshOnline = false;
try {
  const probe = await fetch(`${BASE}/api/status`, { signal: AbortSignal.timeout(3000) });
  dshOnline = probe.status < 600;
} catch { /* 探活失败即 DSH 不在线，下面走 SKIP 而非误报红 */ }
if (!dshOnline) {
  results.push(`SKIP 端到端（DSH 不在 ${BASE} 监听，跳过鉴权链路验证）`);
  console.log(results.join('\n'));
  console.log(`\n总计: ${pass} 通过, ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
}

const rpc = async (cookie, method, args) => {
  const res = await fetch(`${BASE}/api/${method}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'ta' + Math.random().toString(36).slice(2, 8), method, payload: { args } })
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const cookie = discoverDshSessionCookie(BASE);
if (!check('铸造出会话 Cookie', Boolean(cookie))) {
  console.log(results.join('\n'));
  console.log(`\n总计: ${pass} 通过, ${fail} 失败`);
  process.exit(1);
}

let st = await rpc(cookie, 'settings/describe', {});
// 审查 08ab617 的建议（照做）：503 先当瞬时抖动 —— 隔 1 秒用同一个 Cookie 再打一次，
// 仍 503 才进下面的分流。DSH 正在索引/重启时一次抖动就把鉴权链路判成坏的，是误报。
if (st.status === 503) {
  await new Promise((r) => setTimeout(r, 1000));
  st = await rpc(cookie, 'settings/describe', {});
}
// 2026-12-27：DSH 在线（/api/status 通）但 settings 子系统还没就绪时会回 503（重启中/索引中，
// 覆盖率闸 73 个脚本并发跑也会撞上）。那是 DSH 侧状态，不是桥接鉴权缺陷，按环境缺失 SKIP 而不是 FAIL——
// 与上面「DSH 不在线就 SKIP」同一口径，否则每次 DSH 重启都会把这道闸打红。
if (st.status === 503) {
  // 审查 e256d37 的建议（照做）：503 有两种来源，得先分开再决定 SKIP。
  //   ① DSH 侧没就绪（重启中/索引中/并发压力）—— 不带 Cookie 也一样 503，这是环境缺失；
  //   ② 我们自己的 Cookie 有问题 —— 不带 Cookie 反而通（或回 401），说明这道闸该红，不能 SKIP 糊过去。
  // 以前不分这两者，等于「只要看到 503 就放行」，Cookies 烂掉也能装绿。
  const anon = await rpc('', 'settings/describe', {});
  if (anon.status === 503) {
    results.push('SKIP  settings/describe 返回 503（不带 Cookie 也一样，DSH 该子系统未就绪），本条与后续端到端校验跳过');
    console.log(results.join('\n'));
    console.log(`\n总计: ${pass} 通过, ${fail} 失败（部分 SKIP）`);
    process.exit(0);
  }
  results.push(`FAIL  带 Cookie 回 HTTP ${st.status}，不带 Cookie 回 HTTP ${anon.status}：鉴权链路自身有问题，不是环境未就绪`);
  console.log(results.join('\n'));
  console.log(`\n总计: ${pass} 通过, ${fail + 1} 失败`);
  process.exit(1);
}
check('铸造的 Cookie 能过鉴权（settings/describe）', st.status === 200 && st.body?.result?.ok === true, `HTTP ${st.status}`);

const ap = await rpc(cookie, 'agentPresets/list', {});
const presets = ap.body?.result?.value?.presets?.map((p) => p.id) ?? [];
check('agentPresets/list 可达', ap.status === 200 && presets.length > 0, presets.join(', '));

// NodeApiClient 走真实路径：不传 token、不显式配置 → 应当自动铸造。
const client = new NodeApiClient(BASE, 15000, { tokenExplicit: false });
const viaClient = await client.callUnary('settings/describe', {});
check('NodeApiClient 无 token 也能鉴权', viaClient.result?.ok === true);
check('NodeApiClient 走的是 minted 策略', client._strategy === 'minted', String(client._strategy));

// 回归：remote.mux 流结束（WS 抖动 / DSH 重启 / 服务端回收）会调用 invalidateAuth()，
// 那是**常态事件**。曾经这里会顺手把策略钉到 launch token 上，于是一次普通断线就让
// 客户端永久改用日志里那个过期 token，此后所有 RPC 401，QQ 消息全部静默堆积。
for (let i = 0; i < 3; i += 1) {
  client.invalidateAuth();
  const again = await client.callUnary('settings/describe', {});
  if (!check(`invalidateAuth() 第 ${i + 1} 次后仍走铸造策略`, again.result?.ok === true && client._strategy === 'minted', String(client._strategy))) break;
}

// 铸造的 Cookie 必须能在「到期前主动重铸」——1 小时有效期，没有到期跟踪的话
// 每小时都会先撞一次 401 才恢复。
const firstCookie = client.cookie;
client._cookieExpiresAt = Date.now() - 1; // 假装已过期
const refreshed = await client.callUnary('settings/describe', {});
check('Cookie 过期后自动重铸并继续可用', refreshed.result?.ok === true && client.cookie !== firstCookie, `strategy=${client._strategy}`);

// 陈旧 token 必须失败：证明「读日志」这条老路已经不成立，
// 也防止有人误以为它还在工作。
const stale = discoverDshLaunchToken();
if (stale) {
  const res = await fetch(`${BASE}/?token=${stale}`, { redirect: 'manual' });
  check('日志里的陈旧 token 换 Cookie 失败（老路径确已失效）', res.status !== 303, `HTTP ${res.status}`);
} else {
  results.push('SKIP 日志里没有可发现的 token（若启动器不再记日志，这是预期结果）');
}

console.log(results.join('\n'));
console.log(`\n总计: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
