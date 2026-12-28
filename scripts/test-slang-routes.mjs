// 黑话学习族（slang/query + slang/submit）行为测试（2026-12-14，第三十八刀）
//
// 为什么这两条值得单独测：它们在 bridge 里原本各自内联，重复的是「四道守卫 +
// 重复提交只累加 count」这条分支。守卫错一个就是越权写库；累加分支错就是
// 同一条候选被写成两条、或者被拒绝过的词又能重新进候选池。
import assert from 'node:assert/strict';
import { createSlangRoutes } from '../src/console-routes/console-routes-slang.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const URL_OF = (p, q = '') => new URL(`http://127.0.0.1:14789${p}${q ? '?' + q : ''}`);
const req = (method, token) => ({ method, headers: token ? { 'x-agent-token': token } : {} });

function mk(over = {}) {
  const calls = { send: [], save: 0, queue: [], research: [], activity: [], log: [], seed: [], archive: [] };
  const entries = over.entries ?? [
    { content: '栓Q', meaning: '谢谢', usage: '表达感谢', example: '栓Q了', count: 3, status: 'confirmed' },
    { content: '溜了', meaning: '走了', usage: '离开', example: '我先溜了', count: 1, status: 'confirmed' },
  ];
  const state = { last: null };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => state.last?.body ?? over.body ?? {},
    log: (...a) => calls.log.push(a.map(String).join(' ')),
    agentTokenOk: () => over.agentOk !== false,
    v2SessionAllowed: () => over.sessionOk !== false,
    v2ToolEnabled: () => over.toolOk !== false,
    cfg: over.cfg ?? { slang: { injectMax: 8, researchMinCount: 10, autoResearch: true } },
    redactKnownTokensOnly: (s) => s,
    confirmedSlangListV2: () => entries,
    slangEntries: over.slangEntries ?? entries,
    saveSlangStore: () => { calls.save += 1; },
    publicSlangEntry: (e) => ({ content: e.content, meaning: e.meaning, count: e.count, status: e.status }),
    createSlangEntry: (x) => ({ ...x, count: 1, updatedAt: 'now' }),
    fillSeedMeaning: () => {},
    mergeEvidence: (a, b) => [...(a ?? []), ...b],
    lookupSlangSeed: () => over.seedHit ?? null,
    searchSlangSeed: (...a) => {
      calls.seed.push(a);
      if (over.seedThrows) throw new Error('种子库坏了');
      return over.seedRes ?? { total: 2, entries: [{ term: 'yyds', meaning: '永远的神', origin: 'x', tags: [] }] };
    },
    slangSeedStats: () => over.seedStats ?? { error: null, count: 10000 },
    buildSlangContext: (...a) => { calls.build = a; return over.baseBlock ?? 'BASE'; },
    queueSlangTask: (fn) => { calls.queue.push(fn); },
    runSlangResearch: (x) => { calls.research.push(x); },
    allowSlangSubmit: () => over.rateOk !== false,
    appendActivity: (...a) => calls.activity.push(a),
    queryArchiveShards: (...a) => {
      calls.archive.push(a);
      if (over.archiveThrows) throw new Error('冷档坏了');
      return over.archiveRes ?? { ok: true, total: 3, entries: [{ content: '老词', meaning: '旧义', count: 5, _archivedAt: '2026-11-01' }] };
    },
    SLANG_ARCHIVE_DIR: '/tmp/slang-archive',
    SLANG_SEED_URL: 'https://example.invalid/seed',
    SLANG_SEED_NOTICE: 'MIT',
    SLANG_STATUS: { CONFIRMED: 'confirmed', REJECTED: 'rejected', CANDIDATE: 'candidate' },
    ...(over.d ?? {}),
  };
  const routes = createSlangRoutes(d);
  return { d, calls, routes, state, last: () => calls.send[calls.send.length - 1], run: (k, r) => { state.last = r; return routes[k]({ req: r, url: r.url }); } };
}

const Q = (qs = '', token = 'tok') => { const r = req('GET', token); r.url = URL_OF('/api/socialV2/slang/query', qs); return r; };
const S = (body, token = 'tok') => { const r = req('POST', token); r.url = URL_OF('/api/socialV2/slang/submit'); r.body = body; return r; };

console.log('slang/query');

await ok('没有 key → 400', async () => {
  const { run, last } = mk();
  await run('GET /api/socialV2/slang/query', Q());
  assert.equal(last().status, 400);
  assert.match(last().body.error, /key/);
});

await ok('token 无效 → 403', async () => {
  const { run, last } = mk({ agentOk: false });
  await run('GET /api/socialV2/slang/query', Q('key=private:1'));
  assert.equal(last().status, 403);
  assert.match(last().body.error, /token/);
});

await ok('会话不在模式内 → 403', async () => {
  const { run, last } = mk({ sessionOk: false });
  await run('GET /api/socialV2/slang/query', Q('key=private:1'));
  assert.equal(last().status, 403);
  assert.match(last().body.error, /范围/);
});

await ok('工具未启用 → 403 且点名 qq_slang_query', async () => {
  const { run, last } = mk({ toolOk: false });
  await run('GET /api/socialV2/slang/query', Q('key=private:1'));
  assert.equal(last().status, 403);
  assert.match(last().body.error, /qq_slang_query/);
});

await ok('不带 q → 全量返回，且不查冷档/种子', async () => {
  const { run, last, calls } = mk();
  await run('GET /api/socialV2/slang/query', Q('key=private:1'));
  const b = last().body;
  assert.equal(b.ok, true);
  assert.equal(b.total, 2);
  assert.equal(calls.archive.length, 0);
  assert.equal(calls.seed.length, 0);
  assert.equal(b.archived.reason, 'not-needed');
});

await ok('q 命中 usage/example 也算命中（四个字段任一）', async () => {
  const { run, last } = mk();
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=我先溜'));
  assert.equal(last().body.total, 1);
  assert.equal(last().body.entries[0].content, '溜了');
});

await ok('热库没命中 → 查冷档，命中则带 archived 且 block 追加提示', async () => {
  const { run, last, calls } = mk();
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=老词'));
  const b = last().body;
  assert.equal(calls.archive.length, 1);
  assert.equal(b.archived.ok, true);
  assert.equal(b.archived.total, 3);
  assert.equal(b.archived.entries[0].count, 5, 'count 要透传，不能被 || 兜底成 0');
  assert.match(b.block, /黑话冷档/);
  assert.equal(calls.seed.length, 0, '冷档命中就不该再查种子');
});

await ok('cfg.slang.archiveQuery === false → 不查冷档', async () => {
  const { run, calls } = mk({ cfg: { slang: { injectMax: 8, archiveQuery: false } } });
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=老词'));
  assert.equal(calls.archive.length, 0);
});

await ok('冷档抛错 → 不 500，archived.reason=error', async () => {
  const { run, last } = mk({ archiveThrows: true });
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=老词'));
  assert.equal(last().status, 200);
  assert.equal(last().body.archived.reason, 'error');
});

await ok('热库冷档都没命中 → 查种子库，返回 license', async () => {
  const { run, last, calls } = mk({ archiveRes: { ok: true, total: 0, entries: [] } });
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=yyds'));
  const b = last().body;
  assert.equal(calls.seed.length, 1);
  assert.equal(b.seed.total, 2);
  assert.equal(b.seed.license, 'MIT');
  assert.match(b.block, /黑话种子库/);
});

await ok('种子库 stats.error → seed.reason=seed-unavailable', async () => {
  const { run, last } = mk({ archiveRes: { ok: true, total: 0, entries: [] }, seedStats: { error: '缺文件' } });
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=yyds'));
  assert.equal(last().body.seed.ok, false);
  assert.equal(last().body.seed.reason, 'seed-unavailable');
});

await ok('种子库抛错 → 不 500，seed.reason=error', async () => {
  const { run, last } = mk({ archiveRes: { ok: true, total: 0, entries: [] }, seedThrows: true });
  await run('GET /api/socialV2/slang/query', Q('key=private:1&q=yyds'));
  assert.equal(last().status, 200);
  assert.equal(last().body.seed.reason, 'error');
});

console.log('slang/submit');

await ok('没有 key → 400', async () => {
  const { run, last } = mk();
  await run('POST /api/socialV2/slang/submit', S({ content: 'x' }));
  assert.equal(last().status, 400);
});

await ok('content 为空 → 400', async () => {
  const { run, last } = mk();
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '   ' }));
  assert.equal(last().status, 400);
  assert.match(last().body.error, /content/);
});

await ok('content 超 50 字 → 400', async () => {
  const { run, last } = mk();
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '词'.repeat(51) }));
  assert.equal(last().status, 400);
  assert.match(last().body.error, /过长/);
});

await ok('恰好 50 字 → 放行', async () => {
  const { run, last } = mk();
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '词'.repeat(50) }));
  assert.equal(last().status, 200);
  assert.equal(last().body.ok, true);
});

await ok('slang.enabled=false → 403', async () => {
  const { run, last } = mk({ cfg: { slang: { enabled: false } } });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '新词' }));
  assert.equal(last().status, 403);
  assert.match(last().body.error, /关闭/);
});

await ok('频率超限 → 429', async () => {
  const { run, last } = mk({ rateOk: false });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '新词' }));
  assert.equal(last().status, 429);
});

await ok('工具未启用 slangSubmit → 403', async () => {
  const { run, last } = mk({ toolOk: false });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '新词' }));
  assert.equal(last().status, 403);
  assert.match(last().body.error, /qq_slang_submit/);
});

await ok('已 confirmed 重复 → duplicate，不写库', async () => {
  const { run, last, calls } = mk();
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '栓Q' }));
  assert.equal(last().body.duplicate, true);
  assert.equal(last().body.status, 'confirmed');
  assert.equal(calls.save, 0);
});

await ok('已 rejected 重复 → 403', async () => {
  const { run, last } = mk({ entries: [{ content: '烂词', meaning: '', status: 'rejected', count: 1 }] });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '烂词' }));
  assert.equal(last().status, 403);
});

await ok('candidate 重复 → count+1、写 evidence、落库一次', async () => {
  const cand = { content: '候选词', meaning: '', status: 'candidate', count: 2, evidence: [] };
  const { run, last, calls } = mk({ slangEntries: [cand] });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '候选词', context: '群里有人在用' }));
  assert.equal(cand.count, 3);
  assert.equal(cand.evidence.length, 1);
  assert.equal(cand.evidence[0].sender, 'AI提交');
  assert.equal(calls.save, 1);
  assert.equal(last().body.duplicate, true);
  assert.equal(last().body.status, 'candidate');
});

await ok('candidate 重复且到阈值 → 排队研究一次', async () => {
  const cand = { content: '候选词', meaning: '', status: 'candidate', count: 9, evidence: [] };
  const { run, calls } = mk({ slangEntries: [cand] });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '候选词' }));
  assert.equal(calls.queue.length, 1);
  assert.equal(calls.research.length, 0, '研究是排队执行，不该同步跑');
});

await ok('cfg 完全没写 autoResearch（undefined）→ 默认应排队研究', async () => {
  const cand = { content: '候选词', meaning: '', status: 'candidate', count: 9, evidence: [] };
  const { run, calls } = mk({ slangEntries: [cand], cfg: { slang: { researchMinCount: 10 } } });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '候选词' }));
  assert.equal(calls.queue.length, 1, 'undefined 不等于 false，必须排队');
});

await ok('candidate 重复但 autoResearch=false → 不排队', async () => {
  const cand = { content: '候选词', meaning: '', status: 'candidate', count: 99, evidence: [] };
  const { run, calls } = mk({ slangEntries: [cand], cfg: { slang: { autoResearch: false } } });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '候选词' }));
  assert.equal(calls.queue.length, 0);
});

await ok('全新词 → createSlangEntry + push + 落库 + 记 activity', async () => {
  const arr = [];
  const { run, last, calls } = mk({ slangEntries: arr });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '崭新词' }));
  assert.equal(arr.length, 1);
  assert.equal(arr[0].status, 'candidate');
  assert.equal(calls.save, 1);
  assert.equal(calls.activity.length, 1);
  assert.match(calls.activity[0][0], /AI 提交黑话候选/);
  assert.equal(last().body.entry.content, '崭新词');
});

await ok('新词 + researchMinCount=1 → 立刻排队研究（默认 autoResearch）', async () => {
  const arr = [];
  const { run, calls } = mk({ slangEntries: arr, cfg: { slang: { researchMinCount: 1 } } });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '热词' }));
  assert.equal(arr.length, 1);
  assert.equal(calls.queue.length, 1, '阈值低到 1 时新建候选就该入研究队列');
});

await ok('新词 + researchMinCount=1 + autoResearch=false → 不排队', async () => {
  const arr = [];
  const { run, calls } = mk({ slangEntries: arr, cfg: { slang: { researchMinCount: 1, autoResearch: false } } });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: '热词' }));
  assert.equal(calls.queue.length, 0, '显式 false 必须拦住新建候选的排队');
});
await ok('种子里有释义 → 新词直接带 meaning 且不触发研究', async () => {
  const arr = [];
  const { run, calls } = mk({ slangEntries: arr, seedHit: { meaning: '永远的神' } });
  await run('POST /api/socialV2/slang/submit', S({ key: 'private:1', content: 'yyds' }));
  assert.equal(arr[0].meaning, '永远的神');
  assert.equal(calls.queue.length, 0);
});

console.log(`\n${pass} passed`);
if (process.exitCode) console.error('有失败用例');