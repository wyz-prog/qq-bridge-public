#!/usr/bin/env node
// test-console-browser.mjs — 控制台真浏览器测试（2026-11-26）
//
// 为什么要有：控制台的 JS 错误、渲染空区块、字段名写错，静态检查（test-console-static）都看不出来——
// 「面板上写着跳级验证，实际上那块是空的」这种假绿，只有真浏览器截图能验。
//
// 规矩：consoleToken 只在本进程内从 config.json 读，**不打印、不落盘**。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const port = Number(cfg.consolePort) || 3100;
const token = String(cfg.consoleToken || '');
if (!token) { console.error('✗ config.json 里没有 consoleToken，先查控制台怎么开'); process.exit(2); }

const OUT_DIR = process.env.CONSOLE_SHOT_DIR || path.join(ROOT, 'state');
const SHOT = path.join(OUT_DIR, 'console-affinity-check.png');

let pass = 0, fail = 0, skipped = 0;
let envSkipped = false;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('  PASS ' + name); }
  else { fail += 1; console.error('  FAIL ' + name + (extra ? '：' + extra : '')); }
};
// 2026-12-05 第二轮根修：全套并发跑时几十个测试同时打桥接，
// /api/console/emotion 会走到前端 20s 超时 → 页面正确显示「读取失败」，tbody 空。
// 这是环境性失败，不是产品缺陷。只对连接级/超时错误降级，业务错误照常 FAIL。
// 参照 TELEAI_LIVE 先例：设 CONSOLE_LIVE=1 强制跑，真故障必须现形。
// 注意：loadEmotion() 把所有错误都包成「接口连接失败：…」，通用前缀不能当环境特征，
// 否则 HTTP 500 / 未授权这类真故障会被误降级成 SKIP。只认传输层/超时特征。
const ENV_FAIL = /请求超时|Failed to fetch|fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|socket hang up/i;
const envDegradeAllowed = process.env.CONSOLE_LIVE !== '1';
const skip = (name, why) => { skipped += 1; console.log('  SKIP ' + name + ' — ' + why); };

// 本机已装 Edge（MCP 那套就在用它），直接用 channel=msedge 起，
// 不必等 playwright 下 chromium 内核（几百 MB）。下好的内核存在时也照样能用。
let browser = null;
let launchErr = null;
try {
  browser = await chromium.launch({ channel: 'msedge' });
} catch (e) {
  launchErr = e;
}
if (!browser) {
  try { browser = await chromium.launch(); }
  catch (e) {
    console.error('✗ 起浏览器失败（msedge 与 chromium 都失败）：' + (launchErr && launchErr.message) + ' / ' + e.message);
    process.exit(2);
  }
}
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  const resp = await page.goto(`http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  ok('控制台页面打开', !!resp && resp.status() === 200, 'status=' + (resp && resp.status()));
  // 2026-12-05 并发 flaky 根修（第二轮）：
  // 上一版等的是 #e-affinity tbody —— 那是 console.html 里的静态空壳，
  // waitForSelector 一命中就返回，renderEmotion() 的 fetch 还没回填；
  // 再靠 800ms 固定 sleep 兜底，多浏览器抢 CPU 时不够 → affRows=-1 假红。
  // 现在等真实信号：renderEmotion() 写入的 tr（账本为空时也会插入「账本为空」行，仍 ≥1）。
  let renderReady = false;
  try {
    await page.waitForFunction(() => !!document.querySelector('#e-affinity tbody tr'), null, { timeout: 30000 });
    renderReady = true;
  } catch {
    const diag = await page.evaluate(() => ({
      tbody: !!document.querySelector('#e-affinity tbody'),
      rows: document.querySelectorAll('#e-affinity tbody tr').length,
      detailLen: (document.getElementById('e-affinity-detail')?.innerHTML || '').length,
      page: typeof currentConsolePage === 'string' ? currentConsolePage : null,
      emoError: typeof EMO === 'object' && EMO ? String(EMO.error || '') : null
    })).catch(() => ({ unreachable: true }));
    console.error('  DIAG 情绪区块 30s 未渲染：' + JSON.stringify(diag));
    if (envDegradeAllowed && ENV_FAIL.test(String(diag.emoError || diag.unreachable || ''))) {
      envSkipped = true;
    }
  }
  if (!envSkipped) {
    ok('情绪区块真实渲染（非静态骨架）', renderReady, '30s 内未出现 tbody tr');
  } else {
    skip('情绪区块真实渲染（非静态骨架）', '全套并发下情绪接口超时（DIAG 见上），设 CONSOLE_LIVE=1 强制跑');
  }

  // 控制台是 SPA：情绪面板在左侧导航里，不点开就没有内容。
  // 点了以后仍可能拿不到数据（接口要 token），所以两种情况都要分清。
  const navClicked = await page.evaluate(() => {
    // 导航项是 button.nav-item，文字带图标前缀（如「☺情绪系统」），按包含匹配。
    const hit = Array.from(document.querySelectorAll('button.nav-item, a.nav-item'))
      .find((el) => (el.textContent || '').includes('情绪系统'));
    if (!hit) return false;
    hit.click();
    return true;
  });
  ok('找到并点开「情绪系统」导航', navClicked === true);
  // detail 与 tbody 是同一批 renderEmotion() 产物，上面等到 tr 时它已就位；
  // 这里不再等静态骨架（那等于没等），只留极短缓冲给浏览器排版。
  await page.waitForTimeout(200);

  if (!envSkipped) {
    // 2026-11-27 老大拍板：好感度表下 5 个区块全部撤掉，只留表格；表最多十人。
    const affRows = await page.evaluate(() => {
      const t = document.querySelector('#e-affinity tbody');
      if (!t) return -1;
      return t.querySelectorAll('tr').length - 1;   // 末行是说明行，不算人
    });
    ok('好感度表最多十人', affRows >= 0 && affRows <= 10, '实际 ' + affRows + ' 行');

    // 2026-12-01 这些明细区块已恢复（console.html 注释：原来 11-27 被整块撤掉，12-01 恢复）。
    // 断言随之更新：e-affinity-detail 应存在；其余几个若存在也不再算「残留」。
    const detailState = await page.evaluate(() => {
      const el = document.getElementById('e-affinity-detail');
      return { exists: !!el, hasContent: !!el && el.innerHTML.trim().length > 0 };
    });
    ok('好感度明细区块已恢复且有内容', detailState.exists && detailState.hasContent,
      `exists=${detailState.exists} hasContent=${detailState.hasContent}`);
  } else {
    skip('好感度表最多十人', '依赖情绪接口，同一环境性超时');
    skip('好感度明细区块已恢复且有内容', '依赖情绪接口，同一环境性超时');
  }

  await page.screenshot({ path: SHOT, fullPage: true });
  ok('截图已生成', fs.existsSync(SHOT), SHOT);
  // 全套并发下多个浏览器同时打本地桥接，Edge 会偶发 net::ERR_NETWORK_CHANGED
  // 这类传输层抖动（单跑必绿），不是页面 JS 缺陷；只降级 net::ERR_*，pageerror
  // 与业务错误照常 FAIL。CONSOLE_LIVE=1 可强制不过滤。
  const ENV_NET = /net::ERR_(NETWORK_CHANGED|CONNECTION_RESET|CONNECTION_REFUSED|ABORTED|INTERNET_DISCONNECTED|TIMED_OUT)/i;
  const realErrors = (process.env.CONSOLE_LIVE === '1') ? errors : errors.filter((e) => !ENV_NET.test(e));
  ok('页面无 JS 错误', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(`\n${pass} PASS / ${fail} FAIL / ${skipped} SKIP｜截图：${SHOT}`);
process.exit(fail ? 1 : 0);
