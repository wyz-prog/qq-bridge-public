// 魔搭生图判据（2026-12-10）：锁住「异步提交+轮询+下载、密钥只进头、可注入不烧额度」。
import assert from 'node:assert/strict';
import {
  resolveMSConfig, pickAccount, taskStatus, extractImage, generateMSImage, DEFAULTS
} from '../src/autonomous/autonomous-modelscope-image-lib.js';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}
async function checkAsync(name, fn) {
  try { await fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

const POOL = { accounts: {
  ms1: { key: 'ms1', token: 'ms-TEST-DO-NOT-LOG', state: 'ok' },
  ms2: { key: 'ms2', token: 'ms-TEST-2', state: 'ok' }
} };

check('resolveMSConfig 默认 Qwen-Image-2.1 / 1024x1024', () => {
  const c = resolveMSConfig({});
  assert.equal(c.model, 'Qwen/Qwen-Image-2.1');
  assert.equal(c.size, '1024x1024');
  assert.equal(c.maxPolls, DEFAULTS.maxPolls);
});
check('resolveMSConfig 显式覆盖', () => {
  const c = resolveMSConfig({ autonomous: { creative: { draw: { modelscope: { model: 'Qwen/Qwen-Image', size: '768x1344', maxPolls: 5 } } } } });
  assert.equal(c.model, 'Qwen/Qwen-Image');
  assert.equal(c.size, '768x1344');
  assert.equal(c.maxPolls, 5);
});
check('pickAccount 确定性选号且只回 key/token', () => {
  const a = pickAccount({ at: 1000, poolReader: () => POOL });
  assert.ok(a.key === 'ms1' || a.key === 'ms2');
  assert.deepEqual(Object.keys(a).sort(), ['key', 'token']);
});
check('pickAccount 空池抛可诊断错误', () => {
  assert.throws(() => pickAccount({ poolReader: () => ({ accounts: {} }) }), /账号池为空/);
});
check('pickAccount 缺 poolReader 直接拒绝（默认不读盘）', () => {
  assert.throws(() => pickAccount({ at: 1 }), /poolReader/);
});
check('taskStatus 识别魔搭真实枚举 SUCCEED/FAILED/RUNNING', () => {
  assert.equal(taskStatus({ task_status: 'SUCCEED' }), 'SUCCEEDED');
  assert.equal(taskStatus({ task_status: 'FAILED' }), 'FAILED');
  assert.equal(taskStatus({ task_status: 'RUNNING' }), 'PENDING');
});
check('extractImage 兼容 output_images/url/b64/嵌套', () => {
  assert.equal(extractImage({ output_images: ['https://x/i.png'] }).url, 'https://x/i.png');
  assert.equal(extractImage({ data: { url: 'https://x/i.png' } }).url, 'https://x/i.png');
  assert.ok(extractImage({ result: { b64_json: 'AAAA' } }).b64);
  assert.equal(extractImage({ data: { images: [{ url: 'https://y/i.png' }] } }).url, 'https://y/i.png');
});

await checkAsync('generateMSImage 提交→轮询→下载，密钥只在 header', async () => {
  const calls = [];
  const fakeFetch = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url.endsWith('/images/generations')) {
      return { ok: true, json: async () => ({ task_id: 'task-123' }) };
    }
    if (url.includes('/tasks/task-123')) {
      return { ok: true, json: async () => ({ task_status: 'SUCCEED', output_images: ['https://cdn.test/ms.png'] }) };
    }
    return { ok: true, arrayBuffer: async () => Buffer.from('MSIMGBYTES') };
  };
  const r = await generateMSImage({
    prompt: '窗台看雨的猫', at: 1000, poolReader: () => POOL,
    fetchImpl: fakeFetch, sleepImpl: async () => {}
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, 'https://api-inference.modelscope.cn/v1/images/generations');
  assert.equal(calls[0].opt.headers['X-ModelScope-Async-Mode'], 'true');
  assert.equal(calls[0].opt.headers.Authorization, 'Bearer ms-TEST-DO-NOT-LOG');
  const body = JSON.parse(calls[0].opt.body);
  assert.equal(body.model, 'Qwen/Qwen-Image-2.1');
  assert.equal(body.prompt, '窗台看雨的猫');
  assert.equal(calls[1].url, 'https://api-inference.modelscope.cn/v1/tasks/task-123');
  assert.equal(calls[1].opt.headers['X-ModelScope-Task-Type'], 'image_generation', '轮询必带任务类型头，否则 task not found');
  assert.equal(calls[2].url, 'https://cdn.test/ms.png');
  assert.equal(r.buffer.toString(), 'MSIMGBYTES');
  assert.equal(r.meta.model, 'Qwen/Qwen-Image-2.1');
  assert.ok(!JSON.stringify(r.meta).includes('ms-TEST'), 'meta 不得含密钥');
});

await checkAsync('generateMSImage 任务失败快速抛出', async () => {
  const fakeFetch = async (url, opt = {}) => {
    if (url.endsWith('/images/generations')) return { ok: true, json: async () => ({ task_id: 't' }) };
    if (url.includes('/tasks/t')) return { ok: true, json: async () => ({ task_status: 'FAILED', message: 'quota' }) };
    throw new Error('不该下载');
  };
  await assert.rejects(
    () => generateMSImage({ prompt: '鲸', poolReader: () => POOL, fetchImpl: fakeFetch, sleepImpl: async () => {} }),
    /任务失败.*quota/
  );
});

await checkAsync('generateMSImage 默认不联网', async () => {
  await assert.rejects(
    () => generateMSImage({ prompt: '鲸', poolReader: () => POOL }),
    /缺少 fetchImpl/
  );
});

console.log(`\n结果 ${pass}/${pass + fail} 通过` + (fail ? `（${fail} 失败）` : ''));
process.exit(fail ? 1 : 0);
