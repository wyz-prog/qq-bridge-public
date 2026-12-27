// 一次性截图验收脚本（2026-11-22）：家会话上下文圆环是否在真机 console 页可见。
// 用法：
//   D:/qq-bridge 下执行
//   PLAYWRIGHT_MODULE="<...>/.mcp-xxxx/node_modules/playwright" node scripts/shot-ctxring.mjs <url> <out.png>
// 说明：本机没装独立 playwright，但 Playwright MCP 自带一份，用它即可。
// 只做「打开页面 → 切到二代仿真 → 等圆环出数 → 截图」，不改任何状态。
import fs from 'node:fs';
import path from 'node:path';

const url = process.argv[2];
const out = process.argv[3] || path.resolve('state/ctxring.png');
if (!url) {
  console.error('用法: node scripts/shot-ctxring.mjs <console url with token> [out.png]');
  process.exit(2);
}

let pw;
try {
  pw = await import('playwright');
} catch {
  const mod = process.env.PLAYWRIGHT_MODULE;
  if (!mod) {
    console.error('未找到 playwright，请设 PLAYWRIGHT_MODULE 指向包含 playwright 的 node_modules 目录');
    process.exit(3);
  }
  const base = mod.replace(/^file:\/\/\//, '').replace(/\\/g, '/').replace(/\/+$/, '');
  const entry = base.endsWith('.js') ? base : base + '/index.js';
  const m = await import('file:///' + entry);
  // 这个包的 index.js 走的是 playwright-core 的「已连接对象」形态，chromium 挂在 default 上
  pw = m.chromium ? m : (m.default && m.default.chromium ? m.default : m);
}

const browser = await pw.chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(1500);

// 切到「二代仿真」视图：圆环只在该 section 里
await page.evaluate(() => {
  const b = document.querySelector('[data-view="social-v2"]') || document.querySelector('[data-nav="social-v2"]');
  if (b) b.click();
});
await page.waitForTimeout(2500);

// 等圆环出真实读数（不是「—」）
let ring = null;
for (let i = 0; i < 20; i++) {
  ring = await page.evaluate(() => {
    const pct = document.getElementById('ctxRingPct');
    const main = document.getElementById('ctxRingMain');
    const sub = document.getElementById('ctxRingSub');
    const arc = document.getElementById('ctxRingArc');
    if (!pct) return null;
    return {
      pct: pct.textContent.trim(),
      main: main ? main.textContent.trim() : null,
      sub: sub ? sub.textContent.trim() : null,
      dash: arc ? arc.getAttribute('stroke-dasharray') : null,
      stroke: arc ? (arc.style.stroke || arc.getAttribute('stroke')) : null,
      visible: Boolean(pct.offsetParent),
    };
  });
  if (ring && ring.pct && ring.pct !== '—') break;
  await page.waitForTimeout(500);
}

// 滚到圆环位置再截，保证截图里能看到
await page.evaluate(() => {
  const g = document.getElementById('ctxRingGroup');
  if (g) { if (g.tagName === 'DETAILS') g.open = true; g.scrollIntoView({ block: 'center' }); }
});
await page.waitForTimeout(600);
await page.screenshot({ path: out, fullPage: false });
await page.locator('#ctxRingGroup').screenshot({ path: out.replace(/\.png$/, '-crop.png') }).catch(() => {});

console.log(JSON.stringify({ ok: true, out, ring, errors: errs.slice(0, 5) }, null, 2));
await browser.close();
