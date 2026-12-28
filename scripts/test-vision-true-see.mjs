// 视觉面「真看图」契约测试。
//
// 2026-12-20 改写说明（改的是锚点，不是判据）：
//   旧版断言的是「先开眼真看图…」那段 mcp 工具描述文案，并守 vision_describe 排在
//   qq_image_scan 之前。media 工具已经拆到 src/mcp/mcp-snowluma-tools-media.mjs，
//   那段文案连同 vision_describe 这个名字在源码里都不存在了（全仓 grep 只剩旧测试
//   自己），所以旧版 6 条红不是运行时坏，是锚点失效。
//   现在保留还在的静态契约（落盘通道、不自称真看图、不贬低主通道），
//   把「到底能不能看图」交给行为判据 scripts/verify-trae-see.mjs（--live 现跑）。
//
// 用法：node scripts/test-vision-true-see.mjs          静态 6 条
//       node scripts/test-vision-true-see.mjs --live   额外真打一次模型（花 1 次 Trae 积分）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIVE = process.argv.includes('--live');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

const read = (rel) => {
  const p = path.join(ROOT, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
};
const mcp = read('src/mcp/mcp-snowluma-safe.js');
const media = read('src/mcp/mcp-snowluma-tools-media.mjs');
const all = mcp + '\n' + media;

console.log('\n【静态契约：媒体工具仍在、落盘通道仍在】');
check('mcp 入口与 media 工具文件都存在', mcp.length > 0 && media.length > 0);
check('qq_image_scan 工具描述仍在', /把一张本地图片编码成/.test(all));
check('qq_get_message_images 仍回传 localPath（真看图前提）', /img\.localPath/.test(all));

console.log('\n【静态契约：不许自称真看图 / 不许贬低主通道】');
check('qq_image_scan 不再自称「这不是转述，是原图的真实采样」', !/这不是转述/.test(all));
check('任何工具描述都不再说「精度不如」', !/精度不如/.test(all));

console.log('\n【行为判据：真打模型能不能看图】');
const probe = path.join(ROOT, 'scripts', 'verify-trae-see.mjs');
check('行为判据脚本 scripts/verify-trae-see.mjs 在位', fs.existsSync(probe));
if (LIVE) {
  const r = spawnSync(process.execPath, [probe], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  const out = String(r.stdout || '').trim().split('\n').slice(-2).join(' | ');
  check(`--live 真带图调用通过（exit=${r.status}）`, r.status === 0, out);
  if (out) console.log('    ' + out);
} else {
  console.log('  （未跑真图调用；要跑加 --live，会花一次 Trae 积分）');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
