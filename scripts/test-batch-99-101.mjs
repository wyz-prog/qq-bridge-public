// 第 99~101 刀直测：withPromotion / fetchOneBotImage / generateGifV2
import assert from 'node:assert/strict';
import { createWithPromotion } from '../src/bridge-promotion-pick.js';
import { createFetchOneBotImage } from '../src/bridge-onebot-image.js';
import { createGenerateGifV2 } from '../src/bridge-gif-generate.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

console.log('withPromotion');

function mkPromo(over = {}) {
  const logs = [];
  const excl = over.excl || [];
  return {
    logs,
    fn: createWithPromotion({
      promoExclusionDecision: (list, tier) => {
        const hit = list.find((e) => e.tier === tier);
        if (!hit) return { excluded: false };
        if (hit.lapsed) return { excluded: false, reason: 'lapsed' };
        return { excluded: true, reason: hit.reason || 'manual' };
      },
      logThrottled: (_k, _ms, m) => logs.push(m),
      effectivePromotion: () => over.promo ?? null,
      promotionPolicyCfg: () => ({ excludeTiers: excl, minWindowForChat: over.minWindowForChat ?? 0 }),
      usableChainTierCount: () => over.usable ?? 3,
      currentContextTokens: () => over.ctx ?? 0,
      chainPolicy: () => ({ contextPreferRatio: over.ratio ?? 1.3 }),
      modelWindowOf: (p, m) => (over.windows ? over.windows[`${p}/${m}`] : 200000),
      isTierBlocked: over.blocked || (() => false),
      isChatNoToolTier: over.noTool || (() => false),
    }),
  };
}

const chain = [{ provider: 'base', model: 'a' }, { provider: 'base', model: 'b' }];

await ok('没有生效促销时原链原样返回（同一引用，不复制）', async () => {
  const { fn } = mkPromo({ promo: null });
  const out = fn(chain, 'private', 'k');
  assert.equal(out, chain);
});

await ok('促销档排到链首，原链同档去重且保序', async () => {
  const { fn } = mkPromo({ promo: { source: 'manual', tiers: ['p/m', 'base/a'] } });
  const out = fn([{ provider: 'base', model: 'a' }, { provider: 'q', model: 'z' }], 'private', 'k');
  assert.deepEqual(out.map((e) => `${e.provider}/${e.model}`), ['p/m', 'base/a', 'q/z']);
});

await ok('三段档按「首个斜杠」切 provider/model，不截中间层', async () => {
  const { fn } = mkPromo({ promo: { source: 'auto', tiers: ['a/b/c'] } });
  const out = fn(chain, 'private', 'k');
  assert.equal(out[0].provider, 'a');
  assert.equal(out[0].model, 'b/c');
});

await ok('排除名单生效则跳过；lapsed 时放行并记一条', async () => {
  const { fn, logs } = mkPromo({
    promo: { source: 'manual', tiers: ['p/m'] },
    excl: [{ tier: 'p/m', reason: '老大点名' }],
  });
  assert.equal(fn(chain, 'private', 'k'), chain, '全被挡就退回原链');
  assert.ok(logs.some((m) => /促销跳过 p\/m.*老大点名/.test(m)));

  const { fn: fn2, logs: logs2 } = mkPromo({
    promo: { source: 'manual', tiers: ['p/m'] },
    excl: [{ tier: 'p/m', lapsed: true }],
  });
  const out2 = fn2(chain, 'private', 'k');
  assert.equal(out2[0].provider, 'p');
  assert.ok(logs2.some((m) => /随形势失效/.test(m)));
});

await ok('冷却中 / 不会调工具 / 窗口不够 / 未登记窗口 四道闸各自跳过', async () => {
  const cases = [
    { blocked: () => true, expect: /冷却\/隔离中/ },
    { noTool: () => true, expect: /不会调工具/ },
    { windows: { 'p/m': 100000 }, ctx: 200000, expect: /本轮上下文需/ },
    { windows: { 'p/m': 0 }, expect: null },
  ];
  for (const c of cases) {
    const { fn, logs } = mkPromo({ promo: { source: 'manual', tiers: ['p/m'] }, ...c });
    const out = fn(chain, 'private', 'k');
    assert.equal(out, chain, `应退回原链：${JSON.stringify(c)}`);
    if (c.expect) assert.ok(logs.some((m) => c.expect.test(m)), `缺日志：${c.expect}`);
  }
});

await ok('聊天地板窗口：need=0 时 180K 档照样被挡；internal 链豁免', async () => {
  const { fn } = mkPromo({ promo: { source: 'manual', tiers: ['p/m'] }, windows: { 'p/m': 180000 }, minWindowForChat: 200000 });
  assert.equal(fn(chain, 'private', 'k'), chain, '私聊被地板挡住');
  const out = fn(chain, 'internal', 'k');
  assert.equal(out[0].provider, 'p', 'internal 链不设地板');
});

console.log('fetchOneBotImage');

function mkImg(over = {}) {
  const logs = [];
  const calls = { urls: [], get: [], accepted: [] };
  const fn = createFetchOneBotImage({
    emojiIdFromFileName: () => '',
    emojiCdnCandidates: (id) => (id ? [`https://cdn/${id}.gif`] : []),
    safeFetchBuffer: async (url) => {
      calls.urls.push(url);
      if (over.urlFail) throw new Error('网络挂了');
      return { buffer: Buffer.from(`img:${url}`) };
    },
    mimeFromUrl: (u) => (/\.gif$/.test(u) ? 'image/gif' : 'image/jpeg'),
    isProbablySafeImageFileRef: (f) => /^[0-9A-F]+\.(jpg|png|gif)$/i.test(f),
    base64FromMaybe: (v) => (typeof v === 'string' && v.startsWith('base64://') ? v.slice(9) : (typeof v === 'string' && v.length > 8 ? v : null)),
    log: (m) => logs.push(m),
    fs: {
      existsSync: (p) => over.localFile === p,
      statSync: () => ({ size: over.localSize ?? 10 }),
      readFileSync: () => Buffer.from('local'),
    },
    acceptImageBuffer: (buf, src) => {
      calls.accepted.push(src);
      return { buffer: buf, mimeType: over.acceptMime };
    },
    isSafeLocalMediaPath: () => over.localSafe !== false,
    MAX_MEDIA_BYTES: 1024,
    bot: {
      getImage: async (arg) => {
        calls.get.push(arg);
        return over.getImage ? over.getImage() : {};
      },
    },
  });
  return { fn, logs, calls };
}

await ok('表情包：先走 CDN URL，成功就不打网关', async () => {
  const { fn, calls } = mkImg({});
  const r = await fn({ kind: 'sticker', emojiId: '777' });
  assert.equal(r.mimeType, 'image/gif');
  assert.deepEqual(calls.urls, ['https://cdn/777.gif']);
  assert.equal(calls.get.length, 0);
});

await ok('普通图片：先 get_image，失败再回退 URL', async () => {
  const { fn, calls } = mkImg({ getImage: () => ({ url: 'https://qq/x.jpg' }) });
  const r = await fn({ kind: 'image', file: 'ABC123.jpg', url: 'https://qq/orig.jpg' });
  assert.equal(calls.get.length, 1);
  assert.equal(r.mimeType, 'image/jpeg', 'URL 兜底时按后缀判 mime');
});

await ok('file 不是安全缓存名 → 绝不把路径交给网关', async () => {
  const { fn, calls } = mkImg({});
  await fn({ kind: 'image', file: '../../etc/passwd' });
  assert.equal(calls.get.length, 0);
});

await ok('get_image 返回 base64 超限 → 跳过且不误收', async () => {
  const big = 'A'.repeat(4096);
  const { fn, calls, logs } = mkImg({ getImage: () => ({ base64: big }) });
  await fn({ kind: 'image', file: 'ABC.jpg' });
  assert.equal(calls.accepted.length, 0, '超限不该进 acceptImageBuffer');
  assert.ok(logs.some((m) => /base64 超限/.test(m)));
});

await ok('本地文件路径不安全 → 不读盘', async () => {
  const { fn, calls } = mkImg({ localFile: 'D:/tmp/x.jpg', localSafe: false });
  await fn({ kind: 'image', file: 'ABC.jpg', url: '' , emojiId: '' });
  assert.equal(calls.accepted.length, 0);
});

await ok('全部失败：返回 null，并记一条最多 3 段的失败摘要', async () => {
  const { fn, logs } = mkImg({ urlFail: true, getImage: () => ({ url: 'https://qq/y.jpg' }) });
  const r = await fn({ kind: 'image', file: 'ABC.jpg', url: 'https://qq/a.jpg' });
  assert.equal(r, null);
  assert.ok(logs.some((m) => /图片获取失败（\d+ 次尝试）/.test(m)));
});

await ok('非 http(s) URL 与重复 URL 被过滤', async () => {
  const { fn, calls } = mkImg({ urlFail: true });
  await fn({ kind: 'image', file: 'ABC.jpg', url: 'file:///etc/passwd' });
  assert.equal(calls.urls.includes('file:///etc/passwd'), false);
});

console.log('generateGifV2');

function mkGif(over = {}) {
  const fb = new Map();
  const times = new Map();
  const logs = [];
  const fn = createGenerateGifV2({
    log: (m) => logs.push(m),
    fs: { readFileSync: () => Buffer.from('x') },
    crypto: {},
    path: {},
    STATE_DIR: 'D:/tmp',
    ensureGeneratedIndexLoaded: () => {},
    generateImageViaAgnes: async () => ({ imageId: 'id1' }),
    pruneGeneratedImages: () => {},
    saveGeneratedIndex: () => {},
    fallbackBurstTimes: over.fb || fb,
    imageGenTimes: over.times || times,
    GIF_FRAME_PROMPTS: [', 第1帧', ', 第2帧', ', 第3帧', ', 第4帧'],
    generatedImageStore: new Map(),
    GENERATED_IMAGE_MAX_BYTES: 1024,
  });
  return { fn, fb, times, logs };
}

await ok('降级连拍每小时只给 2 次，第 3 次直接抛，且不占画图额度', async () => {
  const { fn, fb, times } = mkGif({});
  const now = Date.now();
  fb.set('k', [now - 1000, now - 2000]);
  await assert.rejects(() => fn({ key: 'k', prompt: '猫', meter: 'fallback' }), /额度也用完了/);
  assert.equal(times.size, 0, '降级不写 imageGenTimes');
});

await ok('普通档 10 分钟 8 张预算不够时抛错并说明帧数', async () => {
  const now = Date.now();
  const used = Array.from({ length: 6 }, () => now - 1000);
  const times = new Map([['k', used]]);
  const { fn: fn2 } = mkGif({ times });
  await assert.rejects(() => fn2({ key: 'k', prompt: '猫', frames: 4 }), /连画 4 帧/);
});

await ok('帧数夹在 2~4：传 9 也只按 4 帧算额度', async () => {
  const now = Date.now();
  const times = new Map([['k', Array.from({ length: 5 }, () => now - 1000)]]);
  const { fn } = mkGif({ times });
  await assert.rejects(() => fn({ key: 'k', prompt: '猫', frames: 9 }), /连画 4 帧/);
});

await ok('第 i 帧画失败（结果丢失）时抛「第 N 帧生成结果丢失」', async () => {
  const { fn } = mkGif({});
  await assert.rejects(() => fn({ key: 'k', prompt: '猫', frames: 2 }), /第 1 帧生成结果丢失/);
});

console.log(`\n✓ ${pass} 条断言全部通过`);