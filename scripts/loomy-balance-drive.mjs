#!/usr/bin/env node
/**
 * loomy-balance-drive.mjs — 按「余额 / 命中分布」驱动 loomy 账号池顺序。
 *
 * 为什么这样就不会被 DSH 升级覆盖：
 *   不碰 node_modules 里的插件或 core 代码，只调 DSH 官方 HTTP 端点
 *   GET/POST /router/api/suppliers/<id>/pool/order（源码 suppliers/registry.ts:263-280）。
 *   该端点写内存 + 落盘到 <dataDir>/supplier-config.json（profile 层，升级不碰），
 *   且 core 的 AccountPool.pick() 用 poolOrder 作为新会话的游标分发顺序。
 *   所以：零代码改动 / 立即生效（不用重启 DSH）/ 升级后端点还在、配置还在。
 *
 * 排序依据（优先级从高到低）：
 *   1. state/loomy-balances.json 里手工或外部登记的真实余额 → 余额高的排前面；
 *   2. 没有余额时，用 state/loomy-hits.jsonl 的命中分布 → 用得少的排前面；
 *   3. 都没有 → 保持插件自然顺序，local-session（本机登录态）沉底。
 *   local-session 始终沉底：它是本机客户端登录态，不是面板加的号，别让它吃掉新会话。
 *
 * 用法：
 *   node scripts/loomy-balance-drive.mjs            人读报告（只读，不写）
 *   node scripts/loomy-balance-drive.mjs --json     机读报告
 *   node scripts/loomy-balance-drive.mjs --check    断言自检
 *   node scripts/loomy-balance-drive.mjs --apply    真写 poolOrder
 *   node scripts/loomy-balance-drive.mjs --auto     事件驱动：每日一次（由桥启动钩子调用）
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const CONFIG = path.join(ROOT, 'config.json');
const BAL_FILE = path.join(STATE, 'loomy-balances.json');
const HITS_FILE = path.join(STATE, 'loomy-hits.jsonl');
const AUDIT_FILE = path.join(STATE, 'loomy-balance-drive.jsonl');
const STAMP_FILE = path.join(STATE, 'loomy-balance-drive-state.json');
/** 0.3 文件模式：写 supplier-config.json 的 poolOrder（HTTP 面不可达时的兜底）。 */
const POOL_ORDER_SCRIPT = path.join(ROOT, 'scripts', 'loomy-pool-order.mjs');

const argv = new Set(process.argv.slice(2));
const RAW_CFG = fs.readFileSync(CONFIG, 'utf8');
const CFG = JSON.parse(RAW_CFG.charCodeAt(0) === 0xfeff ? RAW_CFG.slice(1) : RAW_CFG);
const BASE = String(CFG.dsh?.baseUrl || 'http://127.0.0.1:64347');
const SUPPLIER = 'loomy';
const POOL_PATH = `/router/api/suppliers/${SUPPLIER}/pool/order`;
const LOCAL_SESSION = 'local-session';

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function appendJsonl(p, obj) {
  try { fs.appendFileSync(p, JSON.stringify(obj) + '\n', 'utf8'); } catch { /* 审计失败不影响主流程 */ }
}

/** 极简 HTTP 客户端（DSH 网关只在本机，无需 https / 代理）。 */
function request(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE);
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(url, {
      method,
      headers: payload
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
        : {},
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode} ${urlPath}: ${raw.slice(0, 160)}`));
        try { resolve(JSON.parse(raw)); } catch { reject(new Error(`非 JSON 响应 ${urlPath}: ${raw.slice(0, 160)}`)); }
      });
    });
    req.on('error', reject);
    req.setTimeout(6000, () => { req.destroy(new Error('请求超时')); });
    if (payload) req.write(payload);
    req.end();
  });
}

/** 读真实命中的 uid 分布（loomy-rotation.mjs 产出）。 */
function hitCounts() {
  const out = {};
  try {
    for (const line of fs.readFileSync(HITS_FILE, 'utf8').trim().split('\n')) {
      if (!line) continue;
      try {
        const o = JSON.parse(line);
        const uid = o && (o.uid || (o.hit && o.hit.uid));
        if (typeof uid === 'string' && uid) out[uid] = (out[uid] || 0) + 1;
      } catch { /* 跳过坏行 */ }
    }
  } catch { /* 文件不存在 = 无命中数据 */ }
  return out;
}

/** 先刷新真实余额（loomy-credits-fetch.mjs 只读官方端点），失败则降级到已有登记/命中分布。 */
function refreshBalances() {
  const script = path.join(ROOT, 'scripts', 'loomy-credits-fetch.mjs');
  try {
    const out = execFileSync(process.execPath, [script, '--apply'], { encoding: 'utf8', timeout: 60000 });
    console.log('[余额] ' + String(out).trim().split('\n').pop());
    return true;
  } catch (e) {
    console.log('[余额] 刷新失败，降级到已有数据：' + String(e && e.message || e).slice(0, 120));
    return false;
  }
}

/** 读登记余额：{ "key-1": 123, ... } 或 { balances: { ... } }。 */
function balances() {
  const o = readJson(BAL_FILE, null);
  if (!o || typeof o !== 'object') return {};
  const src = o.balances && typeof o.balances === 'object' ? o.balances : o;
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

/** 从 /router/api/status 拿 loomy 账号 uid 列表（面板号 + local-session）。 */
async function accountUids() {
  const st = await request('GET', '/router/api/status');
  const list = (st.accounts || []).filter((a) => String(a.supplier || '').toLowerCase() === SUPPLIER);
  return list.map((a) => String(a.uid)).filter(Boolean);
}

/** 按余额 / 命中分布算目标顺序。 */
function planOrder(uids, bal, hits) {
  const hasBal = Object.keys(bal).length > 0;
  const hasHits = Object.keys(hits).length > 0;
  const mode = hasBal ? 'balance' : hasHits ? 'hits' : 'natural';
  const order = [...uids].sort((a, b) => {
    // local-session 恒沉底：本机登录态不是面板号，别让它吃掉新会话
    if (a === LOCAL_SESSION && b !== LOCAL_SESSION) return 1;
    if (b === LOCAL_SESSION && a !== LOCAL_SESSION) return -1;
    if (hasBal) {
      const va = bal[a], vb = bal[b];
      if (typeof va === 'number' && typeof vb === 'number') return vb - va; // 余额多的先用
      if (typeof va === 'number') return -1;
      if (typeof vb === 'number') return 1;
    }
    if (hasHits) {
      const ha = hits[a] || 0, hb = hits[b] || 0;
      if (ha !== hb) return ha - hb; // 用得少的先用
    }
    return 0; // 稳定排序：保持插件自然顺序（key-1/2/3）
  });
  return { order, mode };
}

function check(plan, uids, cur) {
  const pass = [];
  const fail = [];
  const t = (name, ok) => (ok ? pass : fail).push(name);
  t('顺序覆盖全部账号', plan.order.length === uids.length && uids.every((u) => plan.order.includes(u)));
  t('顺序无重复', new Set(plan.order).size === plan.order.length);
  t('local-session 沉底', plan.order.indexOf(LOCAL_SESSION) === -1 || plan.order.at(-1) === LOCAL_SESSION);
  if (plan.mode === 'balance') {
    const ks = plan.order.filter((u) => typeof balances()[u] === 'number');
    t('余额降序', ks.every((u, i) => i === 0 || balances()[ks[i - 1]] >= balances()[u]));
  }
  t('当前顺序可读', Array.isArray(cur));
  console.log(`${pass.length}/${pass.length + fail.length} PASS`);
  for (const f of fail) console.log(`  ✗ ${f}`);
  return fail.length === 0;
}

async function main() {
  // 0.3 之后宿主不再对外开 HTTP 面，pool/order 端点连不上（ECONNREFUSED）。
  // 连不上就直接转文件模式：写 <profile>/data/supplier-config.json 的 poolOrder，下次宿主启动生效。
  // 见 scripts/loomy-pool-order.mjs 顶部注释（2026-12-17）。
  try {
    await request('GET', POOL_PATH);
  } catch (error) {
    const wantWrite = argv.has('--apply') || argv.has('--auto');
    if (argv.has('--auto')) {
      const st = readJson(STAMP_FILE, {});
      if (st.lastDate === localToday()) { console.log(`[auto] ${localToday()} 已驱动过（文件模式），跳过`); return; }
    }
    console.log(`[balance-drive] 宿主 HTTP 面不可达（${error?.message ?? error}）→ 转文件模式${wantWrite ? '（写盘，下次宿主启动生效）' : '（只预览）'}`);
    if (wantWrite) refreshBalances(); // 文件模式也要先拉真余额，否则排的是旧账
    const args = [POOL_ORDER_SCRIPT];
    if (wantWrite) args.push('--apply');
    if (argv.has('--check')) args.push('--check');
    const out = execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 90000 });
    console.log(out.trim());
    if (wantWrite) {
      // 文件模式也要落状态戳，否则 --auto 的「当天只驱动一次」失效，每轮都会重算。
      fs.writeFileSync(STAMP_FILE, JSON.stringify({ lastDate: localToday(), at: new Date().toISOString(), mode: 'file' }, null, 2), 'utf8');
    }
    return;
  }

  const uids = await accountUids();
  if (uids.length === 0) throw new Error('状态接口没有 loomy 账号（DSH 没跑或插件未加载）');
  const bal = balances();
  const hits = hitCounts();
  const cur = (await request('GET', POOL_PATH)).order || [];
  const plan = planOrder(uids, bal, hits);
  const changed = JSON.stringify(cur) !== JSON.stringify(plan.order);
  const result = { at: new Date().toISOString(), date: localToday(), supplier: SUPPLIER, mode: plan.mode, uids, current: cur, target: plan.order, changed, balances: bal, hits };

  if (argv.has('--check')) {
    const ok = check(plan, uids, cur);
    console.log(`依据：${plan.mode === 'balance' ? '登记余额' : plan.mode === 'hits' ? '命中分布' : '自然顺序'}`);
    process.exit(ok ? 0 : 1);
  }

  if (argv.has('--json')) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (argv.has('--auto') || argv.has('--apply')) {
    if (argv.has('--auto')) {
      const st = readJson(STAMP_FILE, {});
      if (st.lastDate === result.date) {
        console.log(`[auto] ${result.date} 已驱动过，跳过（防重复）`);
        return;
      }
    }
    refreshBalances(); // 先拉真余额 → 重新算 plan
    const bal2 = balances();
    const plan2 = planOrder(uids, bal2, hitCounts());
    Object.assign(plan, plan2);
    Object.assign(result, { mode: plan2.mode, target: plan2.order, balances: bal2, changed: JSON.stringify(cur) !== JSON.stringify(plan2.order) });
    if (!result.changed) {
      console.log(`[${argv.has('--auto') ? 'auto' : 'apply'}] 顺序已正确，无需写入：${plan.order.join(' > ')}`);
    } else {
      const before = cur.slice();
      await request('POST', POOL_PATH, { uids: plan.order });
      const after = (await request('GET', POOL_PATH)).order || [];
      const ok = JSON.stringify(after) === JSON.stringify(plan.order);
      result.written = ok;
      result.after = after;
      appendJsonl(AUDIT_FILE, { ...result, before, after });
      console.log(`[${argv.has('--auto') ? 'auto' : 'apply'}] 已写入 poolOrder：${after.join(' > ')}${ok ? '' : ' ⚠ 回读不一致'}`);
      if (!ok) process.exitCode = 2;
    }
    if (argv.has('--auto')) {
      fs.writeFileSync(STAMP_FILE, JSON.stringify({ lastDate: result.date, at: result.at, mode: plan.mode, target: plan.order }, null, 2), 'utf8');
    }
    return;
  }

  // 人读报告（只读）
  console.log(`loomy 账号池驱动（依据：${plan.mode === 'balance' ? '登记余额' : plan.mode === 'hits' ? '命中分布' : '自然顺序'}）`);
  console.log(`  当前顺序：${cur.length ? cur.join(' > ') : '（空＝插件自然顺序）'}`);
  console.log(`  目标顺序：${plan.order.join(' > ')}`);
  console.log(`  是否变更：${changed ? '是' : '否'}`);
  if (plan.mode === 'balance') console.log(`  余额：${Object.entries(bal).map(([k, v]) => `${k}=${v}`).join('  ')}`);
  if (plan.mode === 'hits') console.log(`  命中：${Object.entries(hits).map(([k, v]) => `${k}=${v}`).join('  ')}`);
  console.log(`  写入命令：node scripts/loomy-balance-drive.mjs --apply`);
}

main().catch((e) => {
  console.error('[loomy-balance-drive] ' + (e && e.message ? e.message : e));
  process.exit(1);
});
