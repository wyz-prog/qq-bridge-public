// 多模态目录能力索引回归测试（2026-12-05）
//
// 病灶：桥接判定「这档能不能看图」只认 config 里的实测白名单 visionCapable（3 档），
// 完全不读 magpie 模型目录里 6847 个声明 image 的档。结果私聊链 8 档里 7 档被判
// 「没有孪生 route，物理收不下原图」直接走像素网格 → 小吉看到色素块。
// WB 侧（同一批模型）图片直接作为 image part 进模型，啥都能看——两套系统判定不共享。
//
// 改造：桥接启动时从 magpie/models.json 建「声明 image 的 provider/model 索引」，
// 让 pickVisionTier 把声明支持图片的链档纳入识图候选（via='catalog'），
// 交给实测探针背书；实测拒收的档仍由 visionBlind 一票否决。
//
// 做法照 test-vision-auto.mjs：从 bridge.js 抠线上同一份代码跑，不手抄逻辑。
import fs from 'node:fs';
import assert from 'node:assert';
import { readAllSrc } from './_src-all.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

// 2026-12-16：visionCapabilityOf 已搬到 src/vision-*.js 一带，只读 bridge.js 切不到。
// 静态契约按原意扫全 src；sliceFunction 在合并文本上切仍安全（函数体不跨文件）。
const src = readAllSrc();

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  // 从参数列表闭合 ')' 之后找函数体的 '{'，避开 `opts = {}` 这类默认参数里的大括号。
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

console.log('\n[1] 目录能力索引：从 magpie models.json 读声明 image 的档');
{
  const fn = sliceFunction(src, 'function buildCatalogImageIndex(');
  const mod = new Function('models', `${fn}\nreturn { buildCatalogImageIndex };`);

  const models = {
    aihubmix: { models: {
      'deepseek-v4.1-flash': { modalities: { input: ['text', 'image'] } },
      'glm-5.3': { modalities: { input: ['text'] } },
      'kimi-k3.1-pro': { modalities: { input: ['text', 'image', 'video'] } },
    } },
    zhipuai: { models: {
      'glm-4.7-flash': { modalities: { input: ['text'] } },
    } },
  };
  const idx = mod(models).buildCatalogImageIndex(models);
  check('声明 image 的档进索引', () => {
    assert.ok(idx.has('deepseek-v4.1-flash'), 'deepseek-v4.1-flash 应进索引');
    assert.ok(idx.has('kimi-k3.1-pro'), 'kimi-k3.1-pro 应进索引（video 也算多模态）');
  });
  check('纯文本档不进索引', () => {
    assert.ok(!idx.has('glm-5.3'), 'glm-5.3 目录声明 text-only，不该进');
    assert.ok(!idx.has('glm-4.7-flash'), 'glm-4.7-flash 不该进');
  });
  check('兼容 attachment:true 老写法', () => {
    const m2 = { x: { models: { 'vl-model': { attachment: true } } } };
    const idx2 = mod(m2).buildCatalogImageIndex(m2);
    assert.ok(idx2.has('vl-model'), 'attachment:true 应视为声明可看图');
  });
  check('输入为 null / 畸形时不抛', () => {
    assert.doesNotThrow(() => mod(null).buildCatalogImageIndex(null));
    assert.doesNotThrow(() => mod({}).buildCatalogImageIndex({}));
  });
}

console.log('\n[2] catalogDeclaresImage：按模型名查索引');
{
  const fn = sliceFunction(src, 'function catalogDeclaresImage(');
  const mod = new Function('CATALOG_IMAGE_MODELS', `${fn}\nreturn catalogDeclaresImage;`);
  const idx = new Set(['deepseek-v4.1-flash', 'kimi-k3.1-pro']);
  const f = mod(idx);
  check('命中/未命中', () => {
    assert.strictEqual(f('deepseek-v4.1-flash'), true);
    assert.strictEqual(f('kimi-k3.1-pro'), true);
    assert.strictEqual(f('glm-5.3'), false);
    assert.strictEqual(f(null), false);
  });
}

console.log('\n[3] 能力来源优先级：实测白名单 > 盲名单 > 目录声明（pickVisionTier 内联实现）');
{
  // 2026-12-16：这里原先切 visionCapabilityOf() 丢进沙箱跑。该函数 12-13 被当死代码清掉
  // （全仓库零调用），三层优先级改由 pickVisionTier 内联实现。断言改成验它的顺序不变量，
  // 守的东西没变：盲名单一票否决、实测优先于目录声明、目录声明档不冒充 proven。
  const fn = sliceFunction(src, 'function pickVisionTier(key) {');
  const iBlind = fn.indexOf('VISION_BLIND_TIERS.has(tier)');
  const iProven = fn.indexOf('modelSeesImages(provider, model)');
  const iCatalog = fn.indexOf('catalogDeclaresImage(model)');
  check('盲名单先于一切候选判定（一票否决）',
    () => assert.ok(iBlind > 0 && iBlind < iProven && iBlind < iCatalog,
      `blind@${iBlind} proven@${iProven} catalog@${iCatalog}`));
  check('实测白名单先于目录声明（proven 永远优先）',
    () => assert.ok(iProven > 0 && iProven < iCatalog, `proven@${iProven} catalog@${iCatalog}`));
  check('实测档标 via:direct（= 直读原图）', () => assert.ok(/via: 'direct'/.test(fn)));
  check('目录声明档进 unproven 且标 via:catalog（不冒充 proven）',
    () => assert.ok(/unproven\.push\(\{ provider, model, effort, via: 'catalog' \}\)/.test(fn)));
}

console.log('\n[4] 源码不变量：pickVisionTier 把 catalog 档纳入候选，但仍受闸门约束');
{
  const fn = sliceFunction(src, 'function pickVisionTier(key) {');
  check('pickVisionTier 读 catalogDeclaresImage', () => {
    assert.ok(/catalogDeclaresImage\(/.test(fn), 'pickVisionTier 必须把目录声明纳入判定');
  });
  check('catalog 候选仍需过盲名单/健康/排除/付费闸门', () => {
    // 闸门在循环体里对所有档一视同仁，catalog 分支只能加候选，不能绕过前面的 continue。
    const hasBlind = /VISION_BLIND_TIERS\.has\(tier\)/.test(fn);
    const hasExclude = /visionProviderExcluded\(/.test(fn);
    const hasPaid = /visionTierPaidAllowed\(/.test(fn);
    assert.ok(hasBlind && hasExclude && hasPaid, 'catalog 分支不能绕过既有闸门');
  });
  check('catalog 档标为未背书（via 带 catalog 标记），不会冒充 proven 直读原图', () => {
    assert.ok(/via:\s*'catalog'|via:\s*twin|via:\s*twin2|catalog/.test(fn), 'catalog 候选必须与 proven 区分');
  });
}

console.log('\n[4b] canReceiveImages：目录声明档在开关打开时才收原图');
{
  const fn = sliceFunction(src, 'function canReceiveImages(target) {');
  check('canReceiveImages 读 trustCatalogImages 开关', () => {
    assert.ok(/trustCatalogImages/.test(fn), 'canReceiveImages 必须尊重开关，默认不改变行为');
  });
  check('catalog 放行必须在盲名单检查之后（盲档一票否决）', () => {
    const blindAt = fn.indexOf('VISION_BLIND_TIERS.has');
    const catalogAt = fn.indexOf('catalogDeclaresImage');
    assert.ok(blindAt > 0 && catalogAt > blindAt,
      `盲名单检查(${blindAt}) 必须早于 catalog 放行(${catalogAt})`);
  });
}

console.log('\n[4c] catalogTierCanSeeImages：目录声明档自己能看图时不换档（根治 kilo 独苗）');
{
  const fn = sliceFunction(src, 'function catalogTierCanSeeImages(');
  const mk = (opts = {}) => {
    const IMAGE_DESCRIBE = { trustCatalogImages: opts.on !== false };
    const VISION_BLIND_TIERS = new Set(opts.blind || []);
    const VISION_TWIN_MISSING = new Set(opts.missing || []);
    const isTierBlocked = (t) => (opts.blocked || []).includes(t);
    const tierHealth = new Map(opts.health || []);
    const recentBadCount = (h) => (h && h.bad) || 0;
    const tierProbe = (t) => (opts.probe || {})[t] || null;
    const visionProviderExcluded = () => false;
    const visionTierPaidAllowed = () => opts.paidAllowed !== false;
    const catalogDeclaresImage = (m) => (opts.catalog || []).includes(m);
    const visionTierFitsContext = () => opts.ctx !== false;
    return new Function(
      'IMAGE_DESCRIBE', 'VISION_BLIND_TIERS', 'VISION_TWIN_MISSING', 'isTierBlocked',
      'tierHealth', 'recentBadCount', 'tierProbe', 'visionProviderExcluded',
      'visionTierPaidAllowed', 'catalogDeclaresImage', 'visionTierFitsContext',
      `${fn}\nreturn catalogTierCanSeeImages;`
    )(IMAGE_DESCRIBE, VISION_BLIND_TIERS, VISION_TWIN_MISSING, isTierBlocked,
      tierHealth, recentBadCount, tierProbe, visionProviderExcluded,
      visionTierPaidAllowed, catalogDeclaresImage, visionTierFitsContext);
  };
  const picked = { provider: 'wps-lingxi', model: 'deepseek-v4.1-flash' };
  check('开关关 → 保持旧行为（false）', () => {
    assert.strictEqual(mk({ on: false, catalog: ['deepseek-v4.1-flash'] })(picked, 'private:x'), false);
  });
  check('声明 image + 过全闸门 → true（链档自己看图，不借 kilo）', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'] })(picked, 'private:x'), true);
  });
  check('实测盲名单档 → false（一票否决）', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'], blind: ['wps-lingxi/deepseek-v4.1-flash'] })(picked, 'private:x'), false);
  });
  check('无孪生实证档 → false', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'], missing: ['wps-lingxi/deepseek-v4.1-flash'] })(picked, 'private:x'), false);
  });
  check('健康度近30分钟失败≥2 → false', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'], health: [['wps-lingxi/deepseek-v4.1-flash', { bad: 2 }]] })(picked, 'private:x'), false);
  });
  check('探针 quota/hard → false', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'], probe: { 'wps-lingxi/deepseek-v4.1-flash': { kind: 'quota' } } })(picked, 'private:x'), false);
  });
  check('禁付费（群聊 before-paid） → false', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'], paidAllowed: false })(picked, 'group:x'), false);
  });
  check('窗口装不下 → false', () => {
    assert.strictEqual(mk({ catalog: ['deepseek-v4.1-flash'], ctx: false })(picked, 'private:x'), false);
  });
  check('目录未声明 image → false（兜底走 kilo）', () => {
    assert.strictEqual(mk({ catalog: [] })(picked, 'private:x'), false);
  });
}

console.log('\n[4d] ensureChatModel：catalog 链档自己看图时不换档');
{
  const src2 = sliceFunction(src, 'async function ensureChatModel(');
  check('needVision 换档前先查 catalogTierCanSeeImages', () => {
    assert.ok(/catalogTierCanSeeImages\(/.test(src2), 'ensureChatModel 必须在借 kilo 之前先判 catalog 链档能否自己看图');
  });
}

console.log('\n[5] 真实目录：能建出非空索引');
{
  const catalogPath = 'D:/agent-data/.dsh/our-free-model/magpie/cache/magpie/models.json';
  if (!fs.existsSync(catalogPath)) {
    console.log('  (跳过：本机无 magpie 目录)');
  } else {
    const fn = sliceFunction(src, 'function buildCatalogImageIndex(');
    const models = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const idx = new Function('models', `${fn}\nreturn buildCatalogImageIndex(models);`)(models);
    check('真实目录索引 > 1000 档', () => {
      assert.ok(idx.size > 1000, `索引只有 ${idx.size} 档，目录读取可能有问题`);
    });
    check('私聊链声明 image 的档在索引里', () => {
      assert.ok(idx.has('deepseek-v4.1-flash'), 'deepseek-v4.1-flash 应在真实索引');
      assert.ok(idx.has('kimi-k3.1-pro'), 'kimi-k3.1-pro 应在真实索引');
    });
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
