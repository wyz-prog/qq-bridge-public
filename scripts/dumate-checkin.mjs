#!/usr/bin/env node
// 百度搭子（DuMate）每日签到 · 浏览器上下文版（playwright + 系统 Edge）。
//
// 背景（2026-12-21 根因查实）：
//   上游签到接口带百度 acs 风控闸门，请求必须由页面里的 acs SDK 生成并挂上
//   `acs-token` 票据头。纯 Node fetch / 复刻请求缺这个票据，会被网关兜底成业务码
//   410105「您当前版本无法参加此活动，请更新成最新版本」（文案是版本闸门，真实判据是风控票据）。
//   实测：真实前端在 Edge 页面里点「立即签到」→ POST 带 acs-token → 200 code:0 签到成功。
//   因此本脚本在真实 Edge 页面里完成签到，让 acs SDK 自动带票据，不手动拼 token。
//
// 账号来自 DSH provider 状态文件（只读，cookie 不出本进程）：
//   D:/agent-data/.dsh/dumate-provider/state.json
// 结果写 D:/qq-bridge/state/dumate-checkin.json，供控制台「账号签到」面板读取。
//
// 用法：
//   node scripts/dumate-checkin.mjs          # 签到全部启用账号并写戳
//   node scripts/dumate-checkin.mjs --json   # 只打印结果 JSON
//   node scripts/dumate-checkin.mjs --dry-run # 只打开页面读状态，不点击
// 退出码：0 全部已签/签到成功；2 有账号登录态过期；1 其它失败。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'state', 'dumate-checkin.json');
const DSH_STATE = process.env.DSH_DUMATE_STATE || 'D:/agent-data/.dsh/dumate-provider/state.json';

const BASE = 'https://dumate.baidu.com';
const CLAIM_PATH = '/api/dumate/points/loginBonus';

const argv = process.argv.slice(2);
const jsonOnly = argv.includes('--json');
const dryRun = argv.includes('--dry-run');

function readJson(p, def = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; }
}

/** 北京时间 YYYY-MM-DD（签到按北京时间翻页）。 */
function bjToday(at = Date.now()) {
  return new Date(at + 8 * 3600_000).toISOString().slice(0, 10);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** cookie 串拆成 {name,value} 列表。 */
function parseCookies(cookie) {
  return String(cookie || '').split(';').map((p) => p.trim()).filter(Boolean).map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i).trim(), value: p.slice(i + 1).trim() };
  });
}

/** 转成 playwright addCookies 结构。BDUSS/STOKEN 挂 .baidu.com，bce-* 挂站点域。 */
function toPlaywrightCookies(pairs) {
  return pairs.map((c) => ({
    name: c.name,
    value: c.value,
    path: '/',
    domain: c.name.startsWith('bce-') ? 'dumate.baidu.com' : '.baidu.com',
    secure: true,
    httpOnly: true,
  }));
}

async function readInfo(page) {
  return page.evaluate(async () => {
    const r = await fetch('/api/dumate/points/loginBonusInfo', {
      credentials: 'include',
      headers: { accept: 'application/json' },
    });
    const t = await r.text();
    let json = null;
    try { json = JSON.parse(t); } catch { /* 不是 JSON 就留 null，调用方按 status/text 兜底 */ }
    return { status: r.status, json };
  });
}

/** 把 message 归一为字符串：可能是字符串，也可能是 {global|message|text} 对象。 */
function messageText(m) {
  if (m == null) return '';
  if (typeof m === 'string') return m;
  if (typeof m === 'object') {
    const g = m.global || m.message || m.text;
    return g != null ? String(g) : JSON.stringify(m);
  }
  return String(m);
}

/** 判定 info 返回是否登录态失效。 */
function isExpired(info) {
  const j = info?.json;
  return info?.status === 401
    || j?.code === 10001 || j?.code === 10006
    || /登录凭证已过期|请重新登录|not logged in/i.test(messageText(j?.message));
}

async function signOne(browser, acc) {
  const row = {
    key: String(acc.id || ''),
    label: String(acc.name || '百度搭子'),
    ok: false,
    result: 'FAIL',
    text: '',
    message: '',
    points: 0,
    totalPoints: 0,
    streak: 0,
    expired: false,
    at: new Date().toISOString(),
  };

  const pairs = parseCookies(acc.cookie);
  if (!pairs.length) {
    row.message = '没有 Cookie，需要重新登录';
    row.text = 'Cookie 为空';
    return row;
  }

  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
  });
  let watch = { code: null, message: '', result: null, status: null };
  try {
    await ctx.addCookies(toPlaywrightCookies(pairs));
    const page = await ctx.newPage();
    page.setDefaultTimeout(20_000);

    page.on('response', async (resp) => {
      // 精确匹配 claim 端点：CLAIM_PATH 是 loginBonusInfo 的真子串，用 includes 会把 info 响应误当成 claim。
      let pathname = '';
      try { pathname = new URL(resp.url()).pathname; } catch { return; }
      if (pathname !== CLAIM_PATH) return;
      watch.status = resp.status();
      try {
        const j = await resp.json();
        watch.code = j.code ?? null;
        watch.message = messageText(j?.message);
        watch.result = j.result ?? null;
      } catch { /* 非 JSON */ }
    });

    await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await sleep(2_500);

    const info = await readInfo(page);
    if (isExpired(info)) {
      row.expired = true;
      row.message = '登录态过期，要重新登录';
      row.text = '登录态过期，要重新登录';
      return row;
    }

    const result = info?.json?.result ?? {};
    const days = Array.isArray(result.signInDays) ? result.signInDays : [];
    const today = bjToday();
    row.totalPoints = Number(result.totalPoints) || 0;
    row.streak = days.length;

    if (result.hasIssued === true || days.includes(today)) {
      row.ok = true;
      row.result = 'ALREADY';
      row.text = '今日已签';
      row.message = '今日已签到，无需再领';
      return row;
    }

    if (dryRun) {
      row.result = 'DRY';
      row.text = `dry-run：可签到（累计 ${row.totalPoints}）`;
      row.message = 'dry-run 未点击';
      return row;
    }

    // 点真实「立即签到」按钮，由前端组请求并自动带 acs-token。
    const btn = page.getByText('立即签到', { exact: false }).first();
    if (!(await btn.count())) {
      row.message = '未找到签到按钮';
      row.text = '未找到签到按钮';
      return row;
    }
    await btn.click();
    await sleep(3_500);

    const after = await readInfo(page);
    const afterResult = after?.json?.result ?? {};
    const afterDays = Array.isArray(afterResult.signInDays) ? afterResult.signInDays : [];
    const flipped = afterResult.hasIssued === true || afterDays.includes(today);

    if (watch.code === 0 && watch.result !== false) {
      row.ok = true;
      row.result = 'OK';
      row.totalPoints = Number(afterResult.totalPoints) || row.totalPoints;
      row.streak = afterDays.length;
      row.points = Math.max(0, row.totalPoints - Number(result.totalPoints || 0));
      row.text = row.points > 0 ? `签到成功 +${row.points}` : '签到成功（积分稍后到账）';
      row.message = row.text;
      return row;
    }

    // 未确认：以二次 info 是否翻到已签为准。
    if (flipped) {
      row.ok = true;
      row.result = 'OK';
      row.totalPoints = Number(afterResult.totalPoints) || row.totalPoints;
      row.streak = afterDays.length;
      row.text = '签到成功（页面回查已签）';
      row.message = row.text;
      return row;
    }

    row.message = watch.message || `签到失败：业务码 ${watch.code ?? '未知'}`;
    row.text = `签到失败：${row.message}`;
    return row;
  } catch (e) {
    row.message = String(e?.message || e).slice(0, 160);
    row.text = `签到异常：${row.message}`;
    return row;
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function main() {
  const state = readJson(DSH_STATE, {}) || {};
  const accounts = (Array.isArray(state.accounts) ? state.accounts : [])
    .filter((a) => a && a.enabled !== false && String(a.cookie || '').trim() !== '');

  let browser;
  const rows = [];
  try {
    browser = await chromium.launch({ headless: true, channel: 'msedge' });
  } catch (e) {
    // 浏览器起不来：直接落一条失败戳，避免控制台一直显示老状态。
    const stamp = {
      at: new Date().toISOString(),
      date: bjToday(),
      ok: false,
      accounts: accounts.map((a) => ({
        key: String(a.id || ''), label: String(a.name || '百度搭子'),
        ok: false, result: 'FAIL', text: '浏览器启动失败', message: String(e?.message || e).slice(0, 120),
        totalPoints: 0, streak: 0, expired: false, at: new Date().toISOString(),
      })),
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(stamp, null, 2) + '\n', 'utf8');
    if (jsonOnly) console.log(JSON.stringify(stamp));
    process.exit(1);
    return;
  }

  try {
    for (let i = 0; i < accounts.length; i += 1) {
      if (i > 0) {
        // 账号间 20–40s 错峰，不零间隔连签。
        await sleep(20_000 + Math.floor(Math.random() * 20_000));
      }
      rows.push(await signOne(browser, accounts[i]));
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const allSigned = rows.length > 0 && rows.every((r) => r.ok);
  const stamp = {
    at: new Date().toISOString(),
    date: bjToday(),
    ok: allSigned,
    accounts: rows,
  };
  try {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(stamp, null, 2) + '\n', 'utf8');
  } catch (e) {
    if (!jsonOnly) console.error(`写戳失败：${e?.message ?? e}`);
  }

  if (jsonOnly) {
    console.log(JSON.stringify(stamp));
  } else if (!rows.length) {
    console.log('没有可签到的搭子账号（插件状态里无启用账号或 Cookie 为空）');
  } else {
    for (const r of rows) console.log(`${r.label}：${r.text}${r.totalPoints ? `（累计 ${r.totalPoints}）` : ''}`);
  }

  const anyExpired = rows.some((r) => r.expired);
  const anyFail = rows.some((r) => !r.ok);
  process.exit(anyExpired ? 2 : (anyFail ? 1 : 0));
}

main().catch((e) => {
  console.error(String(e?.message || e));
  process.exit(1);
});
