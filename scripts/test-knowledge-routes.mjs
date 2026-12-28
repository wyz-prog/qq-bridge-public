// 知识检索族（4 端点）行为测试（2026-12-14，第三十七刀）
//
// 为什么这四条值得单独测：它们都是「读多写少 + 失败一律 200」的只读端点，
// 出错不会抛异常，只会让面板/工具拿到空白或错日期 —— 群里永远看不出来。
// 搬出 bridge 时顺手把 d.xxx 覆盖口留出来（真实现依赖文件系统，测试一律打桩）。
import assert from 'node:assert/strict';
import { createKnowledgeRoutes } from '../src/console-routes/console-routes-knowledge.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const URL_OF = (p, q = '') => new URL(`http://127.0.0.1:14789${p}${q ? '?' + q : ''}`);
const dayStr = (offset = 0) => {
  const t = new Date(Date.now() + offset);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

function mk(over = {}) {
  const calls = { send: [], guide: [], search: [], catalog: [], old: [], checkup: [], build: [], append: [], days: [], mem: [], log: [] };
  const d = {
    ROOT: '/tmp/root',
    SOCIAL_V2_FILE: '/tmp/root/state/social-v2.json',
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    log: (...a) => calls.log.push(a.map(String).join(' ')),
    agentTokenOk: () => over.agentOk !== false,
    v2SessionAllowed: () => over.sessionOk !== false,
    v2ToolEnabled: () => over.toolOk !== false,
    getCfg: () => over.cfg ?? { socialV2: { ourMemoryFile: '/tmp/our.md' } },
    getState: () => over.state ?? { sessions: { 'private:1': 's-new' }, retiredSessions: { 'private:1': ['s-a', 's-b'] } },
    readGuide: (...a) => { calls.guide.push(a); return over.guideRes ?? { ok: true, id: 't', body: 'x' }; },
    searchGuides: (...a) => { calls.search.push(a); return over.searchRes ?? [{ id: 'a', score: 3 }]; },
    guideCatalog: (...a) => { calls.catalog.push(a); return over.catalogRes ?? [{ id: 'a' }]; },
    searchOldChat: (...a) => { calls.old.push(a); return over.oldRes ?? { ok: true, count: 2, scanned: 3 }; },
    runCheckup: (...a) => {
      calls.checkup.push(a);
      return { total: 9, exactDup: [1], nearDup: [1, 2], conflicts: [] };
    },
    buildOurMemoryBlock: (...a) => { calls.build.push(a); return over.ourMem ?? ('x'.repeat(10)); },
    appendDigest: (...a) => {
      calls.append.push(a);
      if (over.appendThrows) throw new Error('盘满了');
      return { ok: true, chars: 5 };
    },
    readDigestDays: (...a) => { calls.days.push(a); return new Set(['2026-12-14']); },
    checkupCache: { at: 0, data: null },
    memoryDbHolder: { db: null },
    memOpenStore: () => (over.memOpenThrows ? (() => { throw new Error('坏了'); })() : {}),
    memAppendEvent: (...a) => { calls.mem.push(a); },
    ...(over.d ?? {}),
  };
  return { d, calls, last: () => calls.send[calls.send.length - 1] };
}

const routes = (d) => createKnowledgeRoutes(d);
const call = async (d, method, p, q, headers = {}) => {
  const r = routes(d)[`${method} ${p}`];
  assert.ok(r, `没有注册 ${method} ${p}`);
  await r({ req: { method, headers }, url: URL_OF(p, q) });
};

// ── guide ─────────────────────────────────────────────
await ok('guide：key 为空 400', async () => {
  const { d, last } = mk();
  await call(d, 'GET', '/api/socialV2/guide', 'query=a');
  assert.equal(last().status, 400);
});

await ok('guide：agent token 错 403', async () => {
  const { d, last } = mk({ agentOk: false });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1&query=a', { 'x-agent-token': 'bad' });
  assert.equal(last().status, 403);
});

await ok('guide：会话不在模式范围 403', async () => {
  const { d, last } = mk({ sessionOk: false });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1&query=a', { 'x-agent-token': 't' });
  assert.equal(last().status, 403);
});

await ok('guide：工具未启用 403', async () => {
  const { d, last } = mk({ toolOk: false });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1&query=a', { 'x-agent-token': 't' });
  assert.equal(last().status, 403);
});

await ok('guide：没有 token 时三道闸全跳过', async () => {
  const { d, calls } = mk({ agentOk: false, sessionOk: false, toolOk: false });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1&query=a');
  assert.equal(calls.search.length, 1, '应当直接检索');
});

await ok('guide：topic 读正文，目录来自 d.ROOT', async () => {
  const { d, calls, last } = mk({ guideRes: { ok: true, id: 'x', body: 'hello' } });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1&topic=x&section=s1');
  assert.equal(last().status, 200);
  assert.deepEqual(last().body, { ok: true, id: 'x', body: 'hello' });
  const [dir, topic, opts] = calls.guide[0];
  assert.ok(String(dir).replace(/\\/g, '/').endsWith('/knowledge-base/guides'), dir);
  assert.equal(topic, 'x');
  assert.deepEqual(opts, { section: 's1' });
});

await ok('guide：query 走检索模式并回条数', async () => {
  const { d, last } = mk({ searchRes: [{ id: 'a' }, { id: 'b' }] });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1&query=雨');
  assert.equal(last().body.mode, 'search');
  assert.equal(last().body.count, 2);
});

await ok('guide：都不传给目录', async () => {
  const { d, last } = mk({ catalogRes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
  await call(d, 'GET', '/api/socialV2/guide', 'key=private:1');
  assert.equal(last().body.mode, 'catalog');
  assert.equal(last().body.count, 3);
});

// ── recall ────────────────────────────────────────────
await ok('recall：key 为空 400', async () => {
  const { d, last } = mk();
  await call(d, 'GET', '/api/socialV2/recall', 'query=x');
  assert.equal(last().status, 400);
});

await ok('recall：days/limit 默认 14/3', async () => {
  const { d, calls } = mk();
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x');
  const [opts] = calls.old[0];
  assert.equal(opts.days, 14);
  assert.equal(opts.limit, 3);
});

await ok('recall：显式 days/limit 生效', async () => {
  const { d, calls } = mk();
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x&days=7&limit=9');
  const [opts] = calls.old[0];
  assert.equal(opts.days, 7);
  assert.equal(opts.limit, 9);
});

await ok('recall：当前会话 + 退役会话，最多 61 个', async () => {
  const { d, calls } = mk();
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x');
  const [opts] = calls.old[0];
  assert.deepEqual(opts.sessionIds, ['s-new', 's-a', 's-b']);
  assert.equal(opts.key, 'private:1');
});

await ok('recall：退役列表超过上限时只留最后 61 个', async () => {
  const many = Array.from({ length: 80 }, (_, i) => `r${i}`);
  const { d, calls } = mk({ state: { sessions: { 'private:1': 'cur' }, retiredSessions: { 'private:1': many } } });
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x');
  const ids = calls.old[0][0].sessionIds;
  assert.equal(ids.length, 61);
  assert.equal(ids[ids.length - 1], 'r79');
});

await ok('recall：退役列表不是数组时当作空', async () => {
  const { d, calls } = mk({ state: { sessions: {}, retiredSessions: { 'private:1': 'oops' } } });
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x');
  assert.deepEqual(calls.old[0][0].sessionIds, []);
});

// ── memory-checkup ────────────────────────────────────
await ok('checkup：首次查体 + 去重省字数', async () => {
  const { d, calls, last } = mk({ ourMem: 'x'.repeat(40) });
  d.buildOurMemoryBlock = () => (calls.build.push(1), calls.build.length === 1 ? 'x'.repeat(40) : 'x'.repeat(10));
  await call(d, 'GET', '/api/socialV2/memory-checkup');
  assert.equal(calls.checkup.length, 1);
  assert.equal(last().body.ok, true);
  assert.equal(last().body.dedupe.ourChars, 10);
  assert.equal(last().body.dedupe.savedChars, 30);
});

await ok('checkup：60 秒内复用缓存，不重复查', async () => {
  const { d, calls } = mk();
  await call(d, 'GET', '/api/socialV2/memory-checkup');
  await call(d, 'GET', '/api/socialV2/memory-checkup');
  assert.equal(calls.checkup.length, 1, '第二次应命中缓存');
});

// ── digest ────────────────────────────────────────────
await ok('digest：key 为空 400', async () => {
  const { d, last } = mk({ body: { text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 400);
});

await ok('digest：只允许今天/昨天', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', day: '2020-01-01', text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 400);
  assert.equal(calls.append.length, 0, '越界日期不该落盘');
});

await ok('digest：不传 day 时取今天', async () => {
  const { d, calls } = mk({ body: { key: 'private:1', text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest');
  const [arg] = calls.append[0];
  assert.match(arg.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(arg.text, 't');
  assert.equal(arg.src, 'agent');
});

await ok('digest：群会话镜像 window=qq-group / privacy=public', async () => {
  const { d, calls } = mk({ body: { key: 'group:100', text: 'ABC123 今天的关键事' } });
  await call(d, 'POST', '/api/socialV2/digest');
  const [, ev] = calls.mem[0];
  assert.equal(ev.window, 'qq-group');
  assert.equal(ev.privacy, 'public');
  assert.match(ev.content, /每日摘要/);
  assert.ok(ev.content.includes('ABC123 今天的关键事'), '正文要进镜像：' + ev.content);
});

await ok('digest：私聊镜像 window=qq-private / privacy=family', async () => {
  const { d, calls } = mk({ body: { key: 'private:1', text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest');
  const [, ev] = calls.mem[0];
  assert.equal(ev.window, 'qq-private');
  assert.equal(ev.privacy, 'family');
});

await ok('digest：无前缀未知键按非群聊档镜像（venueOf 未知键边界）', async () => {
  const { d, calls } = mk({ body: { key: 'weird:123', text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest');
  const [, ev] = calls.mem[0];
  assert.equal(ev.window, 'qq-private');
  assert.equal(ev.privacy, 'family');
});

await ok('digest：记忆库打不开时摘要仍成功（fail-open）', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', text: 't' }, memOpenThrows: true });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 200);
  assert.equal(last().body.ok, true);
  assert.equal(calls.mem.length, 0);
});

await ok('digest：落盘抛错回 400 而不是 500', async () => {
  const { d, last } = mk({ body: { key: 'private:1', text: 't' }, appendThrows: true });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 400);
  assert.match(last().body.error, /盘满了/);
});

await ok('digest：成功时附带摘要天数', async () => {
  const { d, last } = mk({ body: { key: 'private:1', text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().body.days, 1);
  assert.equal(last().body.chars, 5);
});

// ── 补牙齿（变异 12/12 用）──────────────────────────────
await ok('recall：带 token 但会话越界 403', async () => {
  const { d, last, calls } = mk({ sessionOk: false });
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x', { 'x-agent-token': 't' });
  assert.equal(last().status, 403);
  assert.equal(calls.old.length, 0);
});

await ok('digest：带 token 但会话越界 403', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', text: 't' }, sessionOk: false });
  await call(d, 'POST', '/api/socialV2/digest', null, { 'x-agent-token': 't' });
  assert.equal(last().status, 403);
  assert.equal(calls.append.length, 0);
});

await ok('checkup：缓存 59.9 秒内不重查，超过 60 秒重查', async () => {
  const fresh = mk();
  fresh.d.checkupCache = { at: Date.now() - 59900, data: { total: 1, exactDup: [], nearDup: [], conflicts: [] } };
  await call(fresh.d, 'GET', '/api/socialV2/memory-checkup');
  assert.equal(fresh.calls.checkup.length, 0, '未过期不该重查');
  assert.equal(fresh.last().body.total, 1);

  const stale = mk();
  stale.d.checkupCache = { at: Date.now() - 60100, data: { total: 1, exactDup: [], nearDup: [], conflicts: [] } };
  await call(stale.d, 'GET', '/api/socialV2/memory-checkup');
  assert.equal(stale.calls.checkup.length, 1, '过期必须重查');
  assert.equal(stale.last().body.total, 9);
});

await ok('checkup：缓存为空对象 data=null 时也要重查', async () => {
  const { d, calls } = mk();
  d.checkupCache = { at: Date.now(), data: null };
  await call(d, 'GET', '/api/socialV2/memory-checkup');
  assert.equal(calls.checkup.length, 1);
});

await ok('digest：day 传 yesterday 也允许', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', text: 't', day: dayStr(-86400000) } });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 200);
  assert.equal(calls.append[0][0].day, dayStr(-86400000));
});

await ok('digest：day 传空串按今天处理', async () => {
  const { d, calls } = mk({ body: { key: 'private:1', text: 't', day: '   ' } });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(calls.append[0][0].day, dayStr(0));
});

await ok('digest：记忆库 open 失败要记日志且带原因', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', text: 't' }, memOpenThrows: true });
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 200);
  assert.ok(calls.log.some((l) => /open failed/.test(l) && /坏了/.test(l)), '日志应含原因：' + calls.log.join(' | '));
});

await ok('digest：镜像写失败只记日志、摘要仍 200', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', text: 't' } });
  d.memAppendEvent = () => { throw new Error('库只读'); };
  await call(d, 'POST', '/api/socialV2/digest');
  assert.equal(last().status, 200);
  assert.ok(calls.log.some((l) => /摘要镜像失败/.test(l) && /库只读/.test(l)), calls.log.join(' | '));
});

await ok('recall：带 token 且会话在范围内照常检索', async () => {
  const { d, last, calls } = mk();
  await call(d, 'GET', '/api/socialV2/recall', 'key=private:1&query=x', { 'x-agent-token': 'good' });
  assert.equal(last().status, 200);
  assert.equal(calls.old.length, 1);
});

await ok('digest：带 token 且会话在范围内照常落盘', async () => {
  const { d, last, calls } = mk({ body: { key: 'private:1', text: 't' } });
  await call(d, 'POST', '/api/socialV2/digest', null, { 'x-agent-token': 'good' });
  assert.equal(last().status, 200);
  assert.equal(calls.append.length, 1);
});

console.log(pass > 0 ? `\n✅ ${pass} 条通过` : '\n❌ 一条都没跑');
if (!pass) process.exitCode = 1;
