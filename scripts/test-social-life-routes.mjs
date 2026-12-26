// 人生线 + 日记原文七端点（life / diary / life-chapters / life-stats / life-forget）行为测试。
// 盯七处静默错：
//   ① 四道闸顺序被换（token 先于 key）→ key 为空时先报 403，调用方以为「没权限」而不是「参数缺」
//   ② 写入端字符串没过 redactKnownTokensOnly → 真 token 进人生线，再进提示词就是永久泄露
//   ③ 归属核验排在 appendSceneDiary 之后 → 写反的内容已经落盘才报 400
//   ④ 纯更正行没被豁免 → 更正行原样引用错误说法，被自己的闸拦死，永远改不掉错的
//   ⑤ provenance 失败把正文一起判失败 → 网盘抖动一次，日记就写不进去
//   ⑥ recall / list 不分（mode 缺失、或 list 也带 score）→ 调用方以为「分数 0 = 不相关」
//   ⑦ life-forget 不存在回 200 → 模型以为删掉了，错的人生还会被召回
import assert from 'node:assert/strict';
import { createSocialLifeRoutes } from '../src/console-routes/console-routes-social-life.js';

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
  const calls = {
    send: [], added: [], removed: [], recalled: [], listed: [], touched: [],
    appended: [], provenanced: [], drained: 0, checked: [], cleaned: [],
  };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    log: () => {},
    getCfg: () => ({ socialV2: {} }),
    stateDir: 'D:/qq-bridge/state',
    redactKnownTokensOnly: (s) => { calls.cleaned.push(s); return String(s).replace(/tok_[A-Za-z0-9]+/g, '[REDACTED]'); },
    resolveLifeConfig: (cfg) => ({ resolved: true, cfg }),
    addEpisode: (dir, payload, opt) => {
      calls.added.push({ dir, payload, opt });
      if (over.addFails) return { ok: false, error: 'source 必填', problems: ['缺少 source'] };
      return { ok: true, id: 'e1' };
    },
    listEpisodes: (dir, opt) => {
      calls.listed.push({ dir, opt });
      return over.listItems ?? [{ id: 'a', kind: 'first', when: '2026-12-01', title: '第一次', what: 'W', feel: '', weight: 0.6666, hitCount: '2' }];
    },
    recallLife: (dir, q, opt) => {
      calls.recalled.push({ dir, q, opt });
      return over.recallItems ?? [{ id: 'r1', kind: 'turn', when: '2026-12-02', title: 'T', what: 'W', feel: 'F', weight: 0.5, hitCount: 1, score: 0.73, _sim: 0.4, _key: 0.2, _stale: false, source: 's.md', sourceFile: 'f.md', sourceLine: 12 }];
    },
    touchLife: (dir, ids, opt) => { calls.touched.push({ dir, ids, opt }); },
    parseCues: (q) => ({ themes: [q], times: [] }),
    listChapters: (dir, opt) => (over.chapters ?? [{ id: 'c1', title: '第一章', from: '2026-12-01', to: '2026-12-10', count: 3, summary: 'S' }]),
    buildOverviewBlock: (dir, opt) => ({ text: 'overview', at: opt.lcfg.resolved }),
    lifeStats: (dir, opt) => ({ total: 7, byKind: { first: 2 } }),
    lifeGaps: (dir, opt) => [{ from: '2026-11-01', to: '2026-11-20' }],
    removeEpisode: (dir, sel, opt) => {
      calls.removed.push({ dir, sel, opt });
      if (over.removeFails) return { ok: false, error: '找不到这条' };
      return { ok: true, removed: 1 };
    },
    diarySceneOfKey: (k) => (k === 'home:1' ? 'home' : ''),
    diaryTodaySH: () => '2026-12-14',
    isPureCorrectionText: (t) => /^\s*-\s*更正：/.test(t) && !/\n/.test(t.trim()),
    checkDiaryQuotes: (text, day) => { calls.checked.push({ text, day }); return over.attr ?? null; },
    rejectDiaryAttr: (attr, day) => `归属写反，${day}：${attr.issues.length} 条`,
    appendSceneDiary: (scene, text, opt) => {
      calls.appended.push({ scene, text, opt });
      if (over.appendFails) return { ok: false, error: '磁盘满' };
      return { ok: true, date: opt.date, appended: true };
    },
    recordDiaryProvenance: (text, day) => {
      calls.provenanced.push({ text, day });
      if (over.provFails) return { ok: false, error: 'sidecar 写不进' };
      return { ok: true };
    },
    drainProvenanceOutbox: () => { calls.drained += 1; return { published: 0, deadLettered: 0 }; },
    readSceneDay: (scene, date) => (over.days && over.days[date]) ?? '',
    searchSceneDiary: (scene, q, limit) => { calls.search = { scene, q, limit }; return (over.searchRows ?? [{ date: '2026-12-10', text: 'hello' }]); },
    recentSceneDiary: (scene, limit) => { calls.recent = { scene, limit }; return [{ date: '2026-12-13', text: 'recent' }]; },
    listSceneDays: () => (over.allDays ?? ['2026-12-13', '2026-12-12', '2026-12-11']),
  };
  const routes = createSocialLifeRoutes(d);
  const call = async (method, p, { headers = {}, query = '' } = {}) => {
    const fn = routes[`${method} ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    await fn({ req: { method, headers }, url: new URL(`http://x${p}${query ? `?${query}` : ''}`) });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call };
}

const TOK = 'x-agent-token';

// ── POST /life ─────────────────────────────────
await okAsync('POST life：key 为空 → 400（带 token 也是 400，不是 403：闸序）', async () => {
  const m = mk({ body: {} });
  const r = await m.call('POST', '/api/socialV2/life', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /key/);
});

await okAsync('POST life：token 错 → 403 agent token 无效', async () => {
  const r = await mk({ body: { key: 'home:1', what: 'W', source: 'S' } }).call('POST', '/api/socialV2/life', { headers: { [TOK]: 'bad' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /agent token/);
});

await okAsync('POST life：会话不在范围 → 403', async () => {
  const r = await mk({ body: { key: 'q:2', what: 'W', source: 'S' }, sessionAllowed: false }).call('POST', '/api/socialV2/life', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /允许范围/);
});

await okAsync('POST life：工具关 → 403 且提示 qq_life_write', async () => {
  const r = await mk({ body: { key: 'home:1', what: 'W', source: 'S' }, tools: { life: false } }).call('POST', '/api/socialV2/life', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /qq_life_write/);
});

await okAsync('POST life：what/title/feel/source 全过脱敏，dir 是 stateDir', async () => {
  const m = mk({ body: { key: 'home:1', kind: 'first', what: '拿了 tok_abc', title: 'tok_def', feel: 'tok_ghi', source: 'tok_jkl', when: '2026-12-01' } });
  const r = await m.call('POST', '/api/socialV2/life', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  const p = m.calls.added[0].payload;
  assert.equal(p.what, '拿了 [REDACTED]');
  assert.equal(p.title, '[REDACTED]');
  assert.equal(p.feel, '[REDACTED]');
  assert.equal(p.source, '[REDACTED]');
  assert.equal(m.calls.added[0].dir, 'D:/qq-bridge/state');
  assert.equal(m.calls.cleaned.length, 5);
});

await okAsync('POST life：source 空 → addEpisode 判失败 → 400 且带 problems', async () => {
  const r = await mk({ addFails: true, body: { key: 'home:1', what: 'W', source: '' } }).call('POST', '/api/socialV2/life', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.problems, ['缺少 source']);
  assert.equal(r.body.ok, false);
});

await okAsync('POST life：空 title/feel/when 传 undefined 而不是空串', async () => {
  const m = mk({ body: { key: 'home:1', what: 'W', source: 'S', title: '   ', when: '' } });
  await m.call('POST', '/api/socialV2/life', { headers: { [TOK]: 'good' } });
  const p = m.calls.added[0].payload;
  assert.equal(p.title, undefined);
  assert.equal(p.when, undefined);
});

// ── POST /diary ────────────────────────────────
await okAsync('POST diary：key 为空 → 400', async () => {
  const r = await mk({ body: {} }).call('POST', '/api/socialV2/diary');
  assert.equal(r.status, 400);
});

await okAsync('POST diary：归属写反 → 400 且正文未落盘（核验排在 append 之前）', async () => {
  const m = mk({ body: { key: 'home:1', text: '老大说：我不去', date: '2026-12-14' }, attr: { issues: [{ line: 3 }] } });
  const r = await m.call('POST', '/api/socialV2/diary', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 400);
  assert.equal(m.calls.appended.length, 0);
  assert.equal(m.calls.checked.length, 1);
  assert.deepEqual(r.body.issues, [{ line: 3 }]);
});

await okAsync('POST diary：整段纯更正行 → 豁免核验，正常写', async () => {
  const m = mk({ body: { key: 'home:1', text: '- 更正：那句是我说的', date: '2026-12-14' } });
  const r = await m.call('POST', '/api/socialV2/diary', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.equal(m.calls.checked.length, 0);
  assert.equal(m.calls.appended.length, 1);
});

await okAsync('POST diary：正文夹一行更正 → 不豁免，仍走核验', async () => {
  const m = mk({ body: { key: 'home:1', text: '今天很累\n- 更正：昨天那句是我说的', date: '2026-12-14' } });
  await m.call('POST', '/api/socialV2/diary', { headers: { [TOK]: 'good' } });
  assert.equal(m.calls.checked.length, 1);
});

await okAsync('POST diary：provenance 失败不影响正文（仍 200 + 走 outbox）', async () => {
  const m = mk({ body: { key: 'home:1', text: '正文', date: '2026-12-14' }, provFails: true });
  const r = await m.call('POST', '/api/socialV2/diary', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(m.calls.drained, 1);
});

await okAsync('POST diary：正文过脱敏；day 缺省用 diaryTodaySH；scene 由 key 推', async () => {
  const m = mk({ body: { key: 'home:1', text: '写了 tok_zzz' } });
  await m.call('POST', '/api/socialV2/diary', { headers: { [TOK]: 'good' } });
  const a = m.calls.appended[0];
  assert.equal(a.text, '写了 [REDACTED]');
  assert.equal(a.opt.date, '2026-12-14');
  assert.equal(a.scene, 'home');
});

await okAsync('POST diary：append 失败 → 400，不做 provenance', async () => {
  const m = mk({ body: { key: 'home:1', text: 'X', date: '2026-12-14' }, appendFails: true });
  const r = await m.call('POST', '/api/socialV2/diary', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 400);
  assert.equal(m.calls.provenanced.length, 0);
});

// ── GET /diary ─────────────────────────────────
await okAsync('GET diary：日期格式非法 → 400', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/diary', { query: 'key=home:1&date=2026/12/14' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /YYYY-MM-DD/);
});

await okAsync('GET diary：那天没有日记 → 404', async () => {
  const r = await mk({ days: {} }).call('GET', '/api/socialV2/diary', { query: 'key=home:1&date=2026-12-14' });
  assert.equal(r.status, 404);
});

await okAsync('GET diary：给 date 读全文并剥掉标题头，mode=date', async () => {
  const r = await mk({ days: { '2026-12-14': '# 2026-12-14\n\n今天的正文' } }).call('GET', '/api/socialV2/diary', { query: 'key=home:1&date=2026-12-14' });
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, 'date');
  assert.equal(r.body.content, '今天的正文');
  assert.equal(r.body.total, 1);
});

await okAsync('GET diary：给 query 走检索 mode=search，limit 透传', async () => {
  const m = mk({});
  const r = await m.call('GET', '/api/socialV2/diary', { query: 'key=home:1&query=累&limit=3' });
  assert.equal(r.body.mode, 'search');
  assert.equal(r.body.query, '累');
  assert.deepEqual(m.calls.search, { scene: 'home', q: '累', limit: 3 });
});

await okAsync('GET diary：都不给列最近 N 天 mode=list，total 是全库天数', async () => {
  const m = mk({});
  const r = await m.call('GET', '/api/socialV2/diary', { query: 'key=home:1' });
  assert.equal(r.body.mode, 'list');
  assert.equal(r.body.total, 3);
  assert.equal(r.body.query, undefined);
  // 缺省必须落到兜底 5。历史上的坑：Number(url.searchParams.get('limit')) 在参数缺省时
  // 得到 Number(null)===0，落进 isFinite 分支被夹成 1，兜底 5 从未生效。
  // 这条断言必须能红：把实现改回 Number(get('limit')) 就会变成 limit: 1。
  assert.deepEqual(m.calls.recent, { scene: 'home', limit: 5 });
});

await okAsync('GET diary：limit 越界被夹到 1..10', async () => {
  const m = mk({});
  await m.call('GET', '/api/socialV2/diary', { query: 'key=home:1&limit=-5' });
  assert.equal(m.calls.recent.limit, 1);
  const m2 = mk({});
  await m2.call('GET', '/api/socialV2/diary', { query: 'key=home:1&limit=999' });
  assert.equal(m2.calls.recent.limit, 10);
});

// ── GET /life ──────────────────────────────────
await okAsync('GET life：key 为空 → 400', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/life');
  assert.equal(r.status, 400);
});

await okAsync('GET life：带 query 走召回且 touchLife 记一次命中，kind 过滤要透传', async () => {
  const m = mk({});
  const r = await m.call('GET', '/api/socialV2/life', { query: 'key=home:1&query=被当成大人&kind=first' });
  assert.equal(r.body.mode, 'recall');
  assert.equal(m.calls.recalled.length, 1);
  assert.equal(m.calls.recalled[0].opt.kind, 'first');
  assert.deepEqual(m.calls.touched[0].ids, ['r1']);
  assert.deepEqual(r.body.cues, { themes: ['被当成大人'], times: [] });
});

await okAsync('GET life：不带 query 走 list，返回项没有 score/sim/key/stale', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/life', { query: 'key=home:1' });
  assert.equal(r.body.mode, 'list');
  assert.equal(r.body.cues, undefined);
  const it = r.body.items[0];
  assert.equal(Object.hasOwn(it, 'score'), false);
  assert.equal(Object.hasOwn(it, 'sim'), false);
});

await okAsync('GET life：recall 模式透出四个诊断字段，weight 保留两位', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/life', { query: 'key=home:1&query=x' });
  const it = r.body.items[0];
  assert.equal(it.score, 0.73);
  assert.equal(it.sim, 0.4);
  assert.equal(it.key, 0.2);
  assert.equal(it.stale, false);
  assert.equal(it.weight, 0.5);
  assert.equal(it.sourceLine, 12);
  // 空值兜底是「非空照原样、空才回落」，不是反过来：feel/source 有值必须透出。
  assert.equal(it.feel, 'F');
  assert.equal(it.source, 's.md');
  assert.equal(it.sourceFile, 'f.md');
});

await okAsync('GET life：list 模式 weight 四舍五入两位（0.6666 → 0.67）', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/life', { query: 'key=home:1' });
  assert.equal(r.body.items[0].weight, 0.67);
  assert.equal(r.body.items[0].hitCount, 2);
});

await okAsync('GET life：limit 夹到 1..30，kind 空传 undefined', async () => {
  const m = mk({});
  await m.call('GET', '/api/socialV2/life', { query: 'key=home:1&limit=-1' });
  assert.equal(m.calls.listed[0].opt.limit, 1);
  assert.equal(m.calls.listed[0].opt.kind, undefined);
  const m2 = mk({});
  await m2.call('GET', '/api/socialV2/life', { query: 'key=home:1&limit=500' });
  assert.equal(m2.calls.listed[0].opt.limit, 30);
});

// 缺省必须落到兜底 8（同一个 Number(null)===0 的坑，life 这侧原来是 1）。
// 能红：实现改回 Number(get('limit')) 就会变成 1。空串 limit= 也算未给。
await okAsync('GET life：不传 limit 用兜底 8（空串同样按未给）', async () => {
  const m = mk({});
  await m.call('GET', '/api/socialV2/life', { query: 'key=home:1' });
  assert.equal(m.calls.listed[0].opt.limit, 8);
  const m2 = mk({});
  await m2.call('GET', '/api/socialV2/life', { query: 'key=home:1&limit=' });
  assert.equal(m2.calls.listed[0].opt.limit, 8);
});

// ── GET /life-chapters ─────────────────────────
await okAsync('GET life-chapters：每章挑权重最高两条 highlight', async () => {
  const items = [
    { id: '1', when: '2026-12-05', title: '低', kind: 'first', weight: 0.1 },
    { id: '2', when: '2026-12-06', title: '高', kind: 'turn', weight: 0.9 },
    { id: '3', when: '2026-12-07', title: '中', kind: 'feel', weight: 0.5 },
    { id: '4', when: '2026-12-30', title: '窗外', kind: 'first', weight: 0.99 },
  ];
  const r = await mk({ listItems: items }).call('GET', '/api/socialV2/life-chapters', { query: 'key=home:1' });
  assert.equal(r.body.count, 1);
  assert.deepEqual(r.body.chapters[0].highlights.map((h) => h.title), ['高', '中']);
  assert.equal(r.body.chapters[0].summary, 'S');
  assert.equal(r.body.overview.text, 'overview');
});

await okAsync('GET life-chapters：工具关 → 403 且提示 qq_life_chapters', async () => {
  const r = await mk({ tools: { life: false } }).call('GET', '/api/socialV2/life-chapters', { query: 'key=home:1', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /qq_life_chapters/);
});

await okAsync('GET life-chapters：不带 token 时工具闸不生效（控制台直连要放行）', async () => {
  const r = await mk({ tools: { life: false } }).call('GET', '/api/socialV2/life-chapters', { query: 'key=home:1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

// ── GET /life-stats ────────────────────────────
await okAsync('GET life-stats：合并 lifeStats 与 gaps', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/life-stats', { query: 'key=home:1' });
  assert.equal(r.body.total, 7);
  assert.equal(r.body.gaps.length, 1);
});

// ── POST /life-forget ──────────────────────────
await okAsync('POST life-forget：目标不存在 → 404 不是 200', async () => {
  const r = await mk({ removeFails: true, body: { key: 'home:1', id: 'x' } }).call('POST', '/api/socialV2/life-forget', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 404);
  assert.equal(r.body.ok, false);
});

await okAsync('POST life-forget：id/title 空白传 undefined，不传空串', async () => {
  const m = mk({ body: { key: 'home:1', id: '  ', title: '第一次' } });
  await m.call('POST', '/api/socialV2/life-forget', { headers: { [TOK]: 'good' } });
  assert.equal(m.calls.removed[0].sel.id, undefined);
  assert.equal(m.calls.removed[0].sel.title, '第一次');
});

await okAsync('POST life-forget：成功 → 200 且 removed 原样透出', async () => {
  const r = await mk({ body: { key: 'home:1', id: 'e9' } }).call('POST', '/api/socialV2/life-forget', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.removed, 1);
  assert.equal(r.body.ok, true);
});

// ── 变异补杀（三条，都是为了把模块内剩余的 || / && / >= 变异体杀干净）──
// ① `diarySceneOfKey(key) || 'home'` 改 `&&`：key 推不出场景时必须落到 home。
await okAsync('POST diary：key 推不出 scene → 落 home（|| 不是 &&）', async () => {
  const m = mk({ body: { key: 'group:42', text: '今天的正文' } });
  await m.call('POST', '/api/socialV2/diary');
  assert.equal(m.calls.appended[0].scene, 'home');
});

// ② GET /diary 工具闸 `token && !enabled` 改 `||`：一切正常时必须 200（不是 403）。
await okAsync('GET diary：带 token 且全闸通过 → 200（工具闸是 && 不是 ||）', async () => {
  const r = await mk({ days: { '2026-12-14': '# 2026-12-14\n\n今天的正文' } })
    .call('GET', '/api/socialV2/diary', { query: 'key=home:1&date=2026-12-14', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, 'date');
});

// ③ 章节边界 `>= c.from` 改 `>`：恰好在起点的 episode 必须算进这一章。
await okAsync('GET life-chapters：when 恰等于章节起点 → 必须包含（>= 不是 >）', async () => {
  const items = [
    { id: 'b', when: '2026-12-01', title: '起点当天', kind: 'first', weight: 0.8 },
    { id: 'o', when: '2026-11-30', title: '前一天', kind: 'first', weight: 0.9 },
  ];
  const r = await mk({ listItems: items }).call('GET', '/api/socialV2/life-chapters', { query: 'key=home:1' });
  const titles = r.body.chapters[0].highlights.map((h) => h.title);
  assert.ok(titles.includes('起点当天'), `起点当天应入选，实际 ${JSON.stringify(titles)}`);
  assert.ok(!titles.includes('前一天'), '章节起点之前的不应入选');
});

console.log(`\n${pass} passed`);