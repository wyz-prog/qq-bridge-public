#!/usr/bin/env node
// 小浣熊官方模型目录自检（2026-12-20 补）：301a065 给请求头加了
// X-Client-Channel / X-Client-Name / User-Agent 版本号 / X-Client-Version，
// 但 test-batch-144 只验「工厂能构造」，函数体一行没跑 → CI 覆盖率棘轮报 54.55%→54.17%。
import assert from 'node:assert/strict';
import { createRaccoonOfficialModels } from '../src/bridge-raccoon-official-models.js';

const realFetch = globalThis.fetch;
const realNow = Date.now;

function withFetch(impl, fn) {
  globalThis.fetch = impl;
  try { return fn(); } finally { globalThis.fetch = realFetch; }
}

// 1. 没有凭证 → null，不发请求
{
  let called = 0;
  await withFetch(async () => { called++; throw new Error('不该发请求'); }, async () => {
    const f = createRaccoonOfficialModels({
      readRaccoonCredential: () => null,
      raccoonOfficialCache: {}
    });
    assert.equal(await f(), null, '没有凭证返回 null');
    assert.equal(called, 0, '没有凭证不许发请求');
  });
}

// 2. 正常拉取：请求头要带新版客户端标识；解析两层 categories；跳过 visible:false 与无名项
{
  const cache = {};
  let seen = null;
  await withFetch(async (url, opts) => {
    seen = { url, headers: opts.headers };
    return {
      ok: true,
      json: async () => ({
        data: {
          categories: [
            { models: [{ model_name: 'glm-4.6', tags: ['chat'] }, { model_name: 'hidden', visible: false }, {}] },
            { models: [{ name: 'kimi-k2' }] },
            { models: null }
          ]
        }
      })
    };
  }, async () => {
    const f = createRaccoonOfficialModels({
      readRaccoonCredential: () => ({ access_token: 'tk-1', office_identity: 'ORG9', device_id: 'dev-7' }),
      raccoonOfficialCache: cache
    });
    const models = await f();
    assert.deepEqual(models, [
      { name: 'glm-4.6', tags: ['chat'] },
      { name: 'kimi-k2', tags: [] }
    ], '只收有名字且可见的档，tags 缺省为空数组');
    assert.ok(seen.url.includes('/llm/v2/model_catalog'), `请求地址：${seen.url}`);
    assert.equal(seen.headers.Authorization, 'Bearer tk-1');
    assert.equal(seen.headers['X-Client-Channel'], 'official', '要带官方渠道标识');
    assert.equal(seen.headers['X-Client-Name'], '@raccoon/office-desktop');
    assert.equal(seen.headers['X-Client-Version'], 'v1.1.5');
    assert.ok(/^Raccoon Work\/1\.1\.5/.test(seen.headers['User-Agent']), `UA 要跟版本对齐：${seen.headers['User-Agent']}`);
    assert.equal(seen.headers['X-Org-Code'], 'ORG9', '有 office_identity 才带 X-Org-Code');
    assert.equal(seen.headers['X-Client-Device-ID'], 'dev-7', '有 device_id 才带设备号');
    assert.ok(cache.at > 0 && cache.models.length === 2, '成功后要写缓存');
  });
}

// 3. 缓存 5 分钟内命中 → 不再发请求
{
  const cache = { at: Date.now(), models: [{ name: 'cached', tags: [] }] };
  let called = 0;
  await withFetch(async () => { called++; throw new Error('缓存命中不该发请求'); }, async () => {
    const f = createRaccoonOfficialModels({ readRaccoonCredential: () => ({ access_token: 'x' }), raccoonOfficialCache: cache });
    assert.deepEqual(await f(), [{ name: 'cached', tags: [] }]);
    assert.equal(called, 0);
  });
}

// 4. 缓存超过 5 分钟 → 重新拉；HTTP 非 2xx → null；目录全空 → null
{
  const cache = { at: Date.now() - 301_000, models: [{ name: 'stale', tags: [] }] };
  await withFetch(async () => ({ ok: false, json: async () => ({}) }), async () => {
    const f = createRaccoonOfficialModels({ readRaccoonCredential: () => ({ access_token: 'x' }), raccoonOfficialCache: cache });
    assert.equal(await f(), null, 'HTTP 失败返回 null');
  });
  await withFetch(async () => ({ ok: true, json: async () => ({ data: { categories: [] } }) }), async () => {
    const f = createRaccoonOfficialModels({ readRaccoonCredential: () => ({ access_token: 'x' }), raccoonOfficialCache: cache });
    assert.equal(await f(), null, '目录全空返回 null');
  });
}

globalThis.fetch = realFetch;
Date.now = realNow;
console.log('✓ test-raccoon-headers：4 组断言通过');