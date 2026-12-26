#!/usr/bin/env node
// 灵犀一键加号：从 9222 已登录标签页抓 cookie → 落 vault → 入 enabledAccounts → 探活。
//
// 背景：12-04 已把灵犀防护改造完（桥接+插件两侧按 uid 派生独立设备指纹、串行节流），
//   加号机制本身已就位（vault 直读 accounts/*.json、state.enabledAccounts 控池），
//   但一直缺一个「把当前登录态入库」的脚本。本脚本补上这一步，幂等可重复跑。
//
// 前置：
//   1) Edge 调试通道在 9222，且 cdp-guard 口令在 ~/.workbuddy/browser-profiles/.cdp-token
//   2) 用户本人已在 9222 那个 Edge 里登录「要加的新号」（灵犀网页版 lingxi.wps.cn / kdocs.cn）
//
// 用法：
//   node scripts/lingxi-add-account.mjs --open-clean  # 开独立浏览器上下文的干净灵犀页（无登录态，供登新号）
//   node scripts/lingxi-add-account.mjs               # 探测：只报当前登录的是谁、是否已在池（不写）
//   node scripts/lingxi-add-account.mjs --apply       # 真正落 vault + 入池 + 探活
//   node scripts/lingxi-add-account.mjs --apply --source=cdp-login   # 指定 source 标记
//
// 安全：cookie 只在本进程内从 CDP 抓取、写入 vault 文件，全程不打印 cookie 值；
//   输出只给 uid（脱敏）、余额、是否成功。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('/home/user/.dsh/profiles/desktop/node_modules/ws');

const TOKEN_FILE = '/home/user/.workbuddy/browser-profiles/.cdp-token';
const CDP = 'http://127.0.0.1:9222';
const VAULT = path.join(os.homedir(), '.dsh', 'lingxi-vault', 'accounts');
const STATE = path.join(os.homedir(), '.dsh', 'dsh-connect-lingxi-state.json');
const CLEAN_CTX = 'D:/qq-bridge/state/.lingxi-clean-context.json'; // 记录干净上下文的 browserContextId
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const BASES = ['https://lingxi.wps.cn', 'https://lingxi.kdocs.cn'];
const BAL_PATH = '/api/public/v1/credits/balance';

const APPLY = process.argv.includes('--apply');
const SRC_ARG = process.argv.find((a) => a.startsWith('--source='));
const SOURCE = SRC_ARG ? SRC_ARG.slice('--source='.length) : 'cdp-login';

function uidOf(cookie) {
  for (const p of String(cookie || '').split(';')) {
    const it = p.trim();
    if (/^uid=/i.test(it)) return it.slice(4).trim();
  }
  return '';
}
function shortUid(uid) {
  const s = String(uid || '');
  return s.length <= 6 ? s : s.slice(0, 3) + '****' + s.slice(-3);
}
function deviceIdOf(cookie) {
  const uid = uidOf(cookie);
  if (!uid) return 'dsh-connect-lingxi-device';
  let h = 2166136261;
  for (let i = 0; i < uid.length; i++) { h ^= uid.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `dsh-lx-${(h >>> 0).toString(36)}`;
}

async function cdp(pathname) {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  const r = await fetch(CDP + pathname, { headers: { 'X-CDP-Token': token }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`CDP ${pathname} HTTP ${r.status}`);
  return r.json();
}

// 连 browser 级 websocket，发一条 CDP 命令（用于创建独立上下文/目标）
async function browserSend(method, params = {}) {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  const ver = await cdp('/json/version');
  const ws = new WebSocket(ver.webSocketDebuggerUrl, { headers: { 'X-CDP-Token': token } });
  let id = 0;
  const pending = new Map();
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const r = await new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.close();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}

// 在独立 browser context 里开一个干净的灵犀页：不继承 992 的登录态，供登新号
async function openClean() {
  console.log('=== 开干净灵犀页（独立上下文，无登录态）===');
  let ctx;
  try {
    ctx = await browserSend('Target.createBrowserContext', { disposeOnDetach: false });
  } catch (e1) {
    try { ctx = await browserSend('Browser.createBrowserContext', { disposeOnDetach: false }); }
    catch (e2) { throw new Error('创建独立上下文失败：' + e1.message + ' / ' + e2.message); }
  }
  const contextId = ctx.browserContextId;
  const tgt = await browserSend('Target.createTarget', { url: 'https://lingxi.wps.cn/', browserContextId: contextId });
  const targetId = tgt.targetId;
  fs.mkdirSync(path.dirname(CLEAN_CTX), { recursive: true });
  fs.writeFileSync(CLEAN_CTX, JSON.stringify({ contextId, targetId, createdAt: Date.now() }, null, 2) + '\n', 'utf8');
  // 置前台
  try { await fetch(CDP + '/json/activate/' + targetId, { headers: { 'X-CDP-Token': fs.readFileSync(TOKEN_FILE, 'utf8').trim() } }); } catch {}
  console.log('干净页已打开并置前台。contextId:', contextId.slice(0, 12) + '…', '| targetId:', targetId.slice(0, 12) + '…');
  console.log('在这个新窗口里登录要加的新号；登录完跑：node scripts/lingxi-add-account.mjs（探测）→ --apply（入库）');
}

async function grabLingxiCookies() {
  const tabs = await cdp('/json/list');
  // 若有干净上下文，优先用它的 target（避免抓到 992 的登录态）
  let page = null;
  try {
    const clean = JSON.parse(fs.readFileSync(CLEAN_CTX, 'utf8'));
    if (clean.targetId) page = tabs.find((t) => t.id === clean.targetId);
    if (!page) console.log('（干净上下文的标签页没找到，回退到默认灵犀页）');
  } catch {}
  if (!page) page = tabs.find((t) => /lingxi\.wps\.cn|lingxi\.kdocs\.cn/i.test(t.url || ''));
  if (!page) throw new Error('9222 里没有灵犀标签页（先跑 --open-clean 开干净页并登录新号）');
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  const ws = new WebSocket(page.webSocketDebuggerUrl, { headers: { 'X-CDP-Token': token } });
  let id = 0;
  const pending = new Map();
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const r = await send('Network.getAllCookies');
  ws.close();
  const all = r.result?.cookies || [];
  // 取灵犀域下所有 cookie，按 name 去重（后写覆盖），组装成 Cookie 头
  const byName = new Map();
  for (const c of all) {
    if (!/lingxi|wps\.cn|kdocs/i.test(c.domain || '')) continue;
    byName.set(c.name, c.value);
  }
  const parts = [...byName].map(([k, v]) => `${k}=${v}`);
  return parts.join('; ');
}

async function balanceOf(cookie) {
  const dev = deviceIdOf(cookie);
  for (const base of BASES) {
    try {
      const res = await fetch(base + BAL_PATH, {
        headers: {
          Cookie: `${cookie}; x-kso-app-name=win-lingxi-desktop; x-kso-app-version=1.3.31; x-kso-device-id=${dev}`,
          'User-Agent': UA, Referer: `${base}/`, Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      const txt = await res.text();
      let j = null; try { j = JSON.parse(txt); } catch {}
      const n = Number(j?.total_balance ?? j?.balance ?? j?.data?.total_balance ?? j?.data?.balance);
      return { http: res.status, credits: Number.isFinite(n) ? n : null, ok: res.ok && Number.isFinite(n) };
    } catch { /* 换下一个 base */ }
  }
  return { http: 0, credits: null, ok: false };
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; }
}
function writeState(s) {
  const bak = STATE + '.bak-add-' + Date.now();
  fs.copyFileSync(STATE, bak);
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2) + '\n', 'utf8');
  return bak;
}

async function main() {
  if (process.argv.includes('--open-clean')) { await openClean(); return; }
  console.log('=== 灵犀加号 ' + (APPLY ? '[APPLY]' : '[探测]') + ' ===');
  const cookie = await grabLingxiCookies();
  const uid = uidOf(cookie);
  if (!uid) throw new Error('抓到的 cookie 里没有 uid，可能没登录灵犀网页版');
  console.log('当前登录 uid:', shortUid(uid), '| cookie 项数:', cookie.split(';').length);

  const state = readState();
  const enabled = Array.isArray(state.enabledAccounts) ? state.enabledAccounts : [];
  const id = 'uid-' + uid;
  const alreadyVault = fs.existsSync(path.join(VAULT, id + '.json'));
  const alreadyPool = enabled.includes(id);
  console.log('vault 已有:', alreadyVault, '| 已在池:', alreadyPool);

  if (!APPLY) {
    const b = await balanceOf(cookie);
    console.log('探活余额:', b.credits, '(http', b.http + ')', b.ok ? 'OK' : 'UNKNOWN');
    console.log(alreadyPool ? '→ 已在池，无需再加。' : '→ 是新号。确认后跑：node scripts/lingxi-add-account.mjs --apply');
    return;
  }

  // 落 vault（幂等：已存在则备份后覆盖，保证 cookie 是最新的）
  fs.mkdirSync(VAULT, { recursive: true });
  const target = path.join(VAULT, id + '.json');
  if (fs.existsSync(target)) {
    fs.copyFileSync(target, target + '.bak-add-' + Date.now());
  }
  fs.writeFileSync(target, JSON.stringify({
    version: 2,
    accountId: id,
    cookie,
    source: SOURCE,
    savedAtMs: Date.now(),
  }, null, 2) + '\n', 'utf8');
  console.log('vault 写入:', id + '.json');

  // 入池
  if (!alreadyPool) {
    state.enabledAccounts = [...enabled, id];
    state.accountPoolEnabled = true;
    const bak = writeState(state);
    console.log('入池完成，state 备份:', path.basename(bak));
  } else {
    console.log('已在 enabledAccounts，跳过入池');
  }

  // 探活（用刚落的 cookie）
  const b = await balanceOf(cookie);
  console.log('探活余额:', b.credits, '(http', b.http + ')', b.ok ? 'OK ✅' : '⚠️ 需人工确认');
  console.log('=== 完成。当前池:', (state.enabledAccounts || []).join(', ') + ' ===');
  console.log('注意：脚本只落 vault + 入池，不自动改链；要真在模型链里调用需按既有落位规则另行配置。');
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
