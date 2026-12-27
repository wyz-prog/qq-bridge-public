// 判据：两条静态 JS 路由（three-bundle.js / three-lib3d.js）在 readFileSync 抛错（文件被删/独占锁/权限收回）
// 时，必须先读 buffer 再提交 200 头——若先 writeHead(200) 后读盘抛错，catch 里再 writeHead(404)
// 会撞 ERR_HTTP_HEADERS_SENT（Node 不允许响应头写两次）。本测用桩 res 复现「第二次写头即抛错」的真实语义，
// 锁死：失败路径只落一次 404，正常路径只落一次 200。
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleConsoleRouteChain } from '../src/console-routes/console-route-table.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const makeRes = () => {
  const calls = { head: [], end: [] };
  return {
    calls,
    headersSent: false,
    setHeader() {},
    writeHead(status) {
      if (this.headersSent) {
        throw new Error('ERR_HTTP_HEADERS_SENT: Cannot write headers after they are sent to the client');
      }
      this.headersSent = true;
      calls.head.push(status);
    },
    end(body) { calls.end.push(body); },
  };
};

const fsThrow = {
  statSync: () => ({ size: 10, mtimeMs: 1700000000000 }),
  readFileSync: () => {
    const e = new Error('ENOENT: no such file');
    e.code = 'ENOENT';
    throw e;
  },
};
const fsOk = {
  statSync: () => ({ size: 10, mtimeMs: 1700000000000 }),
  readFileSync: () => Buffer.from('THREE=1'),
};

const makeScope = (fs) => new Proxy({ fs, path, ROOT }, {
  get(t, k) { return k in t ? t[k] : () => (() => false); },
});

const makeCtx = (p, res) => ({
  SECURITY_HEADERS: {},
  readBody: async () => '',
  req: { method: 'GET', headers: {} },
  res,
  sendJson: () => {},
  url: new URL(`http://127.0.0.1${p}`),
});

const paths = ['/hall-assets/three-bundle.js', '/assets/three-lib3d.js'];

// 失败路径：读盘抛错 → 只落一次 404，end 兜底文案，不撞 HEADERS_SENT。
for (const p of paths) {
  const res = makeRes();
  const handled = await handleConsoleRouteChain(makeScope(fsThrow), makeCtx(p, res));
  assert.strictEqual(handled, true, `${p} 应被路由命中`);
  assert.deepEqual(res.calls.head, [404], `${p} 失败路径只写一次 404 头`);
  assert.ok(res.calls.end[0] && /读不到/.test(String(res.calls.end[0])), `${p} 兜底文案提示读不到`);
}

// 正常路径：读盘成功 → 只落一次 200，end 落 buffer。
for (const p of paths) {
  const res = makeRes();
  const handled = await handleConsoleRouteChain(makeScope(fsOk), makeCtx(p, res));
  assert.strictEqual(handled, true, `${p} 应被路由命中`);
  assert.deepEqual(res.calls.head, [200], `${p} 正常路径只写一次 200 头`);
  assert.ok(Buffer.isBuffer(res.calls.end[0]), `${p} end 落读取到的 buffer`);
}

console.log('✔ console-static-headers-sent：两条静态路由失败路径 404 只写一次、正常路径 200 只写一次，无 HEADERS_SENT');
