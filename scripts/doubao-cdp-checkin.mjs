/**
 * doubao-cdp-checkin.mjs — 豆包双开实例自动签到（CDP 页面点击）
 *
 * 原理：不再协议直调（会被 biz_error.code:3 挡）。改由 CDP 驱动已登录的
 * 客户端页面，导航到活动页后点击「签到」按钮，签名（a_bogus/msToken/fp）
 * 全部由客户端页面 JS 自己生成，脚本只做导航 + 点击 + 结果判定。
 *
 * 前置：node scripts/doubao-multi.mjs start 2，且两个实例分别登录两个账号。
 * 槽位：账号池第 1 个 → 9446，第 2 个 → 9447（脚本用 Cookie 身份自动校验）。
 *
 * 防废号闸：① 北京日历日幂等 ② 命中风控文本熔断 24h
 *          ③ 账号间 180–300s 串行错峰 ④ Cookie/token 零回显
 *
 * 用法：
 *   node scripts/doubao-cdp-checkin.mjs --dry-run     # 只检查登录态与活动页，不点
 *   node scripts/doubao-cdp-checkin.mjs --no-jitter   # 测试用，关掉错峰
 *   node scripts/doubao-cdp-checkin.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('D:/qq-bridge/node_modules/ws');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/(\w):/, '$1:'));
const STATE = path.join(ROOT, 'state');
const DOCK_DIR = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'dsh-doubao-dock')
  : '/home/user/AppData/Roaming/dsh-doubao-dock';
const DOCK_MOD = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-doubao-dock/dist';
const OUT = path.join(STATE, 'doubao-checkin.json');
const GUARD = path.join(STATE, 'doubao-checkin-guard.json');
const PORTS = [9446, 9447];
const LAUNCHER = 'doubao://doubao-launcher/chat?viewId=101';
const CHAT = 'doubao://doubao-chat/chat';

const argv = process.argv.slice(2);
const jsonOnly = argv.includes('--json');
const dryRun = argv.includes('--dry-run');
const noJitter = argv.includes('--no-jitter');
const log = (...a) => { if (!jsonOnly) console.log(...a); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bjDate = (at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10);
const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };

// 只定位「立即签到」按钮坐标，真实点击由 Input.dispatchMouseEvent 完成
// （.click() 在豆包页面不触发业务，实测必须真实鼠标事件）
// 拟人化改造：除了按钮中心，额外返回鼠标"出发位置"。
// 社区依据：CDP 的 Input.dispatchMouseEvent 产生的事件 isTrusted=true（和真人同源），
// 但 710010702 判定的是行为层——直线瞬移、零停顿、机械按压都会被识别为代签。
const BTN_JS = `(() => {
  const els = [...document.querySelectorAll('button,[role=button],a,div,span')].filter(e =>
    (e.innerText || '').trim() === '立即签到' && e.offsetParent !== null);
  if (!els.length) return null;
  const e = els[els.length - 1]; const r = e.getBoundingClientRect();
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  return {
    x: cx, y: cy, w: r.width, h: r.height,
    startX: Math.max(24, Math.round(cx - 160 - Math.random() * 140)),
    startY: Math.max(24, Math.round(cy - 110 - Math.random() * 90))
  };
})()`;

const VERIFY_JS = `(() => {
  const b = document.body ? document.body.innerText.replace(/\\s+/g, ' ') : '';
  return {
    signed: /签到成功|已签到|明日再来|已领取|领取成功|连续签到/.test(b),
    failed: /签到失败|领取失败|请稍后重试/.test(b),
    risk: /人机验证|滑块验证|安全验证|请验证/.test(b)
  };
})()`;

// 命中即熔断 24h 的业务码（社区实测：710010702=代签识别，会作废当天额度）
const RISK_CODES = new Set(['710010702', '710022004', '710010202']);


class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    // 捕获 /alice/ 签到请求的业务码（只留 code/message，不回显凭证）
    this.checkinResp = null;
    this._respMeta = new Map();
    this._bodyWait = new Map();
    ws.on('message', (d) => {
      let m;
      try { m = JSON.parse(d.toString()); } catch { return; }
      if (m.id != null && typeof m.id === 'number' && this.pending.has(m.id)) {
        this.pending.get(m.id)(m); this.pending.delete(m.id); return;
      }
      // getResponseBody 的回复（独立处理，不进 send 的 pending）
      if (m.id != null && typeof m.id === 'string' && m.id.startsWith('body_') && this._bodyWait.has(m.id)) {
        const status = this._bodyWait.get(m.id);
        this._bodyWait.delete(m.id);
        try {
          const j = JSON.parse((m.result?.body) || '{}');
          this.checkinResp = { status, code: j.code, message: j.message };
        } catch { this.checkinResp = { status, code: null }; }
        return;
      }
      if (m.method === 'Network.responseReceived') {
        const u = m.params.response?.url || '';
        if (u.includes('/alice/ug/campaign/landing/checkin')) {
          this._respMeta.set(m.params.requestId, m.params.response.status);
        }
      } else if (m.method === 'Network.loadingFinished' && this._respMeta.has(m.params.requestId)) {
        const status = this._respMeta.get(m.params.requestId);
        const bid = `body_${m.params.requestId}`;
        this._bodyWait.set(bid, status);
        this.ws.send(JSON.stringify({ id: bid, method: 'Network.getResponseBody', params: { requestId: m.params.requestId } }));
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      const timer = setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error('CDP 超时')); } }, 20000);
      this.pending.set(i, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result || {});
      });
      this.ws.send(JSON.stringify({ id: i, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    if (r.exceptionDetails) throw new Error('页面执行失败');
    return r.result?.value;
  }
  // 拟人点击：分 N 步走贝塞尔式曲线，速度先快后慢（ease-out），
  // 叠正弦抖动打破机械直线；落点后停顿（认知延迟）再按压，按压时长随机。
  async humanClick(btn) {
    const { x, y, startX, startY } = btn;
    const steps = 18 + Math.floor(Math.random() * 10); // 18–27 步
    // 认知停顿：鼠标移到起点后先"看"一下按钮
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y: startY });
    await sleep(400 + Math.random() * 900);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ease = 1 - Math.pow(1 - t, 2.2);       // ease-out：临近目标减速
      const jitter = Math.sin(t * Math.PI * 3) * (1 - t) * 6; // 末端抖动收敛
      const cx = startX + (x - startX) * ease + jitter;
      const cy = startY + (y - startY) * ease + jitter * 0.6;
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(cx), y: Math.round(cy) });
      await sleep(16 + Math.random() * 34);
    }
    await sleep(180 + Math.random() * 420);          // 落点认知停顿
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(60 + Math.random() * 90);            // 真人按压时长
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
}

async function attach(port) {
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === 'page' && t.url.includes('doubao-chat'))
    || targets.find((t) => t.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw new Error('实例没有可连接页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  const c = new CDP(ws);
  await c.send('Runtime.enable');
  await c.send('Network.enable');
  await c.send('Page.enable');
  return { c, ws };
}

function cookieValue(header, name) {
  for (const pair of String(header || '').split(';')) {
    const i = pair.indexOf('=');
    if (i > 0 && pair.slice(0, i).trim() === name) return pair.slice(i + 1).trim();
  }
  return '';
}

async function identityOf(c) {
  const r = await c.send('Network.getAllCookies');
  const cookies = r.cookies || [];
  // 客户端 profile 里没有 flow_cur_user_sec_id（那是 www.doubao.com 网页域 Cookie），
  // 改用 sessionid 判定登录态；sec 保留给网页场景。
  return {
    sessionId: cookies.find((x) => x.name === 'sessionid')?.value || '',
    secId: cookies.find((x) => x.name === 'flow_cur_user_sec_id')?.value || '',
  };
}

const { DockStore } = await import(pathToFileURL(`${DOCK_MOD}/store.js`).href);
const store = new DockStore(DOCK_DIR);
const snap = store.snapshot();
const guard = readJson(GUARD, {});
const saveGuard = () => writeJson(GUARD, guard);
const today = bjDate();
const poolIds = (snap.accountPoolIds || []).slice(0, PORTS.length);
const results = [];
let abortedByRisk = false;

for (let i = 0; i < poolIds.length; i++) {
  const id = poolIds[i];
  const acc = snap.accounts.find((a) => a.id === id);
  if (!acc) { results.push({ id, status: 'error', reason: '账号不在池中' }); continue; }
  const g = guard[id] || {};
  if (g.until && Date.now() < g.until) {
    results.push({ label: acc.label, status: 'frozen', reason: `风控熔断剩 ${Math.ceil((g.until - Date.now()) / 60000)} 分钟` });
    log(`[frozen] ${acc.label}`);
    continue;
  }
  const prev = snap.checkins?.[id];
  if (prev?.date === today && ['success', 'already'].includes(prev.status)) {
    results.push({ label: acc.label, status: 'already', reason: '今日已签' });
    log(`[skip] ${acc.label} 今日已签`);
    continue;
  }

  if (!dryRun && i > 0 && !noJitter) {
    const wait = 180_000 + Math.floor(Math.random() * 120_000);
    log(`[jitter] 等待 ${Math.round(wait / 1000)}s 再签下一个…`);
    await sleep(wait);
  }

  const port = PORTS[i];
  let session = null;
  try {
    session = await attach(port);
    const ids = await identityOf(session.c);
    if (!ids.sessionId && !ids.secId) throw new Error('未登录');
    const expected = acc.identity?.userId || '';
    const dockSession = cookieValue(acc.session?.cookie, 'sessionid');
    const matched = ids.secId
      ? Boolean(expected && ids.secId === expected)
      : Boolean(dockSession && ids.sessionId === dockSession);
    if (!matched) log(`[warn] ${acc.label} 身份与 dock 记录未严格匹配，按槽位顺序执行`);

    await session.c.send('Page.navigate', { url: LAUNCHER });
    await sleep(4500);

    if (dryRun) {
      const v = await session.c.eval(VERIFY_JS);
      results.push({ label: acc.label, status: 'dry-run', reason: v.signed ? '活动页显示已签' : '活动页未见已签标记，可点' });
      log(`[dry] ${acc.label} ${v.signed ? '已签' : '待签'}`);
      continue;
    }

    const btn = await session.c.eval(BTN_JS);
    if (!btn || btn.w <= 0 || btn.h <= 0) {
      results.push({ label: acc.label, status: 'inactive', reason: '活动页无「立即签到」按钮（可能今日已签）' });
      log(`[inactive] ${acc.label} 无签到按钮`);
      continue;
    }
    session.c.checkinResp = null;
    await session.c.humanClick(btn);
    log(`[click] ${acc.label} 拟人轨迹点击立即签到（曲线+停顿+随机按压）`);
    await sleep(7000);
    const v = await session.c.eval(VERIFY_JS);
    const resp = session.c.checkinResp;

    // 业务码熔断闸：命中代签识别/风控码立即熔断 24h，停止后续，绝不重试
    if (resp && resp.code != null && RISK_CODES.has(String(resp.code))) {
      const until = Date.now() + 24 * 3600_000;
      guard[id] = { ...g, until, code: String(resp.code), at: new Date().toISOString() };
      delete guard[id].submitted;
      saveGuard();
      store.mutate((d) => {
        d.checkins[id] = { date: today, checkedAt: new Date().toISOString(), status: 'error', code: String(resp.code), message: '风控码，已熔断 24h', attempts: (prev?.attempts || 0) + 1, source: 'cdp-checkin' };
      });
      results.push({ label: acc.label, status: 'frozen', reason: `风控码 ${resp.code}，熔断 24h` });
      log(`[RISK] ${acc.label} 命中 ${resp.code}，熔断并停止后续`);
      abortedByRisk = true;
      break;
    }
    if (v.risk) {
      guard[id] = { ...g, until: Date.now() + 24 * 3600_000, code: 'RISK_CAPTCHA', at: new Date().toISOString() };
      delete guard[id].submitted; saveGuard();
      results.push({ label: acc.label, status: 'frozen', reason: '页面要求人机验证，已熔断 24h' });
      log(`[RISK] ${acc.label} 人机验证，熔断并停止后续`);
      abortedByRisk = true;
      break;
    }
    const status = v.signed ? 'success' : (v.failed || (resp && resp.code != null && resp.code !== 0) ? 'error' : 'submitted');
    const reason = v.signed ? '页面确认已签'
      : v.failed ? '页面提示签到失败'
      : (resp && resp.code != null && resp.code !== 0) ? `业务码 ${resp.code}`
      : '已点击待确认';
    store.mutate((d) => {
      d.checkins[id] = {
        date: today, checkedAt: new Date().toISOString(), status,
        message: reason, attempts: (prev?.attempts || 0) + 1, source: 'cdp-checkin',
      };
    });
    if (v.signed) { delete guard[id].submitted; saveGuard(); }
    else if (status === 'submitted') { guard[id] = { ...g, submitted: { date: today, at: new Date().toISOString(), status } }; saveGuard(); }
    results.push({ label: acc.label, status, reason });
    log(`[ok] ${acc.label} ${status}${reason ? `（${reason}）` : ''}`);

    // 签完回到聊天页，避免活动页长期占用
    await session.c.send('Page.navigate', { url: CHAT });
  } catch (e) {
    const msg = String(e?.message || '');
    const status = msg.includes('未登录') ? 'need-login' : msg.includes('不匹配') ? 'account-mismatch' : 'error';
    results.push({ label: acc.label, status, reason: status === 'need-login' ? '该槽位未登录' : status === 'account-mismatch' ? '账号与槽位不符' : 'CDP 操作失败' });
    log(`[err] ${acc.label} ${status}`);
  } finally {
    if (session) try { session.ws.close(); } catch { /* ignore */ }
  }
}

const summary = { at: new Date().toISOString(), date: today, dryRun, abortedByRisk, pool: poolIds.length, results };
writeJson(OUT, summary);
if (jsonOnly) console.log(JSON.stringify(summary));
else log(`\n完成：池 ${poolIds.length} 号，明细 ${OUT}`);
