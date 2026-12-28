#!/usr/bin/env node
// 通用 CDP 会话工具：接管一个已开 --remote-debugging-port 的 Edge/Chrome。
// 用途：读登录态 Cookie（不受 App-Bound 加密影响）、抓页面请求、在指定标签里执行 JS。
//
// 用法：
//   node scripts/cdp-session.mjs list
//   node scripts/cdp-session.mjs cookies --filter modelscope --out state/modelscope-session.json
//   node scripts/cdp-session.mjs open https://modelscope.cn/my/magicube
//   node scripts/cdp-session.mjs eval "magicube" "document.title"
//   node scripts/cdp-session.mjs net https://modelscope.cn/my/magicube --ms 9000
//
// 环境变量：CDP_PORT（默认 9225，即号1 的调试口；9223 已被 trae-cdp-guard 占用，别用）
import fs from 'node:fs';
import path from 'node:path';

// 本机调试口不能走系统代理（这台机器配了 proxy，node fetch 会把 127.0.0.1 也代理掉 → fetch failed）
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'npm_config_proxy']) delete process.env[k];
process.env.NO_PROXY = '127.0.0.1,localhost';

const PORT = Number(process.env.CDP_PORT || 9225);
const BASE = `http://127.0.0.1:${PORT}`;

const argv = process.argv.slice(2);
const cmd = argv[0] || 'list';
const flag = (name, def = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const pos = (n) => argv.slice(1).filter((a) => !a.startsWith('--'))[n - 1];

async function getJson(p) {
  const r = await fetch(`${BASE}${p}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${p} -> HTTP ${r.status}`);
  return r.json();
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error).slice(0, 200))) : res(m.result);
      } else if (m.method && this.handlers.has(m.method)) {
        this.handlers.get(m.method)(m.params, m.sessionId);
      }
    });
  }
  send(method, params = {}, sessionId) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      this.pending.set(id, { res, rej });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(`${method} timeout`)); }
      }, 30000);
    });
  }
  on(method, fn) { this.handlers.set(method, fn); }
  close() { try { this.ws.close(); } catch {} }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP WebSocket 连接失败')), { once: true });
  });
  return new CDP(ws);
}

async function browserWs() {
  const v = await getJson('/json/version');
  if (!v.webSocketDebuggerUrl) throw new Error('没有 webSocketDebuggerUrl，调试口未开？');
  return v.webSocketDebuggerUrl;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attachTab(cdp, match) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const pages = targetInfos.filter((t) => t.type === 'page');
  const hit = pages.find((t) => (t.url + ' ' + t.title).toLowerCase().includes(match.toLowerCase())) || pages[0];
  if (!hit) throw new Error('没有可用的标签页');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: hit.targetId, flatten: true });
  return { sessionId, target: hit, pages };
}

const commands = {
  async list() {
    const cdp = await connect(await browserWs());
    const { targetInfos } = await cdp.send('Target.getTargets');
    targetInfos.filter((t) => t.type === 'page').forEach((t, i) => {
      console.log(`${i}\t${(t.title || '').slice(0, 30)}\t${t.url.slice(0, 90)}`);
    });
    cdp.close();
  },

  async cookies() {
    const filter = flag('--filter', '');
    const out = flag('--out', '');
    const cdp = await connect(await browserWs());
    const { cookies } = await cdp.send('Storage.getCookies');
    const hit = cookies.filter((c) => c.domain.includes(filter));
    const domains = [...new Set(hit.map((c) => c.domain))];
    console.log(`cookies 总数 ${cookies.length}，匹配 "${filter}" ${hit.length} 个，域：${domains.join(', ') || '-'}`);
    const keyNames = hit.filter((c) => /session|token|sid|login|user|csrf|_m_|cookie2|sg/i.test(c.name));
    keyNames.forEach((c) => console.log(`  ${c.domain}\t${c.name}\tlen=${c.value.length}\t${c.httpOnly ? 'HttpOnly' : ''}`));
    if (out) {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify({
        savedAt: new Date().toISOString(),
        source: `cdp:${PORT}`,
        cookies: hit.map((c) => ({
          name: c.name, value: c.value, domain: c.domain, path: c.path,
          expires: c.expires, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite,
        })),
      }, null, 2));
      console.log(`已写入 ${out}`);
    }
    cdp.close();
  },

  async open() {
    const url = pos(1);
    if (!url) throw new Error('缺少 URL');
    const cdp = await connect(await browserWs());
    const { targetId } = await cdp.send('Target.createTarget', { url });
    await sleep(1500);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await sleep(3500);
    const info = await cdp.send('Runtime.evaluate', { expression: 'location.href+"\\n"+document.title', returnByValue: true, awaitPromise: false }, sessionId);
    console.log(String(info.result?.value || '').slice(0, 300));
    cdp.close();
  },

  async eval() {
    const match = pos(1) || '';
    const expr = pos(2) || 'document.title';
    const cdp = await connect(await browserWs());
    const { sessionId } = await attachTab(cdp, match);
    const r = await cdp.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true, userGesture: true,
    }, sessionId);
    if (r.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.exceptionDetails).slice(0, 300));
    else console.log(typeof r.result?.value === 'string' ? r.result.value : JSON.stringify(r.result?.value));
    cdp.close();
  },

  async net() {
    const url = pos(1);
    const ms = Number(flag('--ms', 9000));
    const cdp = await connect(await browserWs());
    let targetId;
    if (url) {
      ({ targetId } = await cdp.send('Target.createTarget', { url }));
    } else {
      const { target } = await attachTab(cdp, '');
      targetId = target.targetId;
    }
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    const reqs = new Map();
    cdp.on('Network.requestWillBeSent', (p) => {
      if (p.sessionId !== sessionId) return;
      if (/api|magicube|checkin|sign|quota/i.test(p.request.url) && !/\.(js|css|png|jpg|svg|woff2?)/i.test(p.request.url)) {
        reqs.set(p.requestId, { method: p.request.method, url: p.request.url, post: (p.request.postData || '').slice(0, 200) });
      }
    });
    cdp.on('Network.responseReceived', (p) => {
      const r = reqs.get(p.requestId);
      if (r) r.status = p.response.status;
    });
    await cdp.send('Page.reload', { ignoreCache: false }, sessionId).catch(() => {});
    await sleep(ms);
    [...reqs.values()].forEach((r) => console.log(`${r.status ?? '?'}\t${r.method}\t${r.url.slice(0, 160)}${r.post ? '\n\tBODY ' + r.post.replace(/\n/g, ' ') : ''}`));
    if (!reqs.size) console.log('(没抓到 API 请求)');
    cdp.close();
  },
};

try {
  if (!commands[cmd]) throw new Error(`未知子命令 ${cmd}，可用：${Object.keys(commands).join(' / ')}`);
  await commands[cmd]();
} catch (e) {
  console.error('ERR ' + e.message);
  if (/ECONNREFUSED|连接失败|调试口/.test(e.message)) {
    console.error(`提示：${PORT} 上没有 CDP。Edge 只能在启动时开调试口，需先关闭该配置下的所有窗口再以 --remote-debugging-port=${PORT} 启动。`);
  }
  process.exit(1);
}
