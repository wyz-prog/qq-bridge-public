// 真看图通道回归用例（2026-12-05 19:4x）
//
// 守护对象：用户 2026-12-05 定调「先别管转述，我要他先是真能看图」+ 案例 20261114。
// 真看图 = 模型调 vision_describe 读落盘原图（真视觉模型看像素），
// 不是 qq_image_scan 的像素网格（用户：看了跟没看一样 = 色块），也不是转述结论。
//
// 现状 bug：mcp-snowluma-safe.js 指引把 vision_describe 标成「兜底、精度不如网格」，
// qq_image_scan 排第一 → 模型每次调网格成功 → vision_describe 0 次调用 → 小吉只看到色块。
//
// 静态契约测试：src/mcp-snowluma-safe.js 是 MCP server 进程入口，不能当库 import。
// 守「指引文字顺序」这个语义，不替代真机链路（真机要用户发图后看 tool-calls）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const mcp = fs.readFileSync(path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js'), 'utf8');

console.log('\n【qq_get_message_images 指引：vision_describe 必须是看图主通道】');
// 找到那段「按这个顺序处理」的指引
const guideStart = mcp.indexOf('先开眼真看图，别急着说看不见');
const guideEnd = mcp.indexOf('两条读的都是桥接归一化后落盘的同一份字节', guideStart);
const guide = guideStart >= 0 && guideEnd > guideStart ? mcp.slice(guideStart, guideEnd) : '';
check('存在看图指引段', guide.length > 0);

// ① vision_describe 必须出现在网格之前（主通道）
const iDescribe = guide.indexOf('vision_describe');
const iScan = guide.indexOf('qq_image_scan');
check('vision_describe 出现在 qq_image_scan 之前（真看图优先）', iDescribe >= 0 && iScan >= 0 && iDescribe < iScan,
  `describe@${iDescribe} scan@${iScan}`);

// ② 不能再把 vision_describe 标成「兜底 / 精度不如网格」
check('不再把 vision_describe 写成「兜底」', !/才退到\s*vision_describe|退到 vision_describe 让它转述/.test(guide));
check('不再说 vision_describe「精度不如网格」', !/精度不如/.test(guide));

// ③ 主通道措辞：vision_describe 要看真实画面/原图，不是转述别人结论
check('vision_describe 明确为「看原图/真实画面」', /vision_describe[\s\S]{0,160}(原图|画面|字节|真视觉模型|真能看)/.test(guide));

console.log('\n【qq_image_scan 工具描述：降为兜底，不再自称真看图】');
const scanDescStart = mcp.indexOf("'把一张本地图片编码成");
const scanDescEnd = mcp.indexOf("path: z.string().describe", scanDescStart);
const scanDesc = scanDescStart >= 0 && scanDescEnd > scanDescStart ? mcp.slice(scanDescStart, scanDescEnd) : '';
check('qq_image_scan 描述提到 vision_describe 是更优先的真看图', /vision_describe/.test(scanDesc));
check('qq_image_scan 不再自称「这不是转述，是原图的真实采样」',
  !/这不是转述[，,]是原图的真实采样/.test(scanDesc));

console.log('\n【落盘通道仍在（真看图的前提）】');
check('mq_get_message_images 仍回传 localPath', /img\.localPath\s*\?\s*`（本地路径/.test(mcp));
check('sticker 工具仍指引 vision_describe 读本地路径', /调用 vision_describe，paths 传/.test(mcp));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
