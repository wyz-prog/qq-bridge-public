// T8 效果预览：打开控制台 → 它的一天 → 资源节拍卡，拍真实状态与模拟状态。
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
await page.waitForTimeout(400);
// 走产品自己的加载函数强制重拉，避免首屏竞态（只读，不写审计）。
await page.evaluate(() => loadAutonomousView(true));
await page.waitForTimeout(1200);

const shots = [];
async function shot(name) {
  const text = await page.locator('#autoResourceBody').innerText().catch(() => '');
  const p = path.join(ROOT, 'state', `t8-resource-${name}.png`);
  await page.locator('#autoResourceCard').screenshot({ path: p });
  shots.push({ name, text: text.replace(/\n/g, ' '), path: p });
}

await shot('real');
for (const name of ['normal', 'battery', 'highload']) {
  await page.locator('#autoResourceDemo').click();
  await page.waitForTimeout(500);
  await shot(name);
}

for (const s of shots) console.log(`${s.name}: ${s.text}\n  -> ${s.path}`);
await browser.close();
