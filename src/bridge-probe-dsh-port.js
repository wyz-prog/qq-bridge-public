// 整段搬出：probeDshPort（原 src/bridge.js L6944~L6967，共 24 行）
// 箭头闭包逐字保留；闭包外依赖全部显式注入。
export function createProbeDshPort(deps) {
  const DSH_PORT_PROBE_MS = deps.DSH_PORT_PROBE_MS;
  const api = deps.api;
  const http = deps.http;

  return () => new Promise((resolve) => {
    let done = false;
    const finish = (kind, detail) => { if (!done) { done = true; resolve({ kind, detail }); } };
    let url;
    try { url = new URL(api.baseUrl || 'http://127.0.0.1:0'); }
    catch { return finish('closed', 'baseUrl 不可解析'); }
    const port = Number(url.port) || 80;
    const req = http.request({
      host: url.hostname, port, path: '/v1/models', method: 'GET', timeout: DSH_PORT_PROBE_MS,
    }, (res) => {
      res.resume();
      finish('alive', `HTTP ${res.statusCode}`);
    });
    req.on('timeout', () => {
      req.destroy();
      finish('silent', `TCP 已连上，但 ${DSH_PORT_PROBE_MS}ms 内无 HTTP 响应`);
    });
    req.on('error', (e) => {
      const c = e?.code || '';
      if (c === 'ECONNREFUSED' || c === 'ECONNRESET' || c === 'EHOSTUNREACH' || c === 'ENOTFOUND') finish('closed', c);
      else finish('silent', c || String(e?.message || e));
    });
    req.end();
  });
}
