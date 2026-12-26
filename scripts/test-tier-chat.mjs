// 判据：判官档位链（tierChat）
// 覆盖：空正文换档 / 429 换档 / 非 JSON 换档 / 全挂返回 null / 首档成功即停
import assert from 'node:assert/strict';
import { tierChat, extractJsonObject, JUDGE_TIER_DEFAULTS, resetTierCooldown, resetWorkbuddyPool, TIER_COOLDOWN_MS } from '../src/bailian-api.js';

const TIERS = [
  { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  { provider: 'teleai', model: 'xing4.1-preview' },
  { provider: 'bailian', model: 'qwen-flash' }
];
const KEY = () => 'stub-key';
const realFetch = globalThis.fetch;
let seq = [];
let calls = [];

function stub(responses) {
  seq = responses.slice();
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const r = seq.shift() || { status: 200, json: { choices: [{ message: { content: '{"ok":true}' } }] } };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      text: async () => (typeof r.raw === 'string' ? r.raw : JSON.stringify(r.json ?? {}))
    };
  };
}

const body = (content) => ({ status: 200, json: { choices: [{ message: { content } }] } });
const empty = () => body('');
const notJson = () => body('我觉得她挺好的，没什么事');
const http = (status) => ({ status, json: { error: { message: 'stub ' + status } } });

let n = 0;
const t = async (name, fn) => { n += 1; try { resetTierCooldown(); await fn(); console.log(`P${n} OK ${name}`); } catch (e) { console.log(`P${n} FAIL ${name}: ${e.message}`); process.exitCode = 1; } };

await t('首档空正文 → 换第二档成功', async () => {
  stub([empty(), body('{"directed":true}')]);
  const r = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(r.provider, 'teleai');
  assert.deepEqual(JSON.parse(r.text), { directed: true });
  assert.equal(calls.length, 2);
  assert.equal(r.tried[0].why, 'empty-content');
});

await t('首档 429 → 换档', async () => {
  stub([http(429), body('{"a":1}')]);
  const r = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(r.provider, 'teleai');
  assert.equal(r.tried[0].why, 'http-429');
});

await t('首档非 JSON（requireJson）→ 换档', async () => {
  stub([notJson(), body('{"a":2}')]);
  const r = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(r.provider, 'teleai');
  assert.equal(r.tried[0].why, 'not-json');
});

await t('不要求 JSON 时，纯文本也算合格', async () => {
  stub([body('好的，她在。')]);
  const r = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: false, resolveKey: KEY });
  assert.equal(r.provider, 'modelscope');
  assert.equal(r.text, '好的，她在。');
  assert.equal(calls.length, 1);
});

await t('全档失败 → 返回 null，且逐档留痕', async () => {
  stub([empty(), http(500), notJson()]);
  const r = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(r, null);
  assert.equal(calls.length, 3);
});

await t('拿不到 key 的档直接跳过，不发请求', async () => {
  stub([body('{"a":3}')]);
  const r = await tierChat({
    tiers: TIERS, system: 's', prompt: 'p', requireJson: true,
    resolveKey: (name) => (name === 'TELEAI_API_KEY' ? 'k' : '')
  });
  assert.equal(r.provider, 'teleai');
  assert.equal(calls.length, 1, '只有 teleai 真发了一次');
  assert.equal(r.tried[0].why, 'no-key');
});

await t('关思考字段按模型区分（GLM=thinking，Qwen=enable_thinking）', async () => {
  stub([body('{"a":4}')]);
  await tierChat({ tiers: [{ provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' }], system: 's', prompt: 'p', resolveKey: KEY });
  assert.deepEqual(calls[0].body.thinking, { type: 'disabled' });
  stub([body('{"a":5}')]);
  await tierChat({ tiers: [{ provider: 'modelscope', model: 'Qwen/Qwen3.5-397B-A17B' }], system: 's', prompt: 'p', resolveKey: KEY });
  assert.equal(calls[0].body.enable_thinking, false);
  stub([body('{"a":6}')]);
  await tierChat({ tiers: [{ provider: 'zhipu', model: 'glm-4.5-flash' }], system: 's', prompt: 'p', resolveKey: KEY });
  assert.deepEqual(calls[0].body.thinking, { type: 'disabled' });
  assert.ok(String(calls[0].url).includes('bigmodel.cn'));
});

await t('extractJsonObject 能从废话里抠出对象', () => {
  assert.deepEqual(extractJsonObject('先想一下 {"a":{"b":"}"}} 就这样'), { a: { b: '}' } });
  assert.equal(extractJsonObject('没有对象'), null);
  assert.equal(extractJsonObject('{"broken":'), null);
});

await t('默认链顺序：天翼打头，百炼收尾，六档（workbuddy 只占一档，不按模型拆）', () => {
  assert.equal(JUDGE_TIER_DEFAULTS[0].provider, 'teleai');
  assert.equal(JUDGE_TIER_DEFAULTS[0].model, 'xing4.1-preview');
  assert.equal(JUDGE_TIER_DEFAULTS.length, 6);
  assert.ok(JUDGE_TIER_DEFAULTS.some((t) => t.provider === 'zhipu'));
  // 同厂商同池共用额度：workbuddy 只能占一档，拆成多档只会白耗预算
  assert.equal(JUDGE_TIER_DEFAULTS.filter((t) => t.provider === 'workbuddy').length, 1);
  const last = JUDGE_TIER_DEFAULTS[JUDGE_TIER_DEFAULTS.length - 1];
  assert.equal(last.provider, 'bailian');
});

await t('keyless 档（WorkBuddy 本地反代）不吃 resolveKey，直接发请求', async () => {
  stub([body('{"a":9}')]);
  const before = calls.length;
  const r = await tierChat({
    tiers: [{ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }],
    system: 's', prompt: 'p', requireJson: true,
    resolveKey: () => ''
  });
  assert.ok(r && r.provider === 'workbuddy');
  assert.equal(calls.length, before + 1);
  assert.equal(calls[calls.length - 1].body.model, 'deepseek-v4.1-flash');
});

await t('429 后 90 秒内第二轮直接跳过该档，不再白撞', async () => {
  stub([http(429), body('{"a":1}')]);
  await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(calls.length, 2);
  calls = [];
  stub([body('{"a":2}')]);
  const r2 = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(r2.provider, 'teleai', '第一档仍在冷却，直接从第二档命中');
  assert.equal(calls.length, 1);
  assert.equal(r2.tried[0].why, 'cooldown');
  assert.ok(TIER_COOLDOWN_MS >= 60000);
});

await t('冷却不影响兜底档：三档全 429 时兜底仍被试', async () => {
  stub([http(429), http(429), http(429)]);
  const r1 = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(r1, null);
  calls = [];
  stub([body('{"a":9}')]);
  const r2 = await tierChat({ tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY });
  assert.equal(calls.length, 1, '前两档冷却被跳过，只有兜底真发请求');
  assert.equal(r2.provider, 'bailian');
});

await t('总预算耗尽 → 中间档跳过，兜底仍拿到 3 秒机会', async () => {
  seq = []; calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    await new Promise((r) => setTimeout(r, 1700));
    return { ok: false, status: 429, text: async () => '{"error":1}' };
  };
  const t0 = Date.now();
  const r = await tierChat({
    tiers: TIERS, system: 's', prompt: 'p', requireJson: true, resolveKey: KEY,
    tierTimeoutMs: 4000, totalBudgetMs: 2000, timeoutMs: 5000
  });
  const wall = Date.now() - t0;
  assert.equal(r, null);
  assert.equal(calls.length, 2, '第一档吃掉预算，第二档被 budget-out，第三档是兜底照试');
  assert.ok(r === null);
  assert.ok(wall < 5000, `总耗时 ${wall}ms 应受预算约束`);
});

await t('单档超时用 tierTimeoutMs，不用整链 timeoutMs', async () => {
  calls = [];
  globalThis.fetch = (url, init) => {
    calls.push(1);
    const err = new Error('aborted'); err.name = 'AbortError';
    return Promise.reject(err);
  };
  const t0 = Date.now();
  await tierChat({ tiers: [TIERS[0]], system: 's', prompt: 'p', resolveKey: KEY, tierTimeoutMs: 300 });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(calls.length, 1);
});

await t('WorkBuddy 四号池：每次调用换起点', async () => {
  resetWorkbuddyPool();
  stub([body('{"a":1}'), body('{"a":2}')]);
  const tier = [{ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }];
  await tierChat({ tiers: tier, system: 's', prompt: 'p', requireJson: true });
  await tierChat({ tiers: tier, system: 's', prompt: 'p', requireJson: true });
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].url, calls[1].url, '两次调用的号（URL）应不同');
});

await t('WorkBuddy 某号 429 → 同档换下一个号成功', async () => {
  resetWorkbuddyPool();
  calls = [];
  let k = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    k += 1;
    if (k === 1) return { ok: false, status: 429, text: async () => '{"error":1}' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"a":7}' } }] }) };
  };
  const r = await tierChat({
    tiers: [{ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }],
    system: 's', prompt: 'p', requireJson: true
  });
  assert.ok(r, '第二个号应救回来');
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].url, calls[1].url);
});

await t('WorkBuddy 号池并发 1：已有请求在途时第二条整档跳过', async () => {
  resetWorkbuddyPool();
  calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    await gate;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"a":9}' } }] }) };
  };
  const tier = [{ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }];
  const p1 = tierChat({ tiers: tier, system: 's', prompt: 'p', requireJson: true });
  await new Promise((r) => setTimeout(r, 30));
  const r2 = await tierChat({ tiers: tier, system: 's', prompt: 'p', requireJson: true });
  assert.equal(r2, null, '在途时第二条应被并发闸挡下');
  assert.equal(calls.length, 1, '在途时不应发出第二条请求');
  release();
  const r1 = await p1;
  assert.ok(r1 && r1.text.includes('9'), '先行的请求应正常返回');
});

await t('WorkBuddy 号池整池限频：60 秒内最多 16 次，第 17 次起跳过', async () => {
  resetWorkbuddyPool();
  stub(Array.from({ length: 30 }, () => body('{"a":1}')));
  const tier = [{ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }];
  let ok = 0, miss = 0;
  for (let i = 0; i < 18; i += 1) {
    const r = await tierChat({ tiers: tier, system: 's', prompt: 'p', requireJson: true });
    if (r) ok += 1; else miss += 1;
  }
  assert.equal(calls.length, 16, `一分钟内实际发出 ${calls.length} 条，应 = 16`);
  assert.equal(ok, 16);
  assert.equal(miss, 2);
});

globalThis.fetch = realFetch;
console.log(process.exitCode ? 'FAILED' : 'ALL PASS');
