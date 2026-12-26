// 学习闭环四端点（study / study-forget / study-gaps + GET study）行为测试。
// 盯五处静默错：
//   ① 写进库的字符串没过 redactKnownTokensOnly → token 进了学习记录，再进提示词就是永久泄露
//   ② 读取端 recall / list 两种模式不分（mode 字段丢了）→ 调用方分不清「没搜到」和「库是空的」
//   ③ 删除失败返回 200 → 模型以为删掉了，假知识还会被召回
//   ④ kind 过滤没透传 → 按类查等于查全库
//   ⑤ tags 不限长度 → 一条学习记录被贴上 200 个标签
import assert from 'node:assert/strict';
import { createSocialStudyRoutes } from '../src/console-routes/console-routes-social-study.js';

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
  const calls = { send: [], added: [], listed: [], recalled: [], removed: [], cleaned: [] };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    getCfg: () => ({ socialV2: { learning: over.learningCfg ?? { enabled: true } } }),
    stateDir: 'D:/qq-bridge/state',
    resolveLearningConfig: (cfg) => ({ resolved: true, cfg }),
    redactKnownTokensOnly: (s) => { calls.cleaned.push(s); return s.replace(/tok_[A-Za-z0-9]+/g, '[REDACTED]'); },
    addLearning: (dir, payload, opt) => {
      calls.added.push({ dir, payload, opt });
      if (over.addFails) return { ok: false, error: 'source 必填', problems: ['缺少 source'] };
      return { ok: true, id: 'L1', ...payload };
    },
    recallLearning: (dir, query, opt) => {
      calls.recalled.push({ dir, query, opt });
      return over.recallItems ?? [{ id: 'a', kind: 'ability', title: 'T', description: 'D', content: 'C', source: 'S', outcome: 'O', weight: 0.678, hitCount: '3', evidenceCount: undefined }];
    },
    listLearning: (dir, opt) => {
      calls.listed.push({ dir, opt });
      return over.listItems ?? [{ id: 'b', kind: 'gap', title: 'T2', description: 'D', content: 'C', source: 'S', outcome: 'O', weight: 0, hitCount: 0, evidenceCount: 2 }];
    },
    removeLearning: (dir, sel, opt) => {
      calls.removed.push({ dir, sel, opt });
      if (over.removeFails) return { ok: false, error: '找不到这条学习记录' };
      return { ok: true, removed: 1 };
    },
    gaps: (dir) => { calls.gapsDir = dir; return { count: 2, items: [{ id: 'g1' }, { id: 'g2' }] }; },
  };
  const routes = createSocialStudyRoutes(d);
  const defaultHeaders = over.headers ?? {};
  const call = async (method, p, { headers = defaultHeaders, query = '' } = {}) => {
    const fn = routes[`${method} ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    await fn({ req: { method, headers }, url: new URL(`http://x${p}${query ? `?${query}` : ''}`) });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call };
}

const TOK = { 'x-agent-token': 'good' };

// ── POST /study ───────────────────────────────
await okAsync('key 为空 → 400', async () => {
  const r = await mk({ body: {} }).call('POST', '/api/socialV2/study');
  assert.equal(r.status, 400);
});

await okAsync('token 错 → 403', async () => {
  const r = await mk({ body: { key: 'group:1' }, headers: TOK }).call('POST', '/api/socialV2/study', { headers: { 'x-agent-token': 'bad' } });
  assert.equal(r.status, 403);
});

await okAsync('study 工具关 → 403 且点名 qq_study', async () => {
  const r = await mk({ body: { key: 'group:1' }, headers: TOK, tools: { study: false } }).call('POST', '/api/socialV2/study');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '工具未启用：qq_study');
});

await okAsync('写库前所有字符串都过脱敏（含 title/description/content/source/tags）', async () => {
  const { call, calls } = mk({
    body: { key: 'group:1', title: 'tok_abc123', description: 'd', content: 'c', source: 's', tags: ['tok_xyz', 'ok'] },
    headers: TOK,
  });
  const r = await call('POST', '/api/socialV2/study');
  assert.equal(r.status, 200);
  const p = calls.added[0].payload;
  assert.equal(p.title, '[REDACTED]');
  assert.equal(p.source, 's');
  assert.deepEqual(p.tags, ['[REDACTED]', 'ok']);
});

await okAsync('tags 最多 6 个', async () => {
  const { call, calls } = mk({ body: { key: 'group:1', title: 't', tags: Array.from({ length: 20 }, (_, i) => `t${i}`) }, headers: TOK });
  await call('POST', '/api/socialV2/study');
  assert.equal(calls.added[0].payload.tags.length, 6);
});

await okAsync('tags 不是数组时给空数组（不是字符串）', async () => {
  const { call, calls } = mk({ body: { key: 'group:1', title: 't', tags: 'a,b' }, headers: TOK });
  await call('POST', '/api/socialV2/study');
  assert.deepEqual(calls.added[0].payload.tags, []);
});

await okAsync('addLearning 拒绝 → 400 且把 problems 带出去', async () => {
  const { call } = mk({ body: { key: 'group:1', title: 't' }, headers: TOK, addFails: true });
  const r = await call('POST', '/api/socialV2/study');
  assert.equal(r.status, 400);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error, 'source 必填');
  assert.deepEqual(r.body.problems, ['缺少 source']);
});

await okAsync('成功 → 200 且合并 addLearning 的返回值', async () => {
  const { call } = mk({ body: { key: 'group:1', title: 't', description: 'd', content: 'c', source: 's' }, headers: TOK });
  const r = await call('POST', '/api/socialV2/study');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.id, 'L1');
  assert.equal(r.body.title, 't');
});

// ── GET /study ────────────────────────────────
await okAsync('带 query → recall 模式，limit 8', async () => {
  const { call, calls } = mk({ headers: TOK });
  const r = await call('GET', '/api/socialV2/study', { query: 'key=group:1&query=怎么安慰' });
  assert.equal(r.body.mode, 'recall');
  assert.equal(calls.recalled.length, 1);
  assert.equal(calls.recalled[0].opt.limit, 8);
  assert.equal(calls.listed.length, 0);
});

await okAsync('不带 query → list 模式，limit 20，kind 透传', async () => {
  const { call, calls } = mk({ headers: TOK });
  const r = await call('GET', '/api/socialV2/study', { query: 'key=group:1&kind=ability' });
  assert.equal(r.body.mode, 'list');
  assert.equal(calls.listed[0].opt.limit, 20);
  assert.equal(calls.listed[0].opt.kind, 'ability');
  assert.equal(calls.recalled.length, 0);
});

await okAsync('kind 为空时传 undefined（不是空串）', async () => {
  const { call, calls } = mk({ headers: TOK });
  await call('GET', '/api/socialV2/study', { query: 'key=group:1' });
  assert.equal(calls.listed[0].opt.kind, undefined);
});

await okAsync('列表项字段被裁剪：weight 两位小数、hitCount 缺失补 0、evidenceCount 缺失补 1', async () => {
  const { call } = mk({ headers: TOK });
  const r = await call('GET', '/api/socialV2/study', { query: 'key=group:1&query=x' });
  const it = r.body.items[0];
  assert.deepEqual(Object.keys(it).sort(), ['content', 'description', 'evidenceCount', 'hitCount', 'id', 'kind', 'outcome', 'source', 'title', 'weight']);
  assert.equal(it.weight, 0.68);
  assert.equal(it.hitCount, 3);
  assert.equal(it.evidenceCount, 1);
});

await okAsync('read 端工具关 → 403 且点名 qq_study_recall', async () => {
  const { call } = mk({ headers: TOK, tools: { study: false } });
  const r = await call('GET', '/api/socialV2/study', { query: 'key=group:1' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '工具未启用：qq_study_recall');
});

// ── study-forget ──────────────────────────────
await okAsync('删除失败 → 404（不是 200）', async () => {
  const { call } = mk({ body: { key: 'group:1', id: 'L9' }, headers: TOK, removeFails: true });
  const r = await call('POST', '/api/socialV2/study-forget');
  assert.equal(r.status, 404);
  assert.equal(r.body.error, '找不到这条学习记录');
});

await okAsync('删除成功 → 200；id 与 title 都空时两个字段都是 undefined', async () => {
  const { call, calls } = mk({ body: { key: 'group:1' }, headers: TOK });
  const r = await call('POST', '/api/socialV2/study-forget');
  assert.equal(r.status, 200);
  assert.equal(calls.removed[0].sel.id, undefined);
  assert.equal(calls.removed[0].sel.title, undefined);
});

await okAsync('forget 工具关 → 403 且点名 qq_study_forget', async () => {
  const { call } = mk({ body: { key: 'group:1', id: 'x' }, headers: TOK, tools: { study: false } });
  const r = await call('POST', '/api/socialV2/study-forget');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '工具未启用：qq_study_forget');
});

// ── study-gaps ────────────────────────────────
await okAsync('gaps 直接摊平到返回体顶层（ok + count + items）', async () => {
  const { call } = mk({ headers: TOK });
  const r = await call('GET', '/api/socialV2/study-gaps', { query: 'key=group:1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.count, 2);
  assert.equal(r.body.items.length, 2);
});

await okAsync('gaps 工具关 → 403 且点名 qq_study_gaps', async () => {
  const { call } = mk({ headers: TOK, tools: { study: false } });
  const r = await call('GET', '/api/socialV2/study-gaps', { query: 'key=group:1' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, '工具未启用：qq_study_gaps');
});

await okAsync('gaps 缺 key → 400', async () => {
  const { call } = mk({ headers: TOK });
  const r = await call('GET', '/api/socialV2/study-gaps');
  assert.equal(r.status, 400);
});

await okAsync('四个端点用的都是注入的 stateDir', async () => {
  const { call, calls } = mk({ body: { key: 'group:1', title: 't' }, headers: TOK });
  await call('POST', '/api/socialV2/study');
  await call('GET', '/api/socialV2/study', { query: 'key=group:1' });
  await call('GET', '/api/socialV2/study-gaps', { query: 'key=group:1' });
  assert.equal(calls.added[0].dir, 'D:/qq-bridge/state');
  assert.equal(calls.listed[0].dir, 'D:/qq-bridge/state');
  assert.equal(calls.gapsDir, 'D:/qq-bridge/state');
});

console.log(`\n共 ${pass} 条通过`);