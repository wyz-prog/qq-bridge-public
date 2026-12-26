// 直读档「描述 + 原图并存」判据（2026-12-05 颜色读错根修）
//
// 病灶：23:30:51 那轮红蓝花被读成「黄绿最多、棕的橙的」。链路是
//   modelSeesImages(kilo)=true → shouldDescribeImages=false → convertImagesToText
//   在 `!wantGrid && !wantDescribe` 分支直接 `return parts`，原图内联给 kilo 自己看。
//   kilo 只到色块级，颜色跑偏，且 0 次 vision_describe。
// 根修：直读档也过一次专职视觉档（VISION_CHAIN，实测能逐字读准）写描述，
//   描述 + 原图并存交给模型——描述对齐颜色，原图保留细节。失败退回仅原图，行为不退化。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
// 2026-12-15：IMAGE_DESCRIBE 从 bridge.js 的 IIFE 搬成 image-describe-config.js 的纯函数导出。
// 直接 import 真函数测，不再从源码里切 IIFE 片段 new Function——那种写法每搬一次家必断。
import { resolveImageDescribeConfig } from '../src/image-describe-config.js';
import { readBridgeSource } from './lib/bridge-source.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = readBridgeSource();
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  const closeParen = source.indexOf(')', start);
  const bodyStart = source.indexOf('{', closeParen > 0 ? closeParen : start);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  assert.fail(`${signature} 大括号不配对`);
}
function sliceBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `源码里找不到 ${signature}`);
  const open = source.indexOf('{', start);
  assert.ok(open >= 0);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  assert.fail(`${signature} 大括号不配对`);
}
function sliceConstIIFE(source, decl) {
  const start = source.indexOf(decl);
  assert.ok(start >= 0, `源码里找不到 ${decl}`);
  const end = source.indexOf('})();', start);
  assert.ok(end > start, `${decl} 没有 })(); 收尾`);
  return source.slice(start, end + 5);
}

console.log('\n[1] IMAGE_DESCRIBE 直读预描述开关');
{
  const run = (c) => resolveImageDescribeConfig(c);
  check('配置缺字段 → 默认开启直读预描述', () => {
    const d = run({ socialV2: { media: { imageDescribe: { enabled: true } } } });
    assert.strictEqual(d.describeEvenWhenDirect, true);
  });
  check('显式 false → 关闭直读预描述（可回退旧行为）', () => {
    const d = run({ socialV2: { media: { imageDescribe: { enabled: true, describeEvenWhenDirect: false } } } });
    assert.strictEqual(d.describeEvenWhenDirect, false);
  });
  check('config.json 显式开且带 needs 文案', () => {
    const id = cfg.socialV2?.media?.imageDescribe ?? {};
    assert.strictEqual(id.describeEvenWhenDirect, true, 'config 开关没开');
    assert.ok(/_describeEvenWhenDirectNote/.test(JSON.stringify(id)), '缺 needs 文案');
  });
}

console.log('\n[2] directDescribePair 并存拼装（跑线上同一份函数）');
{
  const fn = sliceFunction(src, 'function directDescribePair(');
  const { directDescribePair } = new Function(`${fn}\nreturn { directDescribePair };`)();
  const img = { type: 'image', data: 'AAA', mediaType: 'image/jpeg', name: 'photo.jpg' };
  const textPart = { type: 'text', text: '你好' };
  const face = { type: 'image', data: 'BBB', name: 'face-1' };
  check('有描述 → 输出 [描述文字, 原图] 两段并存', () => {
    const out = directDescribePair(img, '画面里有红蓝两朵花');
    assert.equal(out.length, 2, `应 2 段，实 ${out.length}`);
    assert.equal(out[0].type, 'text');
    assert.ok(/红蓝两朵花/.test(out[0].text), '描述文字没进去');
    assert.strictEqual(out[1], img, '原图必须原样保留（细节兜底）');
  });
  check('描述为空（转述失败）→ 只留原图，不退化', () => {
    const out = directDescribePair(img, '');
    assert.equal(out.length, 1);
    assert.strictEqual(out[0], img);
  });
  check('非图片 part → 原样保留', () => {
    const out = directDescribePair(textPart, '随便写点什么');
    assert.equal(out.length, 1);
    assert.strictEqual(out[0], textPart);
  });
  check('face- 表情图 → 原样保留、不塞描述', () => {
    const out = directDescribePair(face, '不该出现的描述');
    assert.equal(out.length, 1);
    assert.strictEqual(out[0], face);
  });
}

console.log('\n[3] convertImagesToText 直读分支真的走并存');
{
  const fn = sliceFunction(src, 'async function convertImagesToText(');
  const direct = sliceBlock(fn, 'if (!wantGrid && !wantDescribe)');
  check('直读分支调用 directDescribePair 拼装并存', () => {
    assert.ok(/directDescribePair\(/.test(direct), '直读分支没调 directDescribePair');
  });
  check('直读分支先过专职视觉档描述（describeImageViaWorker）', () => {
    assert.ok(/describeImageViaWorker\(/.test(direct), '直读分支没调 describeImageViaWorker');
  });
  check('直读分支受 describeEvenWhenDirect 开关控制', () => {
    assert.ok(/describeEvenWhenDirect/.test(direct), '直读分支没读开关');
  });
  check('转述失败有 catch 兜底，原图仍在（行为不退化）', () => {
    assert.ok(/catch\s*\(/.test(direct), '缺 catch 兜底');
    assert.ok(/directDescribePair\([^)]*,\s*(text|\w+)\)/.test(direct) || /out\.push\(\.\.\./.test(direct), '失败也要把原图 push 进去');
  });
  check('并存拼装出现在裸 return parts 之前', () => {
    const a = direct.indexOf('directDescribePair(');
    const b = direct.indexOf('return parts');
    assert.ok(a >= 0 && b >= 0 && a < b, `并存(${a}) 必须在 return parts(${b}) 之前`);
  });
}

console.log('\n[4] VISION_CHAIN 描述源不能是直读档自己');
{
  const chain = cfg.socialV2?.media?.visionChain ?? [];
  check('描述链不含 kilo-vision（自己描述自己 = 颜色照样错）', () => {
    const self = chain.some((t) => `${t?.provider}/${t?.model}` === 'our-free-model-vision/kilo-auto/free');
    assert.ok(!self, 'kilo-vision 不能当描述源——它就是读错色的那档');
  });
  // 2026-12-15：首档已按当时的实测重新排序（现为 trae-local/Doubao-Seed-2.1-Turbo），
  // 原来写死「首档必须是 nemotron」就过期了。要守的是两件事：①首档不能是读错色的直读档；
  // ②nemotron 仍在链内——它是当时实测能读准红蓝红蓝的兜底，删掉就少了这一层证据。
  check('描述链首档不是读错色的直读档，且 nemotron 仍在链内', () => {
    const first = `${chain[0]?.provider}/${chain[0]?.model}`;
    assert.notEqual(first, 'our-free-model-vision/kilo-auto/free', `首档实为 ${first}（直读档不能当描述源）`);
    assert.ok(
      chain.some((t) => `${t?.provider}/${t?.model}` === 'our-free-model/nvidia/nemotron-3.5-super-vl:free'),
      'nemotron 不在描述链里——实测能读准红蓝的那档没了，就少一层兜底'
    );
  });
}

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
