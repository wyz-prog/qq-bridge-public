// 本地表情库三条端点（memes / save-meme / fetch-meme）行为测试。
// 盯五处静默错：
//   ① memes 只有「体系开关 + 工具开关」两道闸：被「补齐」成四道 → 控制台不看 token 就被 403
//   ② save/fetch 的 key 格式校验位置被挪到体系开关之前 → 关闭状态下泄露校验细节
//   ③ save/fetch 的上游 throw 被当成 500 → 调用方看到「服务端故障」，实际是图取不到
//   ④ pick=1 被挪到空库检查之前 → 空库返回 404「没有可发送的表情」，真实原因是没有索引
//   ⑤ limit 回落到硬编码而不是 cfg → 改配置不生效
import assert from 'node:assert/strict';
import { createSocialMemeRoutes } from '../src/console-routes/console-routes-social-memes.js';

let pass = 0;
async function okAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

function mk(over = {}) {
  const calls = { send: [], search: [], pick: 0, saved: [], fetched: [], logs: [] };
  const d = {
    sendJson: (b, s) => calls.send.push({ body: b, status: s ?? 200 }),
    readBody: async () => over.body ?? {},
    memeEnabled: () => over.enabled !== false,
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    loadMemeIndex: () => (over.emptyIndex ? { total: 0 } : { total: 42, categories: { a: 3 }, counts: { a: 3 }, packs: [1, 2] }),
    pickMeme: () => {
      calls.pick += 1;
      return over.pickNothing ? null : { id: 'm1', file: 'a.png' };
    },
    searchMemes: ({ category, query, limit }) => {
      calls.search.push([category, query, limit]);
      return { total: over.matched ?? 2, truncated: false, items: [{ id: 'm2' }] };
    },
    memePublicView: (m) => ({ id: m.id, pub: true }),
    saveMemeV2: async (k, opt) => {
      calls.saved.push([k, opt]);
      if (over.saveThrows) throw new Error('图片格式不支持');
      return { duplicated: false, meme: { id: 'x' }, message: { ok: 1 } };
    },
    fetchMemeV2: async (k, opt) => {
      calls.fetched.push([k, opt]);
      if (over.fetchThrows) throw new Error('URL 不是图片');
      return { duplicated: true, meme: { id: 'y' }, message: { ok: 1 } };
    },
    log: (...a) => calls.logs.push(a.join(' ')),
    getCfg: () => ({ socialV2: { memes: { listLimit: over.listLimit } } }),
  };
  return { routes: createSocialMemeRoutes(d), calls };
}

const req = (m, p, h = {}) => ({ req: { method: m, headers: h }, url: new URL(`http://l${p}`) });
const TOKEN = { 'x-agent-token': 'good' };

console.log('memes');

await okAsync('体系关闭：403', async () => {
  const { routes, calls } = mk({ enabled: false });
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes'));
  assert.equal(calls.send[0].status, 403);
});

await okAsync('不带 agent token 也能列：不许补 agentTokenOk / v2SessionAllowed 两道闸', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes'));
  assert.equal(calls.send[0].status, 200);
  assert.equal(calls.send[0].body.total, 42);
});

await okAsync('不带 token 时工具开关不生效（关着也能列，证明是 && 不是 ||）', async () => {
  const { routes, calls } = mk({ tools: { listMemes: false } });
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes'));
  assert.equal(calls.send[0].status, 200);
});

await okAsync('列表把索引里的 categories / counts / packCount 原样带出去（不能变成空对象）', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes'));
  const b = calls.send[0].body;
  assert.deepEqual(b.categories, { a: 3 });
  assert.deepEqual(b.counts, { a: 3 });
  assert.equal(b.packCount, 2);
});

await okAsync('带 token 但工具关闭：403', async () => {
  const { routes, calls } = mk({ tools: { listMemes: false } });
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes', TOKEN));
  assert.equal(calls.send[0].body.error, '工具未启用：qq_list_memes');
});

await okAsync('空库：404 且提示去建索引，且不进入 pick 分支', async () => {
  const { routes, calls } = mk({ emptyIndex: true });
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes?pick=1'));
  assert.equal(calls.send[0].status, 404);
  assert.match(calls.send[0].body.error, /build-meme-index/);
  assert.equal(calls.pick, 0);
});

await okAsync('pick=1 挑不到：404 且带上关键词', async () => {
  const { routes, calls } = mk({ pickNothing: true });
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes?pick=1&category=猫&query=笑'));
  assert.equal(calls.send[0].status, 404);
  assert.match(calls.send[0].body.error, /猫/);
  assert.match(calls.send[0].body.error, /笑/);
});

await okAsync('pick=1 成功：picked 与 memes[0] 是同一张，且带上 categories/counts', async () => {
  const { routes, calls } = mk();
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes?pick=1'));
  const b = calls.send[0].body;
  assert.equal(b.matched, 1);
  assert.deepEqual(b.picked, b.memes[0]);
  assert.deepEqual(b.categories, { a: 3 });
  assert.deepEqual(b.counts, { a: 3 });
});

await okAsync('limit 缺省回落到 cfg，配置改了立刻生效', async () => {
  const a = mk({ listLimit: 7 });
  await a.routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes'));
  assert.equal(a.calls.search[0][2], 7);
  const b = mk({ listLimit: 99 });
  await b.routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes?limit=5'));
  assert.equal(b.calls.search[0][2], 5);
});

await okAsync('两者都没有时兜底 30', async () => {
  const { routes, calls } = mk({ listLimit: undefined });
  await routes['GET /api/socialV2/memes'](req('GET', '/api/socialV2/memes'));
  assert.equal(calls.search[0][2], 30);
});

console.log('save-meme / fetch-meme');

await okAsync('缺 messageId：400', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1' } });
  await routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.saved.length, 0);
});

await okAsync('体系关闭优先于 key 格式：报「已关闭」而不是「key 格式不对」', async () => {
  const { routes, calls } = mk({ enabled: false, body: { key: 'bad', messageId: '1' } });
  await routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', TOKEN));
  assert.equal(calls.send[0].body.error, '本地表情库已关闭');
});

await okAsync('key 格式不对（体系开着）：400 且不动库', async () => {
  const { routes, calls } = mk({ body: { key: 'bad', messageId: '1' } });
  await routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', TOKEN));
  assert.match(calls.send[0].body.error, /key 格式/);
  assert.equal(calls.saved.length, 0);
});

await okAsync('token 不对：403，且没有走到写库', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', messageId: '1' } });
  await routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', { 'x-agent-token': 'bad' }));
  assert.equal(calls.send[0].status, 403);
  assert.equal(calls.saved.length, 0);
});

await okAsync('save 成功：带 messageRef 与可选分类/标签/备注', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', messageId: 'm9', category: '猫', label: 'l', note: 'n' } });
  await routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', TOKEN));
  assert.deepEqual(calls.saved[0], ['group:1', { messageRef: 'm9', category: '猫', label: 'l', note: 'n' }]);
  assert.equal(calls.send[0].body.ok, true);
});

await okAsync('save 上游抛错：400（输入问题），不是 500', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1', messageId: 'm9' }, saveThrows: true });
  await routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.match(calls.send[0].body.error, /图片格式不支持/);
  assert.equal(calls.logs.length, 1);
});

await okAsync('fetch 缺 url：400', async () => {
  const { routes, calls } = mk({ body: { key: 'group:1' } });
  await routes['POST /api/socialV2/fetch-meme'](req('POST', '/api/socialV2/fetch-meme', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.fetched.length, 0);
});

await okAsync('fetch 成功：把 url 原样交给下游', async () => {
  const { routes, calls } = mk({ body: { key: 'private:2', url: 'https://x/a.png' } });
  await routes['POST /api/socialV2/fetch-meme'](req('POST', '/api/socialV2/fetch-meme', TOKEN));
  assert.deepEqual(calls.fetched[0][1].url, 'https://x/a.png');
  assert.equal(calls.send[0].body.duplicated, true);
});

await okAsync('fetch 上游抛错：400 且带原因', async () => {
  const { routes, calls } = mk({ body: { key: 'private:2', url: 'https://x/a' }, fetchThrows: true });
  await routes['POST /api/socialV2/fetch-meme'](req('POST', '/api/socialV2/fetch-meme', TOKEN));
  assert.equal(calls.send[0].status, 400);
  assert.match(calls.send[0].body.error, /不是图片/);
});

await okAsync('工具未启用分别报对应工具名', async () => {
  const a = mk({ body: { key: 'group:1', messageId: '1' }, tools: { saveMeme: false } });
  await a.routes['POST /api/socialV2/save-meme'](req('POST', '/api/socialV2/save-meme', TOKEN));
  assert.equal(a.calls.send[0].body.error, '工具未启用：qq_save_meme');
  const b = mk({ body: { key: 'group:1', url: 'https://x' }, tools: { fetchMeme: false } });
  await b.routes['POST /api/socialV2/fetch-meme'](req('POST', '/api/socialV2/fetch-meme', TOKEN));
  assert.equal(b.calls.send[0].body.error, '工具未启用：qq_fetch_meme');
});

await okAsync('三条路由都注册了', async () => {
  const { routes } = mk();
  assert.deepEqual(Object.keys(routes).sort(), [
    'GET /api/socialV2/memes',
    'POST /api/socialV2/fetch-meme',
    'POST /api/socialV2/save-meme',
  ]);
});

console.log(`\n${pass} 条通过`);