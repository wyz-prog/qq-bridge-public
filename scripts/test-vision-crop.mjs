#!/usr/bin/env node
// test-vision-crop.mjs — 守「社区 crop/zoom 真图局部放大接到 vision_describe 链路」。
//
// 背景（2026-12-05 上个会话调研 + community-research 四层）：
//   地基已夯实（vision_describe 真看图 + 火山/智谱/百炼三档后端全上线），
//   OCR 预提取（11-29）与动态分辨率也早已落地；社区组合拳里唯一没接的是
//   crop/zoom —— ViCrop（ICLR2025 免训练注意力裁切，TextVQA 47.8→56.1）/
//   ZoomLynx（zoom_and_super_resolve 返无损裁片+2×/4× 超分），
//   通用结论：「紧凑裁剪比整图高清更有效」（先裁关键区域再送）。
//   反例：无预算、无停止条件会让模型无限无意义 zoom —— 故 zoom 限幅 1~4。
//
// 静态契约 + 真跑单元测试：image-crop.mjs 当库 import 跑裁切；
// mcp-snowluma-safe.js 是 MCP 进程入口，守「工具注册/指引顺序/开关映射」语义。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log(`  ok  ${name}`); pass += 1; }
  catch (e) { console.error(`  FAIL ${name}: ${e.message}`); fail += 1; }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log(`  ok  ${name}`); pass += 1; }
  catch (e) { console.error(`  FAIL ${name}: ${e.message}`); fail += 1; }
}

console.log('\n【A scripts/image-crop.mjs 真跑：裁切 + 放大 + 边界】');
const cropPath = path.join(ROOT, 'scripts', 'image-crop.mjs');
check('scripts/image-crop.mjs 存在', () => assert.ok(fs.existsSync(cropPath), '文件缺失'));

let cropMod = null;
if (fs.existsSync(cropPath)) {
  try { cropMod = await import(pathToFileURL(cropPath).href); }
  catch (e) { console.error(`  FAIL image-crop.mjs 可 import: ${e.message}`); fail += 1; }
}

if (cropMod) {
  check('导出 cropAndZoom 函数', () => assert.equal(typeof cropMod.cropAndZoom, 'function'));
  const sharp = (await import('sharp')).default;

  // 临时 cacheRoot，绝不碰真实 media-cache
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-crop-test-'));
  const src = path.join(tmp, 'src.png');
  await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 220, g: 30, b: 40 } } })
    .png().toFile(src);

  await checkAsync('裁右半(200×200) + 放大2× → 输出 400×400 且落盘 cacheRoot 内', async () => {
    const r = await cropMod.cropAndZoom(src, { region: '0.5,0,1,1', zoom: 2 }, tmp);
    assert.ok(r && r.outPath, '没有返回 outPath');
    assert.ok(r.outPath.startsWith(tmp), `输出越出 cacheRoot: ${r.outPath}`);
    const meta = await sharp(r.outPath).metadata();
    assert.equal(meta.width, 400, `宽度应 400，实 ${meta.width}`);
    assert.equal(meta.height, 400, `高度应 400，实 ${meta.height}`);
    assert.equal(r.crop, '200x200', `裁片元数据应 200x200，实 ${r.crop}`);
  });

  await checkAsync('整图 region 缺省 + zoom=1 → 保持原尺寸 400×200', async () => {
    const r = await cropMod.cropAndZoom(src, { zoom: 1 }, tmp);
    const meta = await sharp(r.outPath).metadata();
    assert.equal(meta.width, 400);
    assert.equal(meta.height, 200);
  });

  await checkAsync('拒绝越界 region（x1>1）', async () => {
    await assert.rejects(() => cropMod.cropAndZoom(src, { region: '0,0,1.5,1' }, tmp));
  });
  await checkAsync('拒绝倒置 region（x1<=x0）', async () => {
    await assert.rejects(() => cropMod.cropAndZoom(src, { region: '0.8,0,0.2,1' }, tmp));
  });
  await checkAsync('拒绝超幅 zoom（>4）', async () => {
    await assert.rejects(() => cropMod.cropAndZoom(src, { region: '0,0,1,1', zoom: 8 }, tmp));
  });
  await checkAsync('拒绝 cacheRoot 之外的源图', async () => {
    const outside = path.join(os.tmpdir(), 'outside-crop-src.png');
    await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toFile(outside);
    await assert.rejects(() => cropMod.cropAndZoom(outside, { region: '0,0,1,1' }, tmp));
  });
}

console.log('\n【B mcp 工具层：工具注册 + 指引顺序 + 开关映射】');
// 【2026-12-19】工具注册已按域拆进 mcp-snowluma-tools-*.mjs，注册点不再在 safe 主文件里。
// 用例改为读「主文件 + 媒体域规格」拼源，语义不变（仍要求 qq_image_crop 真的被 server.tool 注册）。
const mcp = fs.readFileSync(path.join(ROOT, 'src', 'mcp/mcp-snowluma-safe.js'), 'utf8')
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'mcp/mcp-snowluma-tools-media.mjs'), 'utf8');
check('注册 qq_image_crop 工具', () => assert.ok(/server\.tool\(\s*['"]qq_image_crop['"]/.test(mcp), '未注册工具'));
check('qq_image_crop 在 CORE_EXTENSION_TOOLS 常驻（裸名可调）', () => {
  const m = mcp.match(/CORE_EXTENSION_TOOLS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(m && /['"]qq_image_crop['"]/.test(m[1]), '未加入常驻集，指引裸名点它会 unknown tool');
});
check('TOOL_CONFIG_FLAGS 把 qq_image_crop 映射到 imageCrop 开关', () => {
  assert.ok(/qq_image_crop:\s*['"]imageCrop['"]/.test(mcp), '缺开关映射');
});
// 锚点用 server.tool('qq_image_crop'，不能用裸名（文件头 TOOL_CONFIG_FLAGS 也出现裸名）
const cropToolAnchor = mcp.search(/server\.tool\(\s*['"]qq_image_crop['"]/);
check('工具参数含 path / region / zoom', () => {
  assert.ok(cropToolAnchor >= 0, '找不到工具注册块');
  const seg = mcp.slice(cropToolAnchor, cropToolAnchor + 1800);
  assert.ok(/\bpath:/.test(seg) && /\bregion:/.test(seg) && /\bzoom:/.test(seg), '参数不全');
});
// 2026-12-15：vision_describe 已弃用。crop 返回文案现在是「放大后的图像已随本结果返回，直接用视觉看；
// 看不到时可改用 qq_image_scan」。断言按这句语义改，不锁死具体措辞。
check('工具返回指引：放大图直接看，看不到时退到 qq_image_scan', () => {
  assert.ok(cropToolAnchor >= 0, '找不到工具注册块');
  const seg = mcp.slice(cropToolAnchor, cropToolAnchor + 2200);
  assert.ok(/直接用视觉看/.test(seg) && /qq_image_scan/.test(seg), '没告诉模型下一步怎么办');
});
check('qq_get_message_images 指引里 crop 在主通道之后、网格兜底之前', () => {
  const s = mcp.indexOf('按下面的顺序真看图');
  const e = mcp.indexOf('读的都是桥接归一化后落盘', s);
  const guide = s >= 0 && e > s ? mcp.slice(s, e) : '';
  // 2026-12-15：主通道从 vision_describe 换成 qq_get_message_images（直接把原图给模型看）。
  const iMain = guide.indexOf('qq_get_message_images');
  const iCrop = guide.indexOf('qq_image_crop');
  const iScan = guide.indexOf('qq_image_scan');
  assert.ok(iMain >= 0 && iCrop > iMain && iScan > iCrop,
    `顺序错 main@${iMain} crop@${iCrop} scan@${iScan}`);
});
check('指引写明 zoom 有预算上限（防无限放大）', () => {
  const s = mcp.indexOf('按下面的顺序真看图');
  const e = mcp.indexOf('读的都是桥接归一化后落盘', s);
  const guide = s >= 0 && e > s ? mcp.slice(s, e) : '';
  assert.ok(/2[~～-]?4|最多|上限|预算|别反复|一两次/.test(guide), '没写放大预算约束');
});

console.log('\n【C config.json：独立开关 + needs 文案】');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
check('socialV2.tools.imageCrop 缺省开（!==false）', () => assert.notEqual(cfg.socialV2?.tools?.imageCrop, false));
check('_imageCropNote needs 文案存在且说明「裁关键区域+放大+vision_describe」', () => {
  const note = cfg.socialV2?.tools?._imageCropNote || '';
  assert.ok(/crop|裁/.test(note) && /放大|zoom/.test(note) && /vision_describe/.test(note), `文案不足: ${note}`);
});

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
