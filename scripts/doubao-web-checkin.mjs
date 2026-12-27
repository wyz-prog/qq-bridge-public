#!/usr/bin/env node
/**
 * 豆包工作签到 · Node 版（网页活动页 + 客户端 UA + 解密 Cookie）
 *
 * 移植自 tututashu/doubao-auto-checkin 的核心思路（社区实测跑通的那条路）:
 *   解密客户端 Cookie → 无头浏览器 + SamanthaDoubao UA → 打开网页活动页 →
 *   页面 JS 自己签名 → 真人式点击签到。
 * 区别于我们之前被 710010702 挡死的「客户端窗口 CDP 点 launcher 页」——
 * 这条走的是 www.doubao.com/pc/agent-explore 网页活动页。
 *
 * 依赖: 本机 node_modules/playwright（已有）+ 本机 Edge（channel: msedge）
 * Cookie 来源: doubao-export-cookies.py 导出的 data/exported-cookies.json
 *
 * 用法:
 *   node doubao-web-checkin.mjs --dry-run        # 只打开页面读状态, 不点击
 *   node doubao-web-checkin.mjs --json           # 真签, 输出 JSON
 *   node doubao-web-checkin.mjs --export-only    # 只调 Python 导出 Cookie
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { chromium } from 'playwright';
import { decideRotation, visitsExhausted, bumpVisit,
         MAX_VISITS_PER_ACCOUNT_PER_DAY } from '../src/doubao-checkin-schedule.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const COOKIE_JSON = path.join(DATA, 'exported-cookies.json');
const SHOT_DIR = path.join(DATA, 'shots');
const GUARD_FILE = path.join(ROOT, 'state', 'doubao-checkin-guard.json');
// 控制台 /api/accounts-overview 读的是这个文件（不是 guard）。web 脚本原来只写 guard，
// 面板就一直显示 11:53 老 CDP 留下的 frozen 误报。
const RESULT_FILE = path.join(ROOT, 'state', 'doubao-checkin.json');
// 频率闸门：两次真实运行之间至少隔 15 分钟（跨天归零）。手动补签/自动链/直接跑脚本都受同一闸门。
const RUN_STAMP_FILE = path.join(ROOT, 'state', 'doubao-checkin-run.json');
const MIN_RUN_INTERVAL_MS = 15 * 60_000;
// 按号每日访问预算：社区口径每号每天最多访问活动页 3 次。北京日 key，跨天自然归零。
const VISIT_FILE = path.join(ROOT, 'state', 'doubao-checkin-visits.json');
const DOCK_STATE = path.join(process.env.APPDATA || '/home/user/AppData/Roaming', 'dsh-doubao-dock', 'state.json');
const ACTIVITY_URL = 'https://www.doubao.com/pc/agent-explore';
const CLIENT_UA_VERSION = '2.39.12';
const CLIENT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 ' +
  `SamanthaDoubao/${CLIENT_UA_VERSION}`;

const CLICK_TEXTS = ['立即签到', '立即领取', '签到领额度', '今日签到', '签到'];
const ALREADY_TEXTS = ['已签到', '明日再来', '今日已领'];
const SUCCESS_TEXTS = ['签到成功', '领取成功', '明日再来'];
// 风控码: 命中立即熔断, 不再重试（710010702=代签识别, 作废当天额度）
const RISK_CODES = ['710010702'];

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const AS_JSON = argv.includes('--json');
const NO_JITTER = argv.includes('--no-jitter');
const EXPORT_ONLY = argv.includes('--export-only');

function log(msg) {
  if (AS_JSON) return; // JSON 模式保持 stdout 干净
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bjDate = (at = Date.now()) => new Date(at + 8 * 3600_000).toISOString().slice(0, 10);

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
// 距上次运行是否过近。跨天放行（新的一天必须能补签），不拿昨天的间隔卡今天。
function tooSoon(lastRunAt, now = Date.now(), minMs = MIN_RUN_INTERVAL_MS) {
  if (!lastRunAt) return false;
  if (bjDate(Number(lastRunAt)) !== bjDate(now)) return false;
  return now - Number(lastRunAt) < minMs;
}
function markRun(now = Date.now()) {
  atomicWrite(RUN_STAMP_FILE, JSON.stringify({ lastRunAt: now }));
}
// 全号今日已签 → 连 Edge 都不启动，零网络访问。未确认(submitted)/熔断不算已签。
function allAccountsDone(accounts, guard, today) {
  const list = Array.isArray(accounts) ? accounts : [];
  return list.length > 0 && list.every((a) => {
    const s = guard?.[a?.profile]?.submitted;
    return !!s && s.date === today && (s.status === 'success' || s.status === 'already');
  });
}
// 原子写：先写临时文件再 rename。半截 JSON 会让 guard 的幂等/熔断状态丢失 → 重复点击 → 风控。
function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function saveGuard(g) {
  atomicWrite(GUARD_FILE, JSON.stringify(g, null, 2));
}
// 跨进程锁：自动链 execFile 与手动补签可能同时起两个进程，一起点同一批号会重复点击。
const LOCK_FILE = path.join(ROOT, 'state', 'doubao-checkin.lock');
const LOCK_MAX_AGE_MS = 30 * 60_000;
function acquireLock(now = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    const fd = fs.openSync(LOCK_FILE, 'wx');
    fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, at: now }));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e?.code !== 'EEXIST') return false; // 拿不准就保守不跑，宁可少签一次
    try {
      const age = now - Number(JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')).at || 0);
      if (age <= LOCK_MAX_AGE_MS) return false;
      fs.unlinkSync(LOCK_FILE); // 进程崩溃留下的陈旧锁可抢占，不留死锁
      return acquireLock(now);
    } catch { return false; }
  }
}
function releaseLock() {
  try { fs.unlinkSync(LOCK_FILE); } catch {}
}

// 按号每日访问预算（社区口径：每号每天最多访问活动页 3 次）。
// visits 是进程内可变状态；文件是跨进程真相源。记账在访问页面之前，崩溃也只算一次。
let visits = {};
function loadVisits() { visits = readJson(VISIT_FILE, {}); }
function saveVisits(v) {
  visits = v;
  atomicWrite(VISIT_FILE, JSON.stringify(v, null, 2));
}

// 调用 Python 导出 Cookie（解密只在 Python 侧做, 复用已跑通的逻辑）
function exportCookies() {
  log('调用 Python 解密客户端 Cookie…');
  execFileSync(process.execPath === 'node' ? 'python' : 'python',
    [path.join(ROOT, 'doubao-export-cookies.py'), COOKIE_JSON],
    { cwd: ROOT, stdio: AS_JSON ? 'ignore' : 'inherit' });
}

// 拟人点击: 曲线移动 + 认知停顿 + 随机按压, 降低 710010702 行为层识别概率
async function humanClick(page, x, y) {
  const startX = x + (Math.random() * 60 - 30);
  const startY = y + (Math.random() * 40 + 30);
  const steps = 18 + Math.floor(Math.random() * 10);
  await page.mouse.move(startX, startY);
  await sleep(400 + Math.random() * 900); // 出发前先"看"一会儿
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = 1 - Math.pow(1 - t, 3); // ease-out: 起步快, 临近减速
    const nx = startX + (x - startX) * ease + Math.sin(t * Math.PI * 2) * 2;
    const ny = startY + (y - startY) * ease + Math.cos(t * Math.PI * 2) * 2;
    await page.mouse.move(nx, ny);
    await sleep(12 + Math.random() * 18);
  }
  await sleep(180 + Math.random() * 420); // 落点停顿
  await page.mouse.down();
  await sleep(60 + Math.random() * 90); // 按压时长随机
  await page.mouse.up();
}

// 找签到按钮坐标（精确文案优先, 取可见的最小元素）
async function findButton(page) {
  for (const text of CLICK_TEXTS) {
    try {
      const loc = page.getByText(text, { exact: false });
      const n = await loc.count();
      for (let i = 0; i < n; i++) {
        const el = loc.nth(i);
        if (await el.isVisible()) {
          const box = await el.boundingBox();
          if (box && box.width > 0 && box.height > 0) {
            return { text, x: box.x + box.width / 2, y: box.y + box.height / 2 };
          }
        }
      }
    } catch { /* 继续下一个文案 */ }
  }
  return null;
}

async function pageText(page) {
  try { return (await page.locator('body').innerText()).slice(0, 4000); } catch { return ''; }
}

function judge(body) {
  if (body.includes('每日签到') && !body.includes('立即签到')) return 'already';
  for (const t of ALREADY_TEXTS) if (body.includes(t)) return 'already';
  for (const t of SUCCESS_TEXTS) if (body.includes(t)) return 'success';
  return 'unknown';
}

// 捕获签到请求的业务码（只留 code/message, 不回显凭证）
function watchCheckinResp(page) {
  const state = { code: null, message: null, status: null, resp: null };
  page.on('response', async (resp) => {
    const u = resp.url();
    if (!u.includes('/alice/ug/campaign/landing/checkin')) return;
    state.status = resp.status();
    try {
      const j = await resp.json();
      state.code = j.code ?? (j.data && j.data.code) ?? null;
      state.message = j.message || '';
      state.resp = { code: state.code, message: state.message };
    } catch { /* 非 JSON 响应, 忽略 */ }
  });
  return state;
}

// 2026-12-05：控制台按 dock label 做 resultByLabel[r.label] 匹配，而 web 的 label
// 来自 cookie（账号1-率土mz / 账号2），两者对不上 → 必须按账号池顺序把 profile
// 映射到 dock 的 id/label，否则面板永远读不到真实签到结果。
// 只挑白名单字段落盘，凭证零回显。
function buildCheckinResultFile(results, dockState, at) {
  const accounts = Array.isArray(dockState?.accounts) ? dockState.accounts : [];
  const pool = Array.isArray(dockState?.accountPoolIds) ? dockState.accountPoolIds : accounts.map((a) => a.id);
  const byProfile = new Map();
  pool.forEach((id, i) => {
    const acc = accounts.find((a) => a.id === id);
    const r = results[i];
    if (acc && r?.profile) byProfile.set(r.profile, { id: acc.id, label: acc.label });
  });
  return {
    at: new Date(at).toISOString(),
    date: bjDate(at),
    results: results.map((r) => {
      const m = byProfile.get(r.profile) || {};
      return {
        id: m.id || r.id || '',
        label: m.label || r.label || '',
        profile: r.profile || '',
        status: r.status,
        reason: r.reason || '',
      };
    }),
  };
}
function writeCheckinResult(results, dock) {
  try {
    atomicWrite(RESULT_FILE, JSON.stringify(buildCheckinResultFile(results, dock, Date.now()), null, 2) + '\n');
  } catch (e) {
    log(`结果文件写入失败（不影响签到）: ${e?.message ?? e}`);
  }
}

async function signOne(acc, guard, browser, dry) {
  const id = acc.profile;
  const g = guard[id] || {};
  const now = Date.now();

  // 前置闸: 北京日历日已提交 / 风控熔断未解冻 → 跳过
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  if (g.until && g.until > now) {
    return { label: acc.label, status: 'frozen',
             reason: `风控熔断至 ${new Date(g.until).toISOString()}` };
  }
  if (g.submitted && g.submitted.date === today) {
    // 幂等回查：guard 里记的是 success 就必须回 success，否则控制台会把已签的号显示成未签。
    const done = g.submitted.status === 'success' || g.submitted.status === 'already';
    return { label: acc.label, status: done ? 'success' : 'submitted',
             reason: done ? '今日已签（幂等回查，不重复点击）' : '今日已提交过, 只回查不重复点击' };
  }
  if (!acc.logged) {
    return { label: acc.label, status: 'error', reason: '未登录(无 sessionid/sec_id)' };
  }

  // 按号每日访问预算：真正打开活动页之前先记账。社区口径每号每天最多 3 次，
  // 到顶直接返回 budget，零网络访问——否则一个没签上的号会被 30min 巡检一天开 48 次页面。
  const dayKey = bjDate();
  if (visitsExhausted(visits, id, dayKey, MAX_VISITS_PER_ACCOUNT_PER_DAY)) {
    return { label: acc.label, status: 'budget',
             reason: `今日已访问活动页 ${MAX_VISITS_PER_ACCOUNT_PER_DAY} 次（社区防封上限），本日不再打开` };
  }
  if (!dry) saveVisits(bumpVisit(visits, id, dayKey)); // 访问前先记账，崩溃也只算一次；dry-run 不消耗预算

  const ctx = await browser.newContext({
    userAgent: CLIENT_UA,
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
  });
  try {
    await ctx.addCookies(acc.cookies);
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    const watch = watchCheckinResp(page);

    log(`[${acc.label}] 打开活动页…`);
    await page.goto(ACTIVITY_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(3000);

    let body = await pageText(page);
    // 客户端专属拦截 / 登录态失效
    if (body.includes('仅支持在豆包电脑版')) {
      return { label: acc.label, status: 'error', reason: '活动仅限客户端参与(网页通道被拦)' };
    }
    if (body.includes('扫码登录') || (!body.includes('立即签到') && !body.includes('签到') && !body.includes('已签到'))) {
      return { label: acc.label, status: 'error', reason: '登录态失效或活动页未渲染' };
    }

    // 幂等前置: 已签则跳过点击
    let pre = judge(body);
    if (pre === 'already') {
      return { label: acc.label, status: 'already', reason: '今日已签(按钮已消失)' };
    }
    if (dry) {
      return { label: acc.label, status: 'dry-run', reason: `找到活动页, 预判定=${pre}` };
    }

    // 真人式点击
    const btn = await findButton(page);
    if (!btn) {
      return { label: acc.label, status: 'inactive', reason: '未找到签到按钮' };
    }
    log(`[${acc.label}] 拟人点击「${btn.text}」 @(${Math.round(btn.x)},${Math.round(btn.y)})`);
    await humanClick(page, btn.x, btn.y);
    await sleep(3500);

    // 业务码判定（优先, 比页面文案更准）
    if (watch.code != null) {
      const code = String(watch.code);
      if (RISK_CODES.includes(code)) {
        guard[id] = { ...g, until: Date.now() + 24 * 3600_000, code,
                      at: new Date().toISOString(),
                      note: '网页活动页点击返回代签识别码, 熔断 24h' };
        delete guard[id].submitted;
        saveGuard(guard);
        return { label: acc.label, status: 'frozen', reason: `风控码 ${code} 命中, 熔断 24h` };
      }
    }

    body = await pageText(page);
    let result = judge(body);
    if (result === 'already' && btn) result = 'success'; // 点击后按钮消失 = 本次签上

    // 截图留痕
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const shot = path.join(SHOT_DIR, `${id.replace(/[\\/]/g, '_')}-${Date.now()}.png`);
    try { await page.screenshot({ path: shot, fullPage: false }); } catch {}

    if (result === 'success') {
      guard[id] = { ...g, submitted: { date: today, at: new Date().toISOString(), status: 'success' } };
      saveGuard(guard);
      return { label: acc.label, status: 'success', reason: '签到成功', screenshot: shot };
    }
    // 未确认: 记 submitted, 后续只回查不重复点
    guard[id] = { ...g, submitted: { date: today, at: new Date().toISOString(), status: 'submitted' } };
    saveGuard(guard);
    return { label: acc.label, status: 'submitted',
             reason: watch.code ? `业务码 ${watch.code}, 页面未确认` : '页面未确认',
             screenshot: shot, bizCode: watch.code };
  } finally {
    await ctx.close().catch(() => {});
  }
}

(async () => {
  if (!fs.existsSync(COOKIE_JSON) || EXPORT_ONLY) exportCookies();
  const data = readJson(COOKIE_JSON, { accounts: [] });
  const accounts = (data.accounts || []).filter((a) => a.logged);
  const guard = readJson(GUARD_FILE, {});
  loadVisits(); // 按号每日访问预算（文件是跨进程真相源）

  // 频率闸门：距上次运行不足 15min → 直接退，不开浏览器、不访问活动页。
  // 手动补签按钮、自动链、直接跑脚本共用这一闸；跨天自动放行。
  const runStamp = readJson(RUN_STAMP_FILE, {});
  const lastRunAt = Number(runStamp.lastRunAt || 0);
  if (tooSoon(lastRunAt, Date.now())) {
    const waitMin = Math.max(1, Math.ceil((MIN_RUN_INTERVAL_MS - (Date.now() - lastRunAt)) / 60_000));
    const out = { result: 'TOO_SOON',
                  error: `距上次签到检查不足 ${MIN_RUN_INTERVAL_MS / 60_000} 分钟，${waitMin} 分钟后再试（控频保护，未访问页面）` };
    if (AS_JSON) console.log(JSON.stringify(out)); else log(out.error);
    process.exitCode = 4;
    return;
  }

  // 跨进程锁：自动链与手动补签可能同时起两个进程，一起点同一批号是重复点击的主因。
  if (!acquireLock()) {
    const out = { result: 'LOCKED', error: '另一个签到进程正在运行，本次跳过' };
    if (AS_JSON) console.log(JSON.stringify(out)); else log(out.error);
    process.exitCode = 3;
    return;
  }
  try {
    markRun(); // 记本次运行时刻（原子写）；无论后面成功失败都算一次检查，防止密集重试。
    // 全号今日已签 → 不启动 Edge，零网络访问；顺手把结果文件补回去供控制台读。
    if (allAccountsDone(accounts, guard, bjDate())) {
      const rows = accounts.map((a) => ({ profile: a.profile, label: a.label,
                                          status: 'success', reason: '今日已签（短路，未访问页面）' }));
      if (!DRY) writeCheckinResult(rows, readJson(DOCK_STATE, {}));
      const out = { result: 'done', accounts: rows };
      if (AS_JSON) console.log(JSON.stringify(out, null, 2));
      else log('全号今日已签，未启动浏览器');
      return;
    }
    log(`账号: ${accounts.map((a) => `${a.label}(${a.profile})`).join(', ')}`);
    let browser;
    try {
      browser = await chromium.launch({ headless: true, channel: 'msedge' });
    } catch (e) {
      const out = { result: 'BROWSER', error: String(e.message).slice(0, 200) };
      if (AS_JSON) console.log(JSON.stringify(out)); else log(`浏览器启动失败: ${e.message.slice(0, 150)}`);
      process.exitCode = 2;
      return;
    }

    const results = [];
    let stopAll = false;
    for (const acc of accounts) {
      if (stopAll) break;
      let attempt = 0;
      while (true) {
        const r = await signOne(acc, guard, browser, DRY);
        // dry-run 不真点，不做轮换决策；真签按 stop/next/retry 走，避免任何错误都换号。
        const rot = DRY ? { action: 'next', cooldownMs: 0 } : decideRotation(r);
        log(`[${acc.label}] ${r.status} — ${r.reason}；轮换决策=${rot.action}`);
        if (rot.action === 'retry' && attempt < 1 && !NO_JITTER) {
          attempt += 1;
          log(`瞬错，短避让 ${Math.round(rot.cooldownMs / 1000)}s 后重试当前号（不换号）`);
          await sleep(rot.cooldownMs || 60_000);
          continue;
        }
        results.push({ ...r, profile: acc.profile, id: acc.id || '' });
        if (rot.action === 'stop') {
          stopAll = true;
          log(`轮换 stop（${rot.kind || r.status}）：停整池，避免连锁风控`);
        }
        break;
      }
      // 账号间错峰（dry-run 或显式 no-jitter 时不等待）
      const nextIdx = results.length;
      if (!stopAll && !DRY && !NO_JITTER && nextIdx < accounts.length) {
        const wait = 180_000 + Math.floor(Math.random() * 120_000); // 180–300s
        log(`错峰等待 ${Math.round(wait / 1000)}s…`);
        await sleep(wait);
      }
    }
    await browser.close().catch(() => {});

    // 真签才写结果文件：dry-run 不能覆盖面板上的真实签到状态。
    if (!DRY) writeCheckinResult(results, readJson(DOCK_STATE, {}));

    const out = { result: results.some((r) => r.status === 'success') ? 'success'
                   : results.some((r) => r.status === 'submitted') ? 'submitted'
                   : 'done',
                  accounts: results };
    if (AS_JSON) console.log(JSON.stringify(out, null, 2));
    else log(`完成: ${JSON.stringify(results.map((r) => `${r.label}=${r.status}`))}`);
  } finally {
    releaseLock();
  }
})();
