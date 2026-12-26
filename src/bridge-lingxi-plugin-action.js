// 整函数搬出：lingxiPluginAction（21 行，原 src/bridge.js L11705~L11725）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLingxiPluginAction(deps) {
  const http = deps.http;
  const cfg = deps.cfg;

  function lingxiPluginAction(action, timeoutMs = 12000) {
    return new Promise((resolve) => {
      try {
        const base = String(cfg?.dsh?.baseUrl || '').replace(/\/$/, '');
        if (!base) { resolve(null); return; }
        const u = new URL(`${base}/plugins/dsh-connect-lingxi/action?action=${encodeURIComponent(action)}`);
        const payload = '{}';
        const rq = http.request({
          host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }, timeout: timeoutMs,
        }, (res) => {
          let s = '';
          res.on('data', (d) => { s += d; });
          res.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } });
        });
        rq.on('error', () => resolve(null));
        rq.on('timeout', () => { rq.destroy(); resolve(null); });
        rq.write(payload); rq.end();
      } catch { resolve(null); }
    });
  }

  return lingxiPluginAction;
}
