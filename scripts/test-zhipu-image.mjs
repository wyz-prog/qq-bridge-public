// 智谱生图判据（2026-12-10）：内存数据 + 假 fetch，不烧额度、不读真实 key。
import assert from 'node:assert/strict';
import {
  ZHIPU_DEFAULTS, resolveZhipuConfig, readZhipuKey, extractZhipuUrl, generateZhipuImage
} from '../src/autonomous/autonomous-zhipu-image-lib.js';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}
const KEY = 'sk-test.on purpose.fake0000';
function memFs(lines = []) {
  return { readFileSync() { return lines.join('\n'); } };
}

await check('resolveZhipuConfig 默认免费模型 cogview-3-flash', () => {
  const c = resolveZhipuConfig({});
  assert.equal(c.model, 'cogview-3-flash');
  assert.equal(c.size, '1024x1024');
  assert.match(c.endpoint, /^https:\/\/open\.bigmodel\.cn\//);
  assert.equal(c.timeoutMs, ZHIPU_DEFAULTS.timeoutMs);
});
await check('resolveZhipuConfig 读 draw.zhipu 覆盖项', () => {
  const c = resolveZhipuConfig({ autonomous: { creative: { draw: { zhipu: { model: 'cogview-4', size: '512x512', timeoutMs: 5000 } } } } });
  assert.equal(c.model, 'cogview-4');
  assert.equal(c.size, '512x512');
  assert.equal(c.timeoutMs, 5000);
});
await check('readZhipuKey env 优先于文件', () => {
  const k = readZhipuKey({ env: { ZHIPU_API_KEY: KEY }, fsImpl: memFs([`ZHIPU_API_KEY: ${KEY}`]) });
  assert.equal(k, KEY);
});
await check('readZhipuKey 从 credentials.yaml 同款格式读取', () => {
  const k = readZhipuKey({ env: {}, fsImpl: memFs(['version: 3', `ZHIPU_API_KEY: '${KEY}'`]) });
  assert.equal(k, KEY);
});
await check('readZhipuKey 无 key 返回空串', () => {
  assert.equal(readZhipuKey({ env: {}, fsImpl: memFs([]) }), '');
});
await check('extractZhipuUrl 兼容 data[0].url 与 b64/别名', () => {
  assert.equal(extractZhipuUrl({ data: [{ url: 'https://cdn.test/z.png' }] }), 'https://cdn.test/z.png');
  assert.equal(extractZhipuUrl({ result: { images: [{ image_url: 'https://cdn.test/i.png' }] } }), 'https://cdn.test/i.png');
  assert.equal(extractZhipuUrl({ data: ['https://cdn.test/s.png'] }), 'https://cdn.test/s.png');
});

const calls = [];
const fakeFetch = async (url, opt = {}) => {
  calls.push({ url, opt });
  if (url.includes('images/generations')) {
    return { ok: true, status: 200, json: async () => ({ data: [{ url: 'https://cdn.test/zhipu.png' }] }) };
  }
  return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('PNGDATA') };
};
await check('generateZhipuImage 真跑：POST 模型/提示词/尺寸 + 下载写真 PNG', async () => {
  const r = await generateZhipuImage({
    prompt: '窗台看雨的猫', cfg: {}, at: 42, fetchImpl: fakeFetch,
    env: { ZHIPU_API_KEY: KEY }, fsImpl: memFs([])
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opt.method, 'POST');
  assert.equal(calls[0].opt.headers.Authorization, `Bearer ${KEY}`);
  const body = JSON.parse(calls[0].opt.body);
  assert.deepEqual(body, { model: 'cogview-3-flash', prompt: '窗台看雨的猫', size: '1024x1024' });
  assert.equal(calls[1].url, 'https://cdn.test/zhipu.png');
  assert.equal(r.buffer.toString(), 'PNGDATA');
  assert.equal(r.meta.provider, 'zhipu');
  assert.equal(r.meta.bytes, 7);
});
await check('generateZhipuImage 的 meta 不含密钥', async () => {
  const r = await generateZhipuImage({ prompt: 'x', cfg: {}, fetchImpl: fakeFetch, env: { ZHIPU_API_KEY: KEY }, fsImpl: memFs([]) });
  assert.ok(!JSON.stringify(r.meta).includes(KEY));
  assert.ok(!JSON.stringify(r.meta).includes('sk-'));
});
await check('无 key 时抛错且不发请求', async () => {
  const before = calls.length;
  await assert.rejects(() => generateZhipuImage({ prompt: 'x', fetchImpl: fakeFetch, env: {}, fsImpl: memFs([]) }), /KEY 不可用/);
  assert.equal(calls.length, before);
});
await check('HTTP 错误抛错且不回显密钥', async () => {
  const badFetch = async () => ({
    ok: false, status: 401,
    json: async () => ({ message: 'invalid key' })
  });
  await assert.rejects(
    () => generateZhipuImage({ prompt: 'x', fetchImpl: badFetch, env: { ZHIPU_API_KEY: KEY }, fsImpl: memFs([]) }),
    (e) => /HTTP 401/.test(e.message) && !e.message.includes(KEY)
  );
});

console.log(`\n结果 ${pass}/${pass + fail} 通过` + (fail ? `（${fail} 失败）` : ''));
process.exit(fail ? 1 : 0);
