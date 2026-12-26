// T7 效果预览：打开控制台 → 它的一天 → 点「预览归位」→ 截图。
// 只读演示，不写审计；手动预览标「（预览）」，不冒充真实归位事件。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const token = String(cfg.consoleToken || '').trim() || fs.readFileSync(path.join(ROOT, 'state', 'console-token'), 'utf8').trim();
const port = Number(cfg.consolePort || cfg.port || 3100);

let browser;
try { browser = await chromium.launch({ channel: 'msedge' }); }
catch { browser = await chromium.launch(); }
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
await page.goto(`http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });

const nav = page.locator('[data-view="daily-life"]');
if (await nav.count()) await nav.first().click();
await page.waitForTimeout(500);
const tab = page.locator('[data-daily-pane="autonomous"]');
if (await tab.count()) await tab.first().click();
await page.waitForTimeout(900);

await page.locator('#autoHomecomingPreview').click();
await page.waitForTimeout(650);

const state = await page.evaluate(() => {
  const el = document.getElementById('autoHomecoming');
  return el && !el.hidden ? { text: el.innerText.trim(), cls: el.className } : null;
});
const elShot = path.join(ROOT, 'state', 't7-homecoming-element.png');
const pageShot = path.join(ROOT, 'state', 't7-homecoming-page.png');
if (state) await page.locator('#autoHomecoming').screenshot({ path: elShot });
await page.screenshot({ path: pageShot, fullPage: false });
console.log('VISIBLE=' + JSON.stringify(state));
console.log('SHOT_ELEMENT=' + elShot);
console.log('SHOT_PAGE=' + pageShot);
await browser.close();
