#!/usr/bin/env node
// test-vision-no-fake-see.mjs — 守「不让目录声明制造假看图」。
//
// 2026-12-05 20:36 现场：trustCatalogImages=true 让 catalogTierCanSeeImages 判
// wps-lingxi/deepseek-v4.1-flash「目录声明支持图片且全闸门放行 → 链档自己直读原图」，
// 原图内联进 DSH → 投影层换成占位符（11-14 老问题）→ 模型没拿到 localPath →
// vision_describe 0 次调用 → 只能靠色块猜，回「糊糊的暖色调」。
//
// 真看图只有一条确定性通道（11-14 案例验证）：落盘 localPath → 模型调 vision_describe
// 读原图字节。目录声明 image ≠ 真能看图（11-17 已证 twin 注册 ≠ 真看图，今日再证一层）。
//
// 本用例守三条：
//   ① config.json 的 trustCatalogImages 必须为 false（假看图捷径的总闸关着）；
//   ② catalogTierCanSeeImages() 在开关关闭时恒 false（即便目录声明 image）；
//   ③ mcp-snowluma-safe.js 里 vision_describe 仍是 qq_get_message_images 的主通道
//      （本次改动不能把已修好的真看图指引弄丢）。
import fs from 'node:fs';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = 'D:/qq-bridge';
const src = bridgeSource();
const cfg = JSON.parse(fs.readFileSync(`${ROOT}/config.json`, 'utf8'));
// 【2026-12-19】qq_get_message_images 的注册与指引已搬到 src/mcp-snowluma-tools-media.mjs，
// 这里读「主文件 + 媒体域规格」拼源，避免把「文件搬家」误判成「能力消失」。
const mcp = fs.readFileSync(`${ROOT}/src/mcp/mcp-snowluma-safe.js`, 'utf8')
  + '\n' + fs.readFileSync(`${ROOT}/src/mcp/mcp-snowluma-tools-media.mjs`, 'utf8');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log(`  ok  ${name}`); pass += 1; }
  catch (e) { console.error(`  FAIL ${name}: ${e.message}`); fail += 1; }
}
function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  let i = source.indexOf('{', start), depth = 0;
  for (; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') { depth -= 1; if (depth === 0) return source.slice(start, i + 1); }
  }
  assert.ok(false, `${signature} 大括号不配对`);
}

console.log('[1] config.json：假看图捷径总闸必须关着');
{
  const actuallyOn = cfg?.socialV2?.media?.imageDescribe?.trustCatalogImages === true;
  check('trustCatalogImages 不为 true（目录声明不得触发链档直读原图）', () => {
    assert.strictEqual(actuallyOn, false,
      'trustCatalogImages=true 会让 catalogTierCanSeeImages 判「链档自己直读原图」，原图被 DSH 投影成占位符 → 模型拿不到 localPath → vision_describe 不调 → 假看图');
  });
  check('_trustCatalogImagesNote 说明已更新为关闭态', () => {
    const note = String(cfg?.socialV2?.media?.imageDescribe?._trustCatalogImagesNote || '');
    assert.ok(/关闭|false|假看图占位符|直读原图≠真看图/.test(note),
      '注释要说明为什么关——目录声明 image 不等于真能看图，原图内联会被投影层换成占位符');
  });
}

console.log('\n[2] catalogTierCanSeeImages：开关关闭时恒 false');
{
  const fn = sliceFunction(src, 'function catalogTierCanSeeImages(');
  const mk = (on) => {
    const IMAGE_DESCRIBE = { trustCatalogImages: on };
    const VISION_BLIND_TIERS = new Set();
    const VISION_TWIN_MISSING = new Set();
    const isTierBlocked = () => false;
    const tierHealth = new Map();
    const recentBadCount = () => 0;
    const tierProbe = () => null;
    const visionProviderExcluded = () => false;
    const visionTierPaidAllowed = () => true;
    const catalogDeclaresImage = () => true; // 即便目录声明 image
    const visionTierFitsContext = () => true;
    return new Function(
      'IMAGE_DESCRIBE', 'VISION_BLIND_TIERS', 'VISION_TWIN_MISSING', 'isTierBlocked',
      'tierHealth', 'recentBadCount', 'tierProbe', 'visionProviderExcluded',
      'visionTierPaidAllowed', 'catalogDeclaresImage', 'visionTierFitsContext',
      `${fn}\nreturn catalogTierCanSeeImages;`
    )(IMAGE_DESCRIBE, VISION_BLIND_TIERS, VISION_TWIN_MISSING, isTierBlocked,
      tierHealth, recentBadCount, tierProbe, visionProviderExcluded,
      visionTierPaidAllowed, catalogDeclaresImage, visionTierFitsContext);
  };
  check('开关关 + 目录声明 image → 仍 false（不制造假看图）', () => {
    const picked = { provider: 'wps-lingxi', model: 'deepseek-v4.1-flash' };
    assert.strictEqual(mk(false)(picked, 'private:x'), false);
  });
  check('canReceiveImages 尊重开关（关时 catalog 不放行原图）', () => {
    const cr = sliceFunction(src, 'function canReceiveImages(target) {');
    assert.ok(/trustCatalogImages/.test(cr), 'canReceiveImages 必须读开关');
    assert.ok(/if \(IMAGE_DESCRIBE\.trustCatalogImages && catalogDeclaresImage/.test(cr),
      'catalog 放行必须带 trustCatalogImages 前置条件，关时不放行');
  });
}

console.log('\n[3] 真看图指引：主通道 = 原图直返，scan 兜底');
{
  // 2026-12-11：真看图主通道从 vision_describe 改为 qq_get_message_images 直接返原图 image part
  // （视觉模型直接看像素），vision_describe 工具已移除。这里守新语义：
  // 主通道是原图直返、crop 可放大、scan 只能当最后兜底。
  check('qq_get_message_images 指引把「直返原图」标为主通道', () => {
    const i = mcp.indexOf('真看图主通道');
    assert.ok(i > 0, '指引里要有「真看图主通道」字样');
    const end = mcp.indexOf('两条读的都是桥接归一化后落盘', i);
    const seg = mcp.slice(i - 200, end > i ? end : i + 1200);
    assert.ok(/qq_get_message_images/.test(seg), '主通道必须是 qq_get_message_images（直返原图）');
    assert.ok(/qq_image_crop/.test(seg), '局部放大通道 qq_image_crop 仍在');
    assert.ok(/qq_image_scan/.test(seg) && /兜底|最后/.test(seg), 'qq_image_scan 必须降为兜底');
  });
  check('落盘路径仍给模型，且指引指向本地路径', () => {
    assert.ok(/localPaths\.length/.test(mcp), '仍要给模型落盘路径');
    assert.ok(/path 传上面的本地路径|path 传同一本地路径/.test(mcp), '仍要指引把 localPath 传给 crop/scan');
  });
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
