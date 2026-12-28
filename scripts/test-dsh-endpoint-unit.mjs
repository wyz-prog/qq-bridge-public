// dsh-endpoint 直测：DSH home / 启动 token / 浏览器会话 Cookie 铸造 / 端口探测判据。
// 全部在 mkdtemp 临时目录与本地 http 服务器上跑，不碰真实 .dsh、不发外网请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  resolveDshHome, detectDshListeningPort, listDshListeningPorts, resolveDshApiPort,
  discoverDshLaunchToken, readBrowserSessionSecret, mintBrowserSessionCookie,
  discoverDshSessionCookie, isLoopbackBase, BROWSER_SESSION_KEY, MINTED_COOKIE_LIFETIME_MS,
} from '../src/dsh/dsh-endpoint.js';

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qq-dshep-'));
const withEnv = (name, value, fn) => {
  const before = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
};
const SECRET = Buffer.alloc(32, 7);
const b64url = (b) => Buffer.from(b).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const writeCreds = (home, record) => {
  const doc = { records: { [BROWSER_SESSION_KEY]: record } };
  fs.writeFileSync(path.join(home, '.credentials.yaml'), JSON.stringify(doc), 'utf8');
};
const goodRecord = () => ({ kind: 'grant', payload: { version: 1, secret: b64url(SECRET) } });

const serve = async (handler) => {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port, close: () => new Promise((r) => srv.close(r)) };
};

test('resolveDshHome：优先 DSH_HOME，缺省回落 ~/.dsh', () => {
  const home = tmpHome();
  assert.equal(withEnv('DSH_HOME', home, () => resolveDshHome()), home);
  assert.equal(withEnv('DSH_HOME', undefined, () => resolveDshHome()), path.join(os.homedir(), '.dsh'));
});

test('discoverDshLaunchToken：env 有效直接用；无效则扫 logs 目录；都没有返回空串', () => {
  const home = tmpHome();
  assert.equal(withEnv('DSH_LAUNCH_TOKEN', 'abcdefghijklmnop1234', () => discoverDshLaunchToken()), 'abcdefghijklmnop1234');
  // 太短不符合 /^[A-Za-z0-9_-]{16,}$/ → 落到日志扫描
  assert.equal(withEnv('DSH_LAUNCH_TOKEN', 'short', () => withEnv('DSH_HOME', home, () => discoverDshLaunchToken())), '');
  fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(home, 'logs', 'server-1.out.log'), 'listening on http://127.0.0.1:5000/?token=tok_from_logs_123\n', 'utf8');
  assert.equal(withEnv('DSH_HOME', home, () => discoverDshLaunchToken()), 'tok_from_logs_123');
  // guard/logs 兼容路径 + 无关文件名被过滤
  const home2 = tmpHome();
  fs.mkdirSync(path.join(home2, 'guard', 'logs'), { recursive: true });
  fs.writeFileSync(path.join(home2, 'guard', 'logs', 'other.txt'), 'token=nope', 'utf8');
  fs.writeFileSync(path.join(home2, 'guard', 'logs', 'server-9.log'), 'x?token=guard_tok_999', 'utf8');
  assert.equal(withEnv('DSH_HOME', home2, () => discoverDshLaunchToken()), 'guard_tok_999');
});

test('readBrowserSessionSecret：结构对才认，结构/长度/缺失一律 null', () => {
  const home = tmpHome();
  assert.equal(withEnv('DSH_HOME', home, () => readBrowserSessionSecret()), null, '文件不存在返回 null');
  writeCreds(home, goodRecord());
  const secret = withEnv('DSH_HOME', home, () => readBrowserSessionSecret());
  assert.ok(Buffer.isBuffer(secret));
  assert.equal(secret.byteLength, 32);
  assert.deepEqual([...secret], [...SECRET]);
  writeCreds(home, { kind: 'other', payload: { version: 1, secret: b64url(SECRET) } });
  assert.equal(withEnv('DSH_HOME', home, () => readBrowserSessionSecret()), null, 'kind 不是 grant');
  writeCreds(home, { kind: 'grant', payload: { version: 2, secret: b64url(SECRET) } });
  assert.equal(withEnv('DSH_HOME', home, () => readBrowserSessionSecret()), null, 'version 不是 1');
  writeCreds(home, { kind: 'grant', payload: { version: 1, secret: 'bad*secret' } });
  assert.equal(withEnv('DSH_HOME', home, () => readBrowserSessionSecret()), null, '非法字符');
  writeCreds(home, { kind: 'grant', payload: { version: 1, secret: b64url(Buffer.alloc(16, 1)) } });
  assert.equal(withEnv('DSH_HOME', home, () => readBrowserSessionSecret()), null, '长度不是 32 字节');
});

test('mintBrowserSessionCookie：名字绑 authority、载荷含 issuedAt/expiresAt，坏 baseUrl 抛错', () => {
  const baseUrl = 'http://127.0.0.1:3080';
  const cookie = mintBrowserSessionCookie(baseUrl, SECRET);
  assert.match(cookie, /^dsh-auth-[A-Za-z0-9_-]+=v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const [, payloadPart] = cookie.split('=v1.');
  const body = payloadPart.split('.')[0];
  const payload = JSON.parse(Buffer.from(body.replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8'));
  assert.equal(payload.version, 1);
  assert.equal(payload.authority, '127.0.0.1:3080');
  assert.equal(payload.expiresAt - payload.issuedAt, MINTED_COOKIE_LIFETIME_MS);
  const shortLived = mintBrowserSessionCookie(baseUrl, SECRET, { lifetimeMs: 1000 });
  const p2 = JSON.parse(Buffer.from(shortLived.split('=v1.')[1].split('.')[0].replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8'));
  assert.equal(p2.expiresAt - p2.issuedAt, 1000);
  assert.throws(() => mintBrowserSessionCookie('not-a-url', SECRET));
});

test('discoverDshSessionCookie：有密钥铸 Cookie，无密钥或坏地址返回空串', () => {
  const home = tmpHome();
  writeCreds(home, goodRecord());
  const cookie = withEnv('DSH_HOME', home, () => discoverDshSessionCookie('http://127.0.0.1:3080'));
  assert.match(cookie, /^dsh-auth-/);
  assert.equal(withEnv('DSH_HOME', home, () => discoverDshSessionCookie('bad-url')), '', '坏地址被 catch 成空串');
  const empty = tmpHome();
  assert.equal(withEnv('DSH_HOME', empty, () => discoverDshSessionCookie('http://127.0.0.1:3080')), '', '无密钥返回空串');
});

test('isLoopbackBase：本机回环三种写法为真，其他一律假', () => {
  for (const url of ['http://127.0.0.1:3080', 'http://localhost:1', 'http://a.localhost:1', 'http://[::1]:3080', 'http://127.9.9.9:x'.replace(':x', ':1')]) {
    assert.equal(isLoopbackBase(url), true, url);
  }
  for (const url of ['http://10.0.0.1:3080', 'http://example.com', 'not-a-url', '']) {
    assert.equal(isLoopbackBase(url), false, url || '(empty)');
  }
});

test('resolveDshApiPort：空端口表返回 null；/v1/models 强判据命中即取', async () => {
  assert.equal(await resolveDshApiPort({ ports: [] }), null);
  const ok = await serve((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"object":"list","data":[]}'); }
    else { res.writeHead(404); res.end(); }
  });
  try {
    assert.equal(await resolveDshApiPort({ timeoutMs: 500, ports: [ok.port] }), ok.port);
  } finally { await ok.close(); }
  // 200 但不是 list 结构 → 落到 ②，/api/ 回 404 → null
  const wrongShape = await serve((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(200); res.end('{"object":"other"}'); }
    else { res.writeHead(404); res.end(); }
  });
  try {
    assert.equal(await resolveDshApiPort({ timeoutMs: 500, ports: [wrongShape.port] }), null);
  } finally { await wrongShape.close(); }
});

test('resolveDshApiPort ②：401 裸文本 unauthorized 才算内核口；401+JSON 是内部口必须踢掉', async () => {
  const kernel = await serve((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(503); res.end(); return; }
    res.writeHead(401); res.end('unauthorized');
  });
  try {
    assert.equal(await resolveDshApiPort({ timeoutMs: 500, ports: [kernel.port] }), kernel.port);
  } finally { await kernel.close(); }
  const internal = await serve((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(503); res.end(); return; }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"missing or invalid Authorization bearer"}}');
  });
  try {
    assert.equal(await resolveDshApiPort({ timeoutMs: 500, ports: [internal.port] }), null, '认不出内核签名时宁可 null');
  } finally { await internal.close(); }
  const open = await serve((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(503); res.end(); return; }
    res.writeHead(200);
    res.end('ok');
  });
  try {
    assert.equal(await resolveDshApiPort({ timeoutMs: 500, ports: [open.port] }), open.port);
  } finally { await open.close(); }
});

test('listDshListeningPorts / detectDshListeningPort：真跑系统命令也必须是数组/端口或 null', () => {
  const ports = listDshListeningPorts();
  assert.ok(Array.isArray(ports), 'listDshListeningPorts 必须返回数组');
  assert.ok(ports.every((p) => Number.isInteger(p) && p > 0), '端口必须是正整数');
  const one = detectDshListeningPort();
  assert.ok(one === null || Number.isInteger(one));
});