// 内在三本账（learn 六端点 + self 两端点 + desire 一端点）行为测试。
// 盯九处静默错：
//   ① 写入串没过 redactKnownTokensOnly → 经验带 token 进提示词，永久泄露
//   ② layer 可被调用方指定 → 自动反刍的 observe 草稿冒充 strategy 结论
//   ③ source 没固定成 {kind:'self',ref:'qq_learn'} → 落 unknown/0.5，trust<0.4 的闸永远不生效
//   ④ tags 不限长 → 一条经验贴 200 个标签
//   ⑤ 锚点段能被 agent token 改 → 最高优先级设定被她自己重写
//   ⑥ self / desire 开关关掉还放行
//   ⑦ desire 带 token 时没走反查 → 拿 body.key 冒充身份
//   ⑧ learn-forget / learn-quiet 不存在回 200 → 模型以为删掉了
//   ⑨ learn-capacity 不带 maxItems 没回 status → 她会以为「设成了空」
import assert from 'node:assert/strict';
import { createSelfLedgerRoutes } from '../src/console-routes/console-routes-self-ledger.js';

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
    send: [], added: [], recalled: [], listed: [], removed: [], applied: [], proposed: [],
    quieted: [], capacity: [], anchored: [], edited: [], desires: [], asked: [], requested: [], cleaned: [],
  };
  const store = { items: over.storeItems ?? [{ id: 'x1' }, { id: 'x2' }] };
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    log: () => {},
    getCfg: () => over.cfg ?? { self: { enabled: true }, desire: { enabled: true } },
    stateDir: 'D:/qq-bridge/state',
    redactKnownTokensOnly: (s) => { calls.cleaned.push(String(s)); return String(s).replace(/tok_[A-Za-z0-9]+/g, '[REDACTED]'); },
    experienceScope: 'shared',
    selfSections: over.selfSections ?? [{ key: 'a', title: 'A', hint: 'h' }],
    resolveExperienceConfig: () => ({ maxItemsHardCap: 500, minItemsFloor: 20 }),
    addExperience: (dir, payload, opt) => {
      calls.added.push({ dir, payload, opt });
      if (over.addFails) return { ok: false, error: 'scene 必填' };
      return { ok: true, id: 'e1' };
    },
    recallExperiences: (dir, q, opt) => {
      calls.recalled.push({ dir, q, opt });
      return over.recallItems ?? [{ id: 'r1', scene: 's', action: 'a', outcome: 'o', evidence: 'ev', weight: 0.6666, hitCount: '3' }];
    },
    listExperiences: (dir, opt) => {
      calls.listed.push({ dir, opt });
      return over.listItems ?? [{ id: 'l1', scene: 's2', action: 'a2', outcome: 'o2', weight: 0, hitCount: 0 }];
    },
    removeExperience: (dir, sel) => {
      calls.removed.push({ dir, sel });
      if (over.removeFails) return { ok: false, error: '找不到这条经验' };
      return { ok: true, removed: 1 };
    },
    applyRevise: (dir, p) => {
      calls.applied.push({ dir, p });
      if (over.reviseFails) return { ok: false, error: '单子过期' };
      return { ok: true, id: p.proposalId };
    },
    proposeRevise: (dir, p) => {
      calls.proposed.push({ dir, p });
      return { ok: true, proposalId: 'P1', before: 'B', after: 'A', diff: [] };
    },
    markExperienceNoInject: (dir, p) => {
      calls.quieted.push({ dir, p });
      if (over.quietFails) return { ok: false, error: '找不到这条经验' };
      return { ok: true, noInject: p.noInject };
    },
    loadExperiences: (dir, ecfg) => store,
    effectiveMaxItems: () => 40,
    setCapacity: (dir, maxItems, opt) => {
      calls.capacity.push({ dir, maxItems, opt });
      if (over.capacityFails) return { ok: false, error: '超过硬上限' };
      return { ok: true, maxItems };
    },
    loadSelf: (dir, opt) => (over.selfDoc ?? { anchor: '我是小吉', sections: { a: [{ text: 't1', count: 2, at: '2026-12-01' }] } }),
    setAnchor: (dir, text, opt) => {
      calls.anchored.push({ dir, text, opt });
      return { chars: text.length };
    },
    editSelf: (dir, payload, opt) => {
      calls.edited.push({ dir, payload, opt });
      if (over.editFails) return { ok: false, reason: '没有这一段' };
      return { ok: true, section: payload.section };
    },
    // 2026-12-15：mode=remove 分支（删自我层某一条）此前没有桩，覆盖率门禁一直判它 97.29%。
    removeSelf: (dir, payload, opt) => {
      calls.selfRemoved = calls.selfRemoved ?? [];
      calls.selfRemoved.push({ dir, payload, opt });
      if (over.removeSelfFails) return { ok: false, reason: '没有这一条' };
      return { ok: true, removed: 1, section: payload.section };
    },
    findKeyByAgentToken: (t) => (t === 'good' ? (over.tokenKey ?? 'home:1') : ''),
    parseDesireText: (raw) => (over.parsed ?? { want: raw, why: 'w', cost: 'c' }),
    createDesire: (dir, payload, opt) => {
      calls.desires.push({ dir, payload, opt });
      if (over.createFails) return { ok: false, reason: '想说的太长' };
      return { ok: true, desire: { id: 'd1', want: payload.want, why: payload.why, cost: payload.cost, status: over.desireStatus ?? 'pending', askCount: 1 }, duplicate: over.duplicate };
    },
    findLeaseByDesire: () => (over.lease ?? null),
    askDesire: (dir, id, opt) => { calls.asked.push({ dir, id, opt }); },
    recordRequest: (dir, payload, opt) => {
      calls.requested.push({ dir, payload, opt });
      if (over.recordFails) return { ok: false };
      return { ok: true, request: { expiresAt: 123 } };
    },
    availableDesires: () => ({ available: [{ want: 'w1' }, { want: 'w2' }] }),
  };
  const routes = createSelfLedgerRoutes(d);
  const call = async (method, p, { headers = {}, query = '' } = {}) => {
    const fn = routes[`${method} ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    await fn({ req: { method, headers }, url: new URL(`http://x${p}${query ? `?${query}` : ''}`) });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call };
}

const TOK = { 'x-agent-token': 'good' };

// ── POST /learn ────────────────────────────────
await okAsync('POST learn：key 空 → 400（带 token 也是 400，闸序不能换）', async () => {
  const r = await mk({ body: {} }).call('POST', '/api/socialV2/learn', { headers: TOK });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /key/);
});

await okAsync('POST learn：token 错 → 403', async () => {
  const r = await mk({ body: { key: 'home:1' } }).call('POST', '/api/socialV2/learn', { headers: { 'x-agent-token': 'bad' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /agent token/);
});

await okAsync('POST learn：工具关 → 403 qq_learn', async () => {
  const r = await mk({ body: { key: 'home:1' }, tools: { learn: false } }).call('POST', '/api/socialV2/learn', { headers: TOK });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /qq_learn$/);
});

await okAsync('POST learn：layer 固定 strategy、source 固定 self/qq_learn、字段全脱敏、tags 截 6', async () => {
  const m = mk({
    body: {
      key: 'home:1', scene: 'tok_a', action: 'tok_b', outcome: 'good', evidence: 'tok_c',
      when: '2026-12-01', layer: 'observe', note: 'tok_d',
      tags: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 'tok_e'], source: { kind: 'hack' },
    },
  });
  const r = await m.call('POST', '/api/socialV2/learn', { headers: TOK });
  assert.equal(r.status, 200);
  const p = m.calls.added[0].payload;
  assert.equal(p.layer, 'strategy');
  assert.deepEqual(p.source, { kind: 'self', ref: 'qq_learn' });
  assert.equal(p.scene, '[REDACTED]');
  assert.equal(p.action, '[REDACTED]');
  assert.equal(p.evidence, '[REDACTED]');
  assert.equal(p.note, '[REDACTED]');
  assert.equal(p.tags.length, 6);
  assert.equal(p.tags[5], 't6');
  assert.equal(m.calls.added[0].dir, 'D:/qq-bridge/state');
});

await okAsync('POST learn：when/note 缺省传空串（不是 undefined）', async () => {
  const m = mk({ body: { key: 'home:1', scene: 's', action: 'a', outcome: 'o', evidence: 'e' } });
  await m.call('POST', '/api/socialV2/learn', { headers: TOK });
  const p = m.calls.added[0].payload;
  assert.equal(p.when, '');
  assert.equal(p.note, '');
  assert.deepEqual(p.tags, []);
});

await okAsync('POST learn：addExperience 失败 → 400', async () => {
  const r = await mk({ addFails: true, body: { key: 'home:1', scene: 's', action: 'a', outcome: 'o', evidence: 'e' } }).call('POST', '/api/socialV2/learn', { headers: TOK });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'scene 必填');
});

await okAsync('POST learn：带 token 但会话不在范围 → 403 允许范围', async () => {
  const r = await mk({ body: { key: 'q:2', scene: 's', action: 'a', outcome: 'o', evidence: 'e' }, sessionAllowed: false }).call('POST', '/api/socialV2/learn', { headers: TOK });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /允许范围/);
});

await okAsync('POST learn：不带 token 时会话范围闸不生效（控制台直连要放行）', async () => {
  const r = await mk({ body: { key: 'q:2', scene: 's', action: 'a', outcome: 'o', evidence: 'e' }, sessionAllowed: false }).call('POST', '/api/socialV2/learn');
  assert.equal(r.status, 200);
});

// ── GET /learn ─────────────────────────────────
await okAsync('GET learn：带 query 走召回（limit 10 + scope + via tool），mode=recall', async () => {
  const m = mk({});
  const r = await m.call('GET', '/api/socialV2/learn', { query: 'key=home:1&query=冷场' });
  assert.equal(r.body.mode, 'recall');
  assert.equal(m.calls.recalled[0].q, '冷场');
  assert.equal(m.calls.recalled[0].opt.limit, 10);
  assert.equal(m.calls.recalled[0].opt.scope, 'shared');
  assert.equal(m.calls.recalled[0].opt.via, 'tool');
});

await okAsync('GET learn：不带 query 走 list（limit 20），mode=list', async () => {
  const m = mk({});
  const r = await m.call('GET', '/api/socialV2/learn', { query: 'key=home:1' });
  assert.equal(r.body.mode, 'list');
  assert.equal(m.calls.listed[0].opt.limit, 20);
  assert.equal(r.body.count, 1);
});

await okAsync('GET learn：不带 token 时会话范围闸不生效（控制台直连放行）', async () => {
  const r = await mk({ sessionAllowed: false }).call('GET', '/api/socialV2/learn', { query: 'key=q:2' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

await okAsync('GET learn：weight 保留两位、hitCount 转数字、evidence 缺省空串', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/learn', { query: 'key=home:1&query=x' });
  const it = r.body.items[0];
  assert.equal(it.weight, 0.67);
  assert.equal(it.hitCount, 3);
  assert.equal(it.evidence, 'ev');
  const r2 = await mk({}).call('GET', '/api/socialV2/learn', { query: 'key=home:1' });
  assert.equal(r2.body.items[0].evidence, '');
});

// ── self ───────────────────────────────────────
await okAsync('GET self/read：自我层关闭 → 403 未开启', async () => {
  const r = await mk({ cfg: { self: { enabled: false } } }).call('GET', '/api/self/read', { query: 'key=home:1' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /未开启/);
});

await okAsync('GET self/read：返回 anchor 与 sections（带 count/at）', async () => {
  const r = await mk({}).call('GET', '/api/self/read', { query: 'key=home:1' });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.anchor, '我是小吉');
  assert.deepEqual(r.body.sections[0].items, [{ text: 't1', count: 2, at: '2026-12-01' }]);
  assert.equal(r.body.sections[0].title, 'A');
});

await okAsync('POST self/edit：锚点段带 token → 403 锚点段你不能改（且不落盘）', async () => {
  const m = mk({ body: { key: 'home:1', section: 'anchor', text: '我是神' } });
  const r = await m.call('POST', '/api/self/edit', { headers: TOK });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /锚点/);
  assert.equal(m.calls.anchored.length, 0);
});

await okAsync('POST self/edit：锚点段不带 token → 走 setAnchor，reason=console', async () => {
  const m = mk({ body: { key: 'home:1', section: 'anchor', text: '我是小吉' } });
  const r = await m.call('POST', '/api/self/edit');
  assert.equal(r.status, 200);
  assert.equal(r.body.action, 'anchor');
  assert.equal(r.body.chars, 4);
  assert.equal(m.calls.anchored[0].opt.reason, 'console');
});

await okAsync('POST self/edit：普通段 → editSelf，reason 截 200、文本脱敏', async () => {
  const m = mk({ body: { key: 'home:1', section: 'a', text: 'tok_x 说的', reason: 'r'.repeat(300) } });
  const r = await m.call('POST', '/api/self/edit', { headers: TOK });
  assert.equal(r.status, 200);
  const p = m.calls.edited[0].payload;
  assert.equal(p.text, '[REDACTED] 说的');
  assert.equal(p.reason.length, 200);
  assert.equal(p.source, 'agent');
});

await okAsync('POST self/edit：editSelf 失败 → 400 + res.reason', async () => {
  const r = await mk({ editFails: true, body: { key: 'home:1', section: 'zz', text: 't' } }).call('POST', '/api/self/edit', { headers: TOK });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, '没有这一段');
});

// 2026-12-15 补：mode=remove（删自我层某一条）此前整段没被走到，覆盖率门禁判 97.29%。
await okAsync('POST self/edit：mode=remove → removeSelf，index 非整数归一成 null、reason 截 200', async () => {
  const m = mk({ body: { key: 'home:1', section: 'a', text: 'tok_x 旧话', mode: 'remove', index: '1', reason: 'r'.repeat(300) } });
  const r = await m.call('POST', '/api/self/edit', { headers: TOK });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.removed, 1);
  const p = m.calls.selfRemoved[0].payload;
  assert.equal(p.text, '[REDACTED] 旧话', '文本必须先脱敏再交给 removeSelf');
  assert.equal(p.index, null, 'index 不是整数时必须传 null，不能把字符串塞进去');
  assert.equal(p.reason.length, 200);
});

await okAsync('POST self/edit：mode=remove 失败 → 400 + reason', async () => {
  const r = await mk({ removeSelfFails: true, body: { key: 'home:1', section: 'a', text: 't', mode: 'remove' } }).call('POST', '/api/self/edit', { headers: TOK });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, '没有这一条');
});

// ── desire ─────────────────────────────────────
await okAsync('POST desire：带 token 反查不到 key → 403（不许回落 body.key）', async () => {
  const m = mk({ body: { key: 'home:1', want: 'w' } });
  const d2 = m;
  const r = await d2.call('POST', '/api/desire/request', { headers: { 'x-agent-token': 'unknown' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /agent token/);
});

await okAsync('POST desire：无 token 也无 key → 400', async () => {
  const r = await mk({ body: {} }).call('POST', '/api/desire/request');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /key/);
});

await okAsync('POST desire：欲望账本关闭 → 403 未开启', async () => {
  const r = await mk({ cfg: { self: { enabled: true }, desire: { enabled: false } }, body: { key: 'home:1', text: '想要' } }).call('POST', '/api/desire/request', { headers: TOK });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /未开启/);
});

await okAsync('POST desire：解析后 want 为空 → 400 想说什么不能为空', async () => {
  const r = await mk({ parsed: { want: '', why: '', cost: '' }, body: { key: 'home:1', text: '  ' } }).call('POST', '/api/desire/request', { headers: TOK });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /不能为空/);
});

await okAsync('POST desire：已 granted 的重复请求 → duplicate + 现有 lease，不再 ask', async () => {
  const m = mk({ desireStatus: 'granted', lease: { expiresAt: 999 }, body: { key: 'home:1', text: '想要' } });
  const r = await m.call('POST', '/api/desire/request', { headers: TOK });
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.lease.expiresAt, 999);
  assert.equal(m.calls.asked.length, 0);
  assert.equal(m.calls.requested.length, 0);
});

await okAsync('POST desire：新建 → askDesire + recordRequest，available 取最后 5 条', async () => {
  const m = mk({ body: { key: 'home:1', text: '想要一台新电脑' } });
  const r = await m.call('POST', '/api/desire/request', { headers: TOK });
  assert.equal(r.status, 200);
  assert.equal(m.calls.asked.length, 1);
  assert.equal(m.calls.requested.length, 1);
  assert.equal(m.calls.requested[0].payload.key, 'home:1');
  assert.deepEqual(r.body.available, [{ want: 'w1' }, { want: 'w2' }]);
  assert.equal(r.body.request.expiresAt, 123);
  assert.equal(r.body.desire.status, 'pending');
});

await okAsync('POST desire：带 token 时用反查到的 key 记账，不用 body.key', async () => {
  const m = mk({ tokenKey: 'group:9', body: { key: 'fake:1', text: '想要' } });
  await m.call('POST', '/api/desire/request', { headers: TOK });
  assert.equal(m.calls.requested[0].payload.key, 'group:9');
});

// ── learn 的删/改/静/容量 ───────────────────────
await okAsync('POST learn-forget：不存在 → 404', async () => {
  const r = await mk({ removeFails: true, body: { key: 'home:1', id: 'x' } }).call('POST', '/api/socialV2/learn-forget', { headers: TOK });
  assert.equal(r.status, 404);
});

await okAsync('POST learn-forget：id/scene 空白传 undefined', async () => {
  const m = mk({ body: { key: 'home:1', id: ' ', scene: '冷场' } });
  await m.call('POST', '/api/socialV2/learn-forget', { headers: TOK });
  assert.equal(m.calls.removed[0].sel.id, undefined);
  assert.equal(m.calls.removed[0].sel.scene, '冷场');
});

await okAsync('POST learn-revise：带 proposalId 且未显式 apply:false → mode=applied', async () => {
  const m = mk({ body: { key: 'home:1', proposalId: 'P1' } });
  const r = await m.call('POST', '/api/socialV2/learn-revise', { headers: TOK });
  assert.equal(r.body.mode, 'applied');
  assert.equal(m.calls.applied[0].p.proposalId, 'P1');
  assert.equal(m.calls.proposed.length, 0);
});

await okAsync('POST learn-revise：apply:false 时仍走开单', async () => {
  const m = mk({ body: { key: 'home:1', proposalId: 'P1', apply: false, id: 'x' } });
  const r = await m.call('POST', '/api/socialV2/learn-revise', { headers: TOK });
  assert.equal(r.body.mode, 'proposal');
  assert.equal(m.calls.proposed.length, 1);
});

await okAsync('POST learn-revise：开单只把「出现过的字段」放进 patch，且脱敏', async () => {
  const m = mk({ body: { key: 'home:1', id: 'x', scene: 'tok_q', tags: ['tok_r', 'b'] } });
  await m.call('POST', '/api/socialV2/learn-revise', { headers: TOK });
  const patch = m.calls.proposed[0].p.patch;
  assert.deepEqual(Object.keys(patch).sort(), ['scene', 'tags']);
  assert.equal(patch.scene, '[REDACTED]');
  assert.deepEqual(patch.tags, ['[REDACTED]', 'b']);
});

await okAsync('POST learn-quiet：noInject 缺省 true，显式 false 才关', async () => {
  const m = mk({ body: { key: 'home:1', id: 'x' } });
  await m.call('POST', '/api/socialV2/learn-quiet', { headers: TOK });
  assert.equal(m.calls.quieted[0].p.noInject, true);
  const m2 = mk({ body: { key: 'home:1', id: 'x', noInject: false } });
  await m2.call('POST', '/api/socialV2/learn-quiet', { headers: TOK });
  assert.equal(m2.calls.quieted[0].p.noInject, false);
});

await okAsync('POST learn-quiet：不存在 → 404', async () => {
  const r = await mk({ quietFails: true, body: { key: 'home:1', id: 'x' } }).call('POST', '/api/socialV2/learn-quiet', { headers: TOK });
  assert.equal(r.status, 404);
});

// 2026-12-15 补：reason 分支（带 reason 才走 clean），此前该箭头函数一次都没被调用。
await okAsync('POST learn-quiet：reason 会脱敏后再落账（token 不许原样进库）', async () => {
  const m = mk({ body: { key: 'home:1', id: 'x', reason: '别再用 tok_abc 这个套路' } });
  await m.call('POST', '/api/socialV2/learn-quiet', { headers: TOK });
  const p = m.calls.quieted[0].p;
  assert.equal(p.reason, '别再用 [REDACTED] 这个套路');
});

await okAsync('POST learn-capacity：不带 maxItems → mode=status（条数/上限/硬上限/floor）', async () => {
  const m = mk({ body: { key: 'home:1' } });
  const r = await m.call('POST', '/api/socialV2/learn-capacity', { headers: TOK });
  assert.equal(r.body.mode, 'status');
  assert.equal(r.body.items, 2);
  assert.equal(r.body.maxItems, 40);
  assert.equal(r.body.hardCap, 500);
  assert.equal(r.body.floor, 20);
  assert.equal(m.calls.capacity.length, 0);
});

await okAsync('POST learn-capacity：带 maxItems → setCapacity，note 脱敏', async () => {
  const m = mk({ body: { key: 'home:1', maxItems: 60, note: 'tok_n 想多记点' } });
  const r = await m.call('POST', '/api/socialV2/learn-capacity', { headers: TOK });
  assert.equal(r.status, 200);
  assert.equal(m.calls.capacity[0].maxItems, 60);
  assert.equal(m.calls.capacity[0].opt.note, '[REDACTED] 想多记点');
});

await okAsync('POST learn-capacity：超硬上限 → 400', async () => {
  const r = await mk({ capacityFails: true, body: { key: 'home:1', maxItems: 99999 } }).call('POST', '/api/socialV2/learn-capacity', { headers: TOK });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, '超过硬上限');
});

console.log(`\n${pass} passed`);