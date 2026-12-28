#!/usr/bin/env node
// fetchModelCatalog 三级回退链直测（2026-12-20 补）。
// 模块：src/bridge-fetch-model-catalog.js。DSH 0.3 把目录 RPC 换成 models.catalog，
// 旧路由 session.modelCatalog / session.models 保留当兜底；只有「路由不存在」类错误
// （404 / not found / unknown / unsupported / invalid server-response）才继续往下试，
// 其它错误原样上抛，不做兜底。
// 本文件只走桩 api.callUnary：不连网、不起 MCP/DSH、不读真实 STATE_DIR。
import assert from 'node:assert/strict';
import { createFetchModelCatalog } from '../src/bridge-fetch-model-catalog.js';

function makeApi(handlers) {
  const calls = [];
  return {
    calls,
    api: {
      callUnary: async (method, payload) => {
        calls.push(method);
        const h = handlers[method];
        if (!h) throw new Error(`unhandled method ${method}`);
        return h(payload);
      }
    }
  };
}

// 1. 主路径：models.catalog 直接成功 → 原样返回，旧路由一次都不碰
{
  const catalog = { groups: [{ models: [{ id: 'm1' }] }] };
  const { api, calls } = makeApi({ 'models.catalog': async () => catalog });
  const out = await createFetchModelCatalog({ api })();
  assert.equal(out, catalog, '主路径返回 models.catalog 的结果');
  assert.deepEqual(calls, ['models.catalog'], '不该回退到旧路由');
}

// 2. 首个 RPC 抛非「路由不存在」类错误（连接拒绝）→ 原样上抛，不走兜底
{
  const boom = new Error('ECONNREFUSED 127.0.0.1:443');
  const { api, calls } = makeApi({ 'models.catalog': async () => { throw boom; } });
  await assert.rejects(createFetchModelCatalog({ api })(), (e) => e === boom,
    '非 404 类错误必须原样上抛');
  assert.deepEqual(calls, ['models.catalog'], '没兜底就不该再打旧路由');
}

// 3. models.catalog 报 404 → 回退 session.modelCatalog；其成功 → 返回它的结果
{
  const legacy = { groups: [] };
  const { api, calls } = makeApi({
    'models.catalog': async () => { throw new Error('404 not found'); },
    'session.modelCatalog': async () => legacy,
  });
  const out = await createFetchModelCatalog({ api })();
  assert.equal(out, legacy, '第一级 404 时回退到第二级');
  assert.deepEqual(calls, ['models.catalog', 'session.modelCatalog']);
}

// 4. session.modelCatalog 抛非 404 类错误（超时）→ 原样上抛，不碰 session.models
{
  const boom = new Error('timeout after 5000ms');
  const { api, calls } = makeApi({
    'models.catalog': async () => { throw new Error('unknown method'); },
    'session.modelCatalog': async () => { throw boom; },
  });
  await assert.rejects(createFetchModelCatalog({ api })(), (e) => e === boom,
    '第二级的非 404 类错误原样上抛');
  assert.deepEqual(calls, ['models.catalog', 'session.modelCatalog'],
    '第二级没兜底就不该打第三级');
}

// 5. session.modelCatalog 报 404 类 → 再回退 session.models，返回它的结果
{
  const old = { groups: [] };
  const { api, calls } = makeApi({
    'models.catalog': async () => { throw new Error('unsupported on 0.1.x'); },
    'session.modelCatalog': async () => { throw new Error('404 invalid server-response'); },
    'session.models': async () => old,
  });
  const out = await createFetchModelCatalog({ api })();
  assert.equal(out, old, '前两级都 404 时回退到第三级 session.models');
  assert.deepEqual(calls, ['models.catalog', 'session.modelCatalog', 'session.models']);
}

// 6. 第三级 session.models 也抛错 → 错误向上传（不吞）
{
  const boom = new Error('session.models also 404');
  const { api, calls } = makeApi({
    'models.catalog': async () => { throw new Error('not found'); },
    'session.modelCatalog': async () => { throw new Error('unknown'); },
    'session.models': async () => { throw boom; },
  });
  await assert.rejects(createFetchModelCatalog({ api })(), (e) => e === boom,
    '第三级抛错必须原样上抛');
  assert.deepEqual(calls, ['models.catalog', 'session.modelCatalog', 'session.models']);
}

// 7. 抛的不是 Error（裸字符串）→ 没有 message 字段，兜底正则判不中，原样上抛
{
  const { api, calls } = makeApi({
    'models.catalog': async () => { throw 'boom'; },
  });
  await assert.rejects(createFetchModelCatalog({ api })(), (e) => e === 'boom',
    '非 Error 抛错也要原样上抛');
  assert.deepEqual(calls, ['models.catalog']);
}

// 8. 第二级抛裸字符串 → 同样没有 message 字段，兜底判不中，原样上抛
{
  const { api, calls } = makeApi({
    'models.catalog': async () => { throw new Error('not found'); },
    'session.modelCatalog': async () => { throw 'legacy-boom'; },
  });
  await assert.rejects(createFetchModelCatalog({ api })(), (e) => e === 'legacy-boom',
    '第二级非 Error 抛错也要原样上抛');
  assert.deepEqual(calls, ['models.catalog', 'session.modelCatalog']);
}

console.log('✓ test-cov-fetch-model-catalog：8 组断言通过');
