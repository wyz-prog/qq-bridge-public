// test-fetch-meme.mjs —— 第 82 刀：createFetchMemeV2 直测
// 覆盖：入参校验 / 每分钟限流（含「数组引用不变」这条语义核心）/ 直链成功 / 直链失败转网页 /
//       页面抓不到 / 页面无图 / 超体积 / 三个开关。
import { createFetchMemeV2 } from '../src/bridge-meme-fetch.js';

let n = 0;
const okA = (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

function makeEnv(over = {}) {
  const times = [];
  const env = {
    safeFetch: async (u) => ({ body: '<img src="http://x/a.png">', url: u }),
    safeFetchBuffer: async (u) => ({ buffer: Buffer.from('img-bytes'), url: u }),
    memeEnabled: () => true,
    memeFetchCfg: () => ({ enabled: true, maxBytes: 1048576 }),
    memeCollectCfg: () => ({ enabled: true, maxBytes: 1048576 }),
    acceptImageBuffer: (buf) => ({ buffer: buf, mimeType: 'image/png' }),
    persistMemeBuffer: async (key, o) => ({ ok: true, key, sourceUrl: o.sourceUrl, source: o.source }),
    extractImageUrlsFromHtml: () => ['http://x/a.png'],
    MEME_FETCH_MAX_PER_MIN: 3,
    MEME_FETCH_PAGE_MAX_CHARS: 1000,
    memeFetchTimes: times,
    ...over,
  };
  return { env, times };
}

const URL_OK = 'http://example.com/a.gif';

// 1. url 空
{
  const { env } = makeEnv();
  const f = createFetchMemeV2(env);
  const e = await f('private:1', {}).then(() => null, (x) => x);
  okA(e && e.message.includes('url 不能为空'), '空 url：报 url 不能为空');
}

// 2. 非法地址
{
  const { env } = makeEnv();
  const f = createFetchMemeV2(env);
  const e = await f('private:1', { url: '不是地址' }).then(() => null, (x) => x);
  okA(e && /url 不是合法地址|只允许 http/.test(e.message), '非法地址：拒绝');
}

// 3. 非 http(s)
{
  const { env } = makeEnv();
  const f = createFetchMemeV2(env);
  const e = await f('private:1', { url: 'ftp://example.com/a.gif' }).then(() => null, (x) => x);
  okA(e && e.message.includes('只允许 http'), 'ftp：只允许 http/https');
}

// 4. 限流：满了就拒，且窗口原地收缩（数组引用不变 —— 这是第 82 刀的核心语义）
{
  const old = Date.now() - 120000;
  const { env, times } = makeEnv({ MEME_FETCH_MAX_PER_MIN: 2 });
  times.push(old, old, Date.now());
  const refBefore = times;
  const f = createFetchMemeV2(env);
  // 旧的 2 条过期会被清掉，剩 1 条 < 2，所以能通过；先验证窗口确实收缩
  const out = await f('private:1', { url: URL_OK });
  okA(!!out && out.ok === true, '限流：过期记录被清掉后放行');
  okA(times === refBefore, '限流：数组引用没变（原地更新，外部窗口才有效）');
  okA(times.filter((t) => t === old).length === 0, '限流：过期时间戳被清掉');
  okA(times.length === 2, '限流：清旧 + 记新 = 2 条');
}

// 5. 限流拒绝
{
  const now = Date.now();
  const { env, times } = makeEnv({ MEME_FETCH_MAX_PER_MIN: 2 });
  times.push(now, now);
  const f = createFetchMemeV2(env);
  const e = await f('private:1', { url: URL_OK }).then(() => null, (x) => x);
  okA(e && e.message.includes('取图太频繁'), '限流：满额时拒绝');
  okA(times.length === 2, '限流：拒绝时不再加计数');
}

// 6. 直链成功：source 标网络、sourceUrl 是直链
{
  const { env } = makeEnv();
  const f = createFetchMemeV2(env);
  const out = await f('private:1', { url: URL_OK, label: '笑' });
  okA(out.ok && out.source === '网络', '直链成功：source=网络');
  okA(out.sourceUrl === URL_OK, '直链成功：sourceUrl 是直链');
}

// 7. 直链失败 → 转网页抓图
{
  let calls = 0;
  const { env } = makeEnv({
    safeFetchBuffer: async (u) => {
      calls += 1;
      // 除了页面里挑出来的那张，其余一律 403（模拟「给的地址不是图片」）
      if (u !== 'http://x/page.png') throw new Error('403');
      return { buffer: Buffer.from('page-img'), url: u };
    },
    extractImageUrlsFromHtml: () => ['http://x/page.png'],
  });
  const f = createFetchMemeV2(env);
  const out = await f('private:1', { url: 'http://example.com/page' });
  okA(out.ok === true, '直链失败：改走网页成功');
  okA(out.sourceUrl === 'http://x/page.png', '直链失败：取到页面里的图');
  okA(calls >= 2, '直链失败：确实试过直链');
}

// 8. 网页也抓不到
{
  const { env } = makeEnv({
    safeFetchBuffer: async () => { throw new Error('403'); },
    safeFetch: async () => { throw new Error('timeout'); },
  });
  const f = createFetchMemeV2(env);
  const e = await f('private:1', { url: 'http://example.com/page' }).then(() => null, (x) => x);
  okA(e && e.message.includes('既不是图片也抓不到网页'), '网页失败：给出合并原因');
}

// 9. 页面无可用图
{
  const { env } = makeEnv({
    safeFetchBuffer: async () => { throw new Error('403'); },
    extractImageUrlsFromHtml: () => [],
  });
  const f = createFetchMemeV2(env);
  const e = await f('private:1', { url: 'http://example.com/page' }).then(() => null, (x) => x);
  okA(e && e.message.includes('页面里没找到'), '页面无图：明确报没找到');
}

// 10. 超体积
{
  const { env } = makeEnv({
    memeFetchCfg: () => ({ enabled: true, maxBytes: 4 }),
    acceptImageBuffer: (buf) => ({ buffer: buf, mimeType: 'image/png' }),
  });
  const f = createFetchMemeV2(env);
  const e = await f('private:1', { url: URL_OK }).then(() => null, (x) => x);
  okA(e && e.message.includes('超过上限'), '超体积：报超过上限');
}

// 11. 三个开关各拦一条
{
  const e1 = await createFetchMemeV2(makeEnv({ memeEnabled: () => false }).env)('private:1', { url: URL_OK }).then(() => null, (x) => x);
  okA(e1 && e1.message.includes('本地表情库已关闭'), '开关：表情库关闭');
  const e2 = await createFetchMemeV2(makeEnv({ memeFetchCfg: () => ({ enabled: false }) }).env)('private:1', { url: URL_OK }).then(() => null, (x) => x);
  okA(e2 && e2.message.includes('联网取表情已关闭'), '开关：联网取表情关闭');
  const e3 = await createFetchMemeV2(makeEnv({ memeCollectCfg: () => ({ enabled: false }) }).env)('private:1', { url: URL_OK }).then(() => null, (x) => x);
  okA(e3 && e3.message.includes('收藏表情已关闭'), '开关：收藏关闭');
}

console.log(`✓ ${n} 条断言全部通过`);