// 识图插件「按档自动开关」回归测试（2026-11-05）
//
// 守的是什么：老大要的功能是「切到没有视觉的模型时才打开识图插件」。
// 真正容易坏的不是调用，而是**判定**——把白名单写成目录声明、把 inherit 当成
// 「看得见」、把 auto 悄悄退回 always，都会让模型对着它看不见的图瞎猜。
//
// 做法照 test-vision-routing.mjs：从 bridge.js 抠线上同一份实现跑，不手抄逻辑。
// 手抄一份再测等于测抄写，源码改了测试也不会红。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { bridgeSource } from './lib/bridge-source.mjs';
import { createShouldDescribeImages } from '../src/bridge-should-describe-images.js';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const src = bridgeSource();

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  // 2026-11-20：签名里可能带默认值 `opts = {}`，直接找第一个 `{` 会落进参数里、大括号配平当场错位。
  // 如果签名本身以 `{` 结尾，就从签名末尾那个 `{` 当函数体起点。
  const tail = signature.lastIndexOf('{');
  const bodyStart = tail >= 0 ? start + tail : source.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  assert.ok(end > 0, `${signature} 大括号不配对`);
  return source.slice(start, end);
}

// 2026-12-11：IMAGE_DESCRIBE 的配置解析外移到 src/image-describe-config.js（bridge 行数门禁），
// 这里改从模块读解析函数，再拼上 bridge 里的两个判定函数，行为口径不变。
const cfgSrc = fs.readFileSync('D:/qq-bridge/src/image-describe-config.js', 'utf8').replace(/^export /gm, '')
  + '\nconst IMAGE_DESCRIBE = resolveImageDescribeConfig(cfg);\n';
// 2026-12-19：两个判定函数已搬进 src/bridge-stage-08.js（带 scope. 前缀）、
// shouldDescribeImages 本体在 src/bridge-should-describe-images.js。这里拼源后剥 scope.，
// 并把工厂注入沙箱——判据（白名单口径）完全不变。
const describeSrc = cfgSrc
  + sliceFunction(src, 'function modelSeesImages(').replace(/\bscope\./g, '') + '\n'
  + sliceFunction(src, 'function shouldDescribeImages(').replace(/\bscope\./g, '');

function makeMod(imageDescribe) {
  const cfg = { socialV2: { media: { imageDescribe } } };
  // 2026-11-17 起 shouldDescribeImages 会先问 canReceiveImages（「声明孪生 ≠ 收得下原图」）；
  // 本文件测的是白名单判定，这里固定「收不下原图」，让判定继续按白名单走。
  // 线上 bridge.js 有全局 log；这里必须补桩，否则目录能力索引读取失败时
  // catch 分支调用 log 会抛 ReferenceError，把「退回旧判定」的正常容错路径测成红。
  const factory = new Function('cfg', 'canReceiveImages', 'log', 'createShouldDescribeImages', `${describeSrc}\nreturn { IMAGE_DESCRIBE, modelSeesImages, shouldDescribeImages };`);
  return factory(cfg, () => false, () => {}, createShouldDescribeImages);
}

const AUTO = { enabled: true, model: 'agnes-2.5-flash', strategy: 'auto', visionCapable: ['bailian/deepseek-v4.1-flash'] };

console.log('\n[1] auto：白名单内的档 → 直读原图，不开插件');
{
  const m = makeMod(AUTO);
  check('bailian/deepseek-v4.1-flash 不转述', () => {
    assert.strictEqual(m.shouldDescribeImages({ provider: 'bailian', model: 'deepseek-v4.1-flash' }), false);
  });
}

console.log('\n[2] auto：链头这些看不见图的档 → 开插件转述');
{
  const m = makeMod(AUTO);
  const tiers = [
    ['zhipu', 'glm-4.5-flash'], ['zhipu', 'glm-4.7-flash'], ['hfapi', 'hy3'],
    ['longcat', 'LongCat-2.5-Preview'], ['modelscope', 'ZhipuAI/GLM-5.2'], ['hfapi', 'glm-5.3-flash'],
  ];
  check(`${tiers.length} 档全部 true`, () => {
    for (const [provider, model] of tiers) {
      assert.strictEqual(m.shouldDescribeImages({ provider, model }), true, `${provider}/${model} 应该走识图`);
    }
  });
}

console.log('\n[3] auto：模型未知 / inherit（target=null）→ 宁可多转述');
{
  const m = makeMod(AUTO);
  check('null、空对象、只有 provider 都算看不见', () => {
    assert.strictEqual(m.shouldDescribeImages(null), true);
    assert.strictEqual(m.shouldDescribeImages({}), true);
    assert.strictEqual(m.shouldDescribeImages({ provider: 'bailian' }), true);
  });
}

console.log('\n[4] 白名单支持只写模型名');
{
  const m = makeMod({ ...AUTO, visionCapable: ['deepseek-v4.1-flash'] });
  check('不带 provider 也能命中', () => {
    assert.strictEqual(m.modelSeesImages('whatever-provider', 'deepseek-v4.1-flash'), true);
    assert.strictEqual(m.shouldDescribeImages({ provider: 'whatever-provider', model: 'deepseek-v4.1-flash' }), false);
  });
}

console.log('\n[5] always：老行为不回退档');
{
  const m = makeMod({ ...AUTO, strategy: 'always' });
  check('白名单内的档在 always 下也要转述', () => {
    assert.strictEqual(m.shouldDescribeImages({ provider: 'bailian', model: 'deepseek-v4.1-flash' }), true);
  });
  check('没写 strategy 时默认 always（配置重写不会悄悄改路由）', () => {
    const m2 = makeMod({ enabled: true, model: 'agnes-2.5-flash', visionCapable: ['bailian/deepseek-v4.1-flash'] });
    assert.strictEqual(m2.IMAGE_DESCRIBE.strategy, 'always');
    assert.strictEqual(m2.shouldDescribeImages({ provider: 'bailian', model: 'deepseek-v4.1-flash' }), true);
  });
}

console.log('\n[6] enabled=false 是总闸：任何策略都不开插件');
{
  check('auto + 关闭', () => {
    const m = makeMod({ ...AUTO, enabled: false });
    assert.strictEqual(m.shouldDescribeImages({ provider: 'zhipu', model: 'glm-4.5-flash' }), false);
  });
  check('缺省配置（没有 imageDescribe 对象）', () => {
    const m = new Function('cfg', 'canReceiveImages', 'log', `${describeSrc}\nreturn shouldDescribeImages;`)({ socialV2: { media: {} } }, () => false, () => {});
    assert.strictEqual(m({ provider: 'zhipu', model: 'glm-4.5-flash' }), false);
  });
}

console.log('\n[7] auto + 空白名单 = 所有档都走插件（不会误判成「都能看」）');
{
  const m = makeMod({ ...AUTO, visionCapable: [] });
  check('空白名单全 true', () => {
    assert.strictEqual(m.shouldDescribeImages({ provider: 'bailian', model: 'deepseek-v4.1-flash' }), true);
  });
}

console.log('\n[8] 源码不变量');
check('convertImagesToText 接收本轮模型，并把判定交给 shouldDescribeImages', () => {
  const fn = sliceFunction(src, 'async function convertImagesToText(parts, target = null, opts = {}) {');
  assert.ok(/shouldDescribeImages\(target\)/.test(fn), '判定必须走 shouldDescribeImages(target)，别自己写 if');
});
check('resolveMediaList 拿 key 解析本轮档位，并把 target 传给转换', () => {
  const fn = sliceFunction(src, 'async function resolveMediaList(mediaList, key = null) {');
  assert.ok(/resolveSessionModel\(key\)/.test(fn), '必须解析本轮模型');
  assert.ok(/sel\s*&&\s*!sel\.inherit/.test(fn), 'inherit 必须落到 null（按看不见处理），不能当成看得见');
  // 2026-12-11：调用多带了 viewKey（本轮会话 key，供插件侧回查），语义不变，正则放宽到前缀。
  assert.ok(/convertImagesToText\(parts, target, \{ blindTextOnly: kindOfKey\(key\) === 'group'/.test(fn),
    'target 必须传下去，并按 kindOfKey 把「群聊只给文字」的口径一起传（2026-11-20）');
});
check('两处投递点都把 key 传进 resolveMediaList', () => {
  const n = (src.match(/await resolveMediaList\(/g) || []).length;
  const withKey = (src.match(/await resolveMediaList\([^)]*,\s*key\)/g) || []).length;
  assert.strictEqual(n, 2, `找到 ${n} 处调用，应为 2`);
  assert.strictEqual(withKey, 2, `只有 ${withKey} 处带了 key`);
});
check('config：strategy=auto、白名单非空、不换模型 + 识图按钮联动已开', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const media = cfg.socialV2?.media || {};
  const d = media.imageDescribe || {};
  assert.strictEqual(d.enabled, true, '识图插件必须是开的，否则看不见图的档彻底没图');
  assert.strictEqual(d.strategy, 'auto', '本次功能靠 strategy=auto 生效');
  assert.ok(Array.isArray(d.visionCapable) && d.visionCapable.length > 0, '白名单不能空，否则 auto 等于 always');
  // 2026-11-05 晚用户澄清：「我不是要你换模型」。兜底视觉模型回退原值且整条切换路径停用，
  // 不能再断言「兜底模型必须实测能看图」——它在新的设计里根本不会被调用。
  assert.strictEqual(media.visionModelFallback, false, '别为了看图换模型：兜底必须关');
  // 2026-12-01：visionModel 现指向免费识图档（hfapi/hy3 那套在 11-29 换掉了）。
  // 它只是「兜底开启时才会用」的死配置，真正要守的是上一行：兜底必须关（不换模型）。
  assert.strictEqual(`${media.visionModel?.provider}/${media.visionModel?.model}`, 'our-free-model-vision/kilo-auto/free', 'visionModel 现状登记（兜底关闭时不会被调用）');
  // 【2026-12-19 口径更新】2026-12-16 已按现场证据主动关闭孪生联动：群聊链头 gwchat/group
  // 本来就声明 input:[text,image] 直读，twins 对动态 provider 从未注册成功，切过去只会
  // selectModel failed 后整轮零发送。原断言写死 true，等于要求一个已被证明有害的开关必须开。
  // 现在守的是「状态必须是显式登记的」：开/关都可以，但关掉必须留下 _disabled* 说明 + 回退法。
  assert.strictEqual(typeof media.visionWrapper?.enabled, 'boolean', 'visionWrapper.enabled 必须是显式布尔（不能靠缺省值）');
  if (media.visionWrapper?.enabled === false) {
    const why = Object.entries(media.visionWrapper)
      .filter(([k]) => /^_disabled/i.test(k))
      .map(([, v]) => String(v)).join('\n');
    assert.ok(why.length > 40, '关掉识图联动必须写 _disabled* 说明（现场 + 根因 + 回退法）');
    assert.match(why, /回退/, '说明里必须写清怎么开回来');
  }
  // 2026-12-05：qoder 聊天档 12-03 已因积分 0 下架，视觉孪生档却还挂在视觉入口白烧积分。
  // 昨天（12-04）186 次调用全落在 qoder-vision/qfmodel，是积分最少反而用最多的真凶。
  // 判据：qoder 视觉档不得出现在任何会主动选中它的入口（白名单/孪生已验证/兜底链/慢探针）。
  const visualEntries = [
    ['visionCapable', d.visionCapable],
    ['visionTwinsProven', d.visionTwinsProven],
    ['imageDescribe.model', d.model],
    ['visionModel', `${media.visionModel?.provider}/${media.visionModel?.model}`],
    ['visionChain', (media.visionChain || []).map((t) => `${t.provider}/${t.model}`)],
    ['slowProbeTiers', cfg.dsh?.slowProbeTiers],
  ];
  for (const [name, value] of visualEntries) {
    const flat = JSON.stringify(value || []);
    assert.ok(!/qoder/i.test(flat), `${name} 不得残留 qoder 档（积分已耗尽，视觉入口白烧）`);
  }
  // 2026-12-05 方案1：prewarm 阈值要覆盖昨天视觉会话 P50（8.4 万 token）。
  // 阈值太低（原 3 万）时会话头几轮就放弃前置换档，等带图才切一次全价重算（单次中位 8.4 万）。
  // 提到 12 万让换档成本前置到会话头（几千 token），配合 A 摘 qoder（粘的是免费 kilo）。
  const prewarm = Number(media.visionWrapper?.prewarmMaxContextTokens || 0);
  assert.ok(prewarm >= 120000, `prewarmMaxContextTokens=${prewarm} 太低，换档成本无法前置到会话头（需 ≥120000 覆盖 P50 8.4万）`);
});

console.log('\n[9] 行为：该跳过的真跳过、该转述的真转述（stub 掉 Agnes）');
{
  const convertSrc = sliceFunction(src, 'async function convertImagesToText(parts, target = null, opts = {}) {');
  // 2026-11-16：convertImagesToText 现在直接读 `cfg.socialV2.media.sendImages`（热改即时生效）
  // 并调 `canReceiveImages(target)` 决定「转述之外要不要并存原图」。沙箱必须同步补这两个自由变量，
  // 否则一切到行为断言就 ReferenceError（审计报的就是这个）。
  // canReceive 默认 false：模拟「这一档收不下 image part」——只留文字描述，绝不塞原图。
  const SEND_ON = { socialV2: { media: { sendImages: true } } };
  const make = (imageDescribe, describeImpl, canReceive = () => false) => {
    const mod = makeMod(imageDescribe);
    const calls = [];
    // 2026-11-17：convertImagesToText 多了像素网格分支（modelSeesImages / PIXEL_GRID / buildPixelGridText）。
    // 本文件测的是「转述还是原图」的判定，网格是另一条路：这里把网格开关关掉并给个假实现，
    // 让行为断言仍然只落在这两条路上，不引入 canvas 依赖。
    // 2026-12-05：老大定调「转述 > 像素网格」，convertImagesToText 新增自由变量
    // imageChannelOrder（通道优先级）与 describeImageViaWorker（专职视觉档主路）。
    // 沙箱同步注入：worker 默认抛错→回落 Agnes（模拟「专职档不可用」，让行为断言仍落在 Agnes 这条老路上）；
    // imageChannelOrder 用线上同一份函数，默认转述优先。
    const orderSrc = sliceFunction(src, 'function imageChannelOrder(');
    const imageChannelOrder = new Function(`${orderSrc}\nreturn imageChannelOrder;`)();
    const factory = new Function(
      'IMAGE_DESCRIBE', 'shouldDescribeImages', 'describeImageViaAgnes', 'describeImageViaWorker', 'log', 'logThrottled',
      'cfg', 'canReceiveImages', 'modelSeesImages', 'PIXEL_GRID', 'buildPixelGridText', 'imageChannelOrder',
      `${convertSrc}\nreturn convertImagesToText;`
    );
    const fn = factory(
      mod.IMAGE_DESCRIBE, mod.shouldDescribeImages,
      describeImpl || (async ({ label }) => { calls.push(label); return '一张纯绿色的图'; }),
      async () => { throw new Error('专职视觉档沙箱桩：不可用，回落 Agnes'); },
      () => {}, () => {},
      SEND_ON, canReceive,
      mod.modelSeesImages, { enabled: false }, async () => null,
      imageChannelOrder
    );
    return { fn, calls };
  };
  const parts = () => [
    { type: 'text', text: '看看这张' },
    { type: 'image', name: 'qq-image-1.png', data: 'AAAA', mediaType: 'image/png' },
  ];

  const direct = make(AUTO);
  const r1 = await direct.fn(parts(), { provider: 'bailian', model: 'deepseek-v4.1-flash' });
  check(`能直读的档：识图 ${direct.calls.length} 次、原图还在`, () => {
    assert.strictEqual(direct.calls.length, 0, '不该调 Agnes');
    assert.ok(r1.some((p) => p.type === 'image'), '原图必须保留');
  });

  const viaPlugin = make(AUTO);
  const r2 = await viaPlugin.fn(parts(), { provider: 'zhipu', model: 'glm-4.5-flash' });
  check(`看不见图的档：识图 ${viaPlugin.calls.length} 次、换成文字`, () => {
    assert.strictEqual(viaPlugin.calls.length, 1);
    assert.ok(!r2.some((p) => p.type === 'image'), '收不下 image part 的档：不能塞原图，只留文字');
    assert.ok(/画面内容/.test(r2.at(-1)?.text || ''));
  });

  // 2026-11-16 补：这一档**收得下**原图时，走的是「转述文字 + 原图并存」而不是整段替换。
  // 旧断言写死「image 必须被替换掉」，那是旧设计的一刀切；现在并存是为了让真能看图的档自己看细节。
  // 两条断言一起锁住「收不下就绝不塞、收得下就并存」这个真正的边界。
  const coexist = make(AUTO, null, () => true);
  const rCoexist = await coexist.fn(parts(), { provider: 'zhipu', model: 'glm-4.5-flash' });
  check('收得下原图的档：转述文字与原图并存（不是二选一）', () => {
    assert.strictEqual(coexist.calls.length, 1, '仍要转述');
    assert.ok(rCoexist.some((p) => p.type === 'text' && /画面内容/.test(p.text || '')), '必须有文字描述');
    assert.ok(rCoexist.some((p) => p.type === 'image'), '原图也要留给这一档自己看');
  });

  // 反向：sendImages 关掉时，即便档收得下也不发原图（省流量/防误发）。
  const off = make(AUTO, null, () => true);
  const savedCfg = SEND_ON.socialV2.media.sendImages;
  SEND_ON.socialV2.media.sendImages = false;
  const rSendOff = await off.fn(parts(), { provider: 'zhipu', model: 'glm-4.5-flash' });
  SEND_ON.socialV2.media.sendImages = savedCfg;
  check('sendImages=false：只转述、不发原图（读 live 配置而不是常量）', () => {
    assert.ok(rSendOff.some((p) => p.type === 'text' && /画面内容/.test(p.text || '')));
    assert.ok(!rSendOff.some((p) => p.type === 'image'), 'sendImages 关了就不该带原图');
  });

  const face = make(AUTO);
  await face.fn([{ type: 'image', name: 'face-14.png', data: 'x' }], { provider: 'zhipu', model: 'glm-4.5-flash' });
  check('QQ 表情不走插件（本来就有 qface 文字标签）', () => {
    assert.strictEqual(face.calls.length, 0);
  });

  // 2026-11-16：识图失败时的两条分支（原用例只有「保留原图」一条，是旧设计的一刀切）。
  const brokenCanSee = make(AUTO, async () => { throw new Error('HTTP 500'); }, () => true);
  const rFailKeep = await brokenCanSee.fn(parts(), { provider: 'zhipu', model: 'glm-4.5-flash' });
  check('识图失败 + 该档收得下原图 → 保留原图（不吞图）', () => {
    assert.ok(rFailKeep.some((p) => p.type === 'image'), '收得下就必须把图交出去');
  });
  const brokenCannotSee = make(AUTO, async () => { throw new Error('HTTP 500'); }, () => false);
  const rFailPlaceholder = await brokenCannotSee.fn(parts(), { provider: 'zhipu', model: 'glm-4.5-flash' });
  check('识图失败 + 该档收不下原图 → 只留占位说明（绝不塞原图害整轮被拒）', () => {
    assert.ok(!rFailPlaceholder.some((p) => p.type === 'image'), '收不下还塞原图会让 DSH 以模态不符拒掉整轮');
    // 2026-11-17：文案改成「既没能编码成像素网格、也没转述成功…读不到它的内容」，
    // 断言按语义写：必须交代「转述没成」+「本轮读不到」，不再锁死某一句措辞。
    assert.ok(rFailPlaceholder.some((p) => /(没|未)转述成功|转述失败/.test(p.text || '')
      && /读不到|没读到/.test(p.text || '')), '要留一句能让她知道「图没读到」的说明');
  });
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
