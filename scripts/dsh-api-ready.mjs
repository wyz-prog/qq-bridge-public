// DSH 真的能用吗？——重启后的就绪判据。
//
// 为什么要有它
// ------------
// `dsh-restart-safe.ps1` 原来只看 boot-timeline 的「ACTIVE n / 共 m 个启用 entry（未就绪 k）」。
// 这条判据回答的是「插件树加载到第几个了」，**不回答「/api/* 能不能用」**。
// 2026-12-28 实测两次踩同一个坑：`authentication-token` 因凭据锁没抢到而没注册宿主鉴权钩子，
// DSH 按 fail-closed 把所有 /api/* 一律回 `503 {"error":"authentication unavailable"}`，
// 但 entry 计数已经是 285/286（唯一未就绪的 remote-connection 与鉴权无关），
// 脚本于是判「就绪（带警告）」并 exit 0 —— 桥接侧 `dshReady=False`、消息只入队不投递，
// 表现就是「发消息她不理」。判据必须落在**能力**上，不是落在**计数**上。
//
// 判什么
// ------
// 用与生产代码同一条路（`.credentials.yaml` 里的 browser-session 签名密钥离线铸 Cookie），
// 向 DSH 的 RPC 网关发一条真实调用，要求**拿到 `{type:'server-response', result:{...}}` 信封**。
// 这一步同时验证三件事：端口找对了、鉴权钩子注册了、RPC 网关在服务。
// 503 `authentication unavailable` 会被判不通过（fail-closed 的意义就在于它就该被拦）。
//
// 用法
// ----
//   node scripts/dsh-api-ready.mjs            # exit 0 = 能用，exit 1 = 不能用
//   node scripts/dsh-api-ready.mjs --json     # 机器可读，供 PowerShell 解析
//   node scripts/dsh-api-ready.mjs --base=http://127.0.0.1:56876
import { resolveDshApiPort, discoverDshSessionCookie } from '../src/dsh/dsh-client.js';

/** 探测用的 RPC 端点：只读、无副作用、三端（0.2.x/0.3.x）都有。注意是斜杠式，不是点号。 */
const ENDPOINT = 'settings/describe';

const args = process.argv.slice(2);
const wantJson = args.includes('--json');
const baseArg = args.find((a) => a.startsWith('--base='))?.slice('--base='.length);

function report(ok, detail) {
  if (wantJson) {
    process.stdout.write(JSON.stringify({ ok, ...detail }) + '\n');
  } else {
    process.stdout.write((ok ? 'ready' : 'not-ready') + `  ${detail.reason}\n`);
  }
  process.exit(ok ? 0 : 1);
}

const port = baseArg ? null : await resolveDshApiPort();
if (!baseArg && !port) {
  report(false, { reason: '没找到 DSH 的监听端口（DSH 没起？）', port: null });
}

const base = baseArg || `http://127.0.0.1:${port}`;
const cookie = discoverDshSessionCookie(base);
if (!cookie) {
  report(false, { reason: '铸不出会话 Cookie（.credentials.yaml 里没有可用的 browser-session 密钥）', port, base });
}

let response;
try {
  response = await fetch(`${base}/api/${ENDPOINT}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'ready-' + Math.random().toString(36).slice(2, 8),
      method: ENDPOINT,
      payload: { args: {} },
    }),
    signal: AbortSignal.timeout(8000),
  });
} catch (error) {
  report(false, { reason: `连不上 ${base}：${error.message}`, port, base });
}

const status = response.status;
const text = await response.text().catch(() => '');

// 503 authentication unavailable 是 fail-closed 的指纹，单独给一句人话。
if (status === 503 && /authentication unavailable/i.test(text)) {
  report(false, { reason: '503 authentication unavailable —— 宿主鉴权钩子没注册（多半是凭据锁没抢到）', port, base, status });
}
if (status !== 200) {
  report(false, { reason: `/api/${ENDPOINT} 回了 ${status}：${text.slice(0, 160)}`, port, base, status });
}

let body;
try {
  body = JSON.parse(text);
} catch {
  report(false, { reason: `/api/${ENDPOINT} 回的不是 JSON：${text.slice(0, 160)}`, port, base, status });
}

// 网关的真信封：{ type: 'server-response', rpcId, result: { ok, value|error } }。
// 只有拿到它就说明鉴权与网关都在服务；result.ok 的具体值不重要（args 是空的）。
if (body?.type !== 'server-response' || body?.result === undefined) {
  report(false, { reason: `回的不是 RPC 信封：${text.slice(0, 160)}`, port, base, status });
}
if (body.result.ok === false && /authentication/i.test(JSON.stringify(body.result.error ?? ''))) {
  report(false, { reason: 'RPC 信封里报鉴权失败', port, base, status });
}

report(true, { reason: `端口 ${port ?? base}，RPC 网关与鉴权都在服务`, port, base, status });
