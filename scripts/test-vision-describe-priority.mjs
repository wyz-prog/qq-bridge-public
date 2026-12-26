// 转述优先判据测试（2026-12-05 老大定调：转述 > 像素网格）
//
// 病灶：convertImagesToText 原本是「网格① → 转述②兜底」。看不见图的档先拿到
// 48×16 的量化色块网格，小吉反馈「看了跟没看一样」——色块她读不出画面。
// 老大定调：让专职视觉档把画面说成文字，转述做主路；像素网格降为转述失败后的兜底。
//
// 做法照 test-vision-catalog.mjs：从 bridge.js 抠线上同一份代码跑，不手抄逻辑。
import path from 'node:path';
import assert from 'node:assert';
import { resolveImageDescribeConfig } from '../src/image-describe-config.js';
import { bridgeSource } from './lib/bridge-source.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = bridgeSource();

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  const closeParen = source.indexOf(')', start);
  const bodyStart = source.indexOf('{', closeParen > 0 ? closeParen : start);
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  assert.ok(end > 0, `${signature} 大括号不配对`);
  return source.slice(start, end);
}

console.log('\n[1] imageChannelOrder：通道顺序判据');
{
  const fn = sliceFunction(src, 'function imageChannelOrder(');
  const mod = new Function(`${fn}\nreturn { imageChannelOrder };`);
  const { imageChannelOrder } = mod();
  check('preferDescribeOverGrid=true → 转述在前、网格兜底', () => {
    assert.deepStrictEqual(imageChannelOrder(true), ['describe', 'grid']);
  });
  check('preferDescribeOverGrid=false → 网格在前、转述兜底（旧行为，可回退）', () => {
    assert.deepStrictEqual(imageChannelOrder(false), ['grid', 'describe']);
  });
}

console.log('\n[2] IMAGE_DESCRIBE 读开关');
{
  // 2026-12-11：IMAGE_DESCRIBE 配置解析外移到 src/image-describe-config.js，直接测真模块。
  const run = (cfg) => resolveImageDescribeConfig(cfg);
  check('配置缺字段 → 默认转述优先', () => {
    const d = run({ socialV2: { media: { imageDescribe: { enabled: true } } } });
    assert.strictEqual(d.preferDescribeOverGrid, true);
  });
  check('显式 false → 回退网格优先', () => {
    const d = run({ socialV2: { media: { imageDescribe: { enabled: true, preferDescribeOverGrid: false } } } });
    assert.strictEqual(d.preferDescribeOverGrid, false);
  });
}

console.log('\n[3] convertImagesToText 真按判据走');
{
  const fn = sliceFunction(src, 'async function convertImagesToText(');
  check('convertImagesToText 调用 imageChannelOrder', () => {
    assert.ok(/imageChannelOrder\(/.test(fn), 'convertImagesToText 里应调用 imageChannelOrder');
  });
  check('转述分支出现在网格分支之前（旧版网格在前会红）', () => {
    const g = fn.indexOf('buildPixelGridText(');
    const d = fn.indexOf('describeImageViaWorker(');
    assert.ok(g >= 0 && d >= 0 && d < g, `转述(${d}) 必须在网格(${g}) 之前`);
  });
}

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
