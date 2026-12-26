// 诊断 / 转发 / 控制台账本族（19 路由）行为测试。
// 2026-12-14 第三十五刀搬出 src/console-routes-diagnostics.js 时配套。
//
// 这族最容易在「搬出去」时丢掉的东西，按模块头注释的十条逐条验：
//   ① 四道闸的顺序与文案（400 先于 403）
//   ② /api/tokens/* 对 agent 一律 403；余额读不到是 ok:false 不是 0
//   ③ tool-log/clear 与 feedback-clear 只允许控制台；反馈写入走注入的 appendFeedbackEntry
//   ④ 限频表用注入的共享 Map（不是模块内自建）
//   ⑤ record-sent 恒 403
//   ⑥ message-detail 的 textTruncated 与 forward 字段
//   ⑦ forward-message 的三来源可见性 + 1000 条封顶
//   ⑧ forward-media 空列表是 200
//   ⑨ group-members 的 closed-agent 白名单 + WS→HTTP 兜底 + 格式异常 502
//   ⑩ active-members 的聚合与排序
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDiagnosticsRoutes } from '../src/console-routes/console-routes-diagnostics.js';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const TOK = 'x-agent-token';
const TOOL_LOG = path.join(os.tmpdir(), 'qb-diag-tool-calls.jsonl');

function mk(over = {}) {
  const calls = {
    send: [], logged: [], activities: [], appendedFb: [], written: [], resolved: [],
    raw: [], req: [], http: [], formatted: [], reset: 0,
  };
  const feedbackTimes = new Map();
  const seenForwardIds = new Map();
  const d = {
    sendJson: (b, st) => calls.send.push({ body: JSON.parse(JSON.stringify(b ?? null)), status: st ?? 200 }),
    readBody: async () => over.body ?? {},
    log: (...a) => calls.logged.push(a.join(' ')),
    getCfg: () => over.cfg ?? { socialV2: {} },
    getCurrentMode: () => over.mode ?? 'reserved2',
    agentTokenOk: (k, t) => t === 'good',
    v2SessionAllowed: () => over.sessionAllowed !== false,
    v2ToolEnabled: (n) => !(over.tools && over.tools[n] === false),
    modeAllowed: () => over.modeAllowed !== false,
    allowed: () => over.allowed !== false,
    getFeedbackTimes: () => feedbackTimes,
    readToolLog: (limit) => { calls.toolLog = { limit }; return over.toolLog ?? []; },
    readFeedbackEntries: () => over.feedback ?? [],
    appendFeedbackEntry: (e) => calls.appendedFb.push(e),
    toolLogFile: TOOL_LOG,
    feedbackFile: 'D:/tmp/feedback.json',
    atomicWriteJson: (f, v) => calls.written.push({ f, v }),
    appendActivity: (t) => calls.activities.push(t),
    truncateText: (s, n) => { calls.truncated = { s, n }; return String(s).slice(0, n); },
    getSocialV2State: () => over.state ?? { recentMessages: [], unread: [], readThroughSeq: 7 },
    readThroughSeqV2: (st) => st.readThroughSeq ?? 0,
    resolveReplyInfo: async (...a) => { calls.resolved.push(a); return over.replyInfo ?? null; },
    formatForwardResponse: (data, opt) => { calls.formatted.push({ data, opt: opt ?? null }); return over.forward ?? { messages: [] }; },
    botRaw: async (action, params) => { calls.raw.push({ action, params }); return over.rawData ?? { messages: [] }; },
    botRequest: async (action, params) => {
      calls.req.push({ action, params });
      if (over.reqFails) throw new Error('ws down');
      return over.reqData ?? [];
    },
    onebotHttpAction: async (action, params) => { calls.http.push({ action, params }); return over.httpData ?? []; },
    seenForwardIds,
    fetchMediaData: async (media) => { calls.media = media; return over.images ?? ['img']; },
    tokenLedger: {
      summary: (o) => { calls.summary = o; return { total: 1 }; },
      stats: () => ({ ledger: 1 }),
      series: (o) => ({ series: o }),
      conversation: (k, o) => { calls.conv = { k, o }; return over.turns ?? null; },
      recent: (n) => { calls.recent = n; return [{ entry: n }]; },
      reset: () => { calls.reset += 1; },
    },
    priceTable: { symbol: '¥' },
    readAccountState: () => over.account ?? { ok: false, error: '账本文件不存在' },
    balanceGuardReader: over.balanceReader,
  };
  const routes = createDiagnosticsRoutes(d);
  const call = async (method, p, { headers = {}, query = '' } = {}) => {
    const fn = routes[`${method} ${p}`];
    if (!fn) throw new Error(`路由不存在：${method} ${p}`);
    await fn({ req: { method, headers }, url: new URL(`http://x${p}${query ? `?${query}` : ''}`) });
    return calls.send[calls.send.length - 1];
  };
  return { calls, routes, call, seenForwardIds, feedbackTimes };
}

// ── check-send ─────────────────────────────────
await ok('check-send：缺参 → 400', async () => {
  const r = await mk({ body: { key: 'home:1' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 400);
});

await ok('check-send：token 错 → 403 agent token', async () => {
  const r = await mk({ body: { key: 'home:1', tool: 'reply', token: 'bad' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /agent token/);
});

await ok('check-send：会话不在范围 → 403', async () => {
  const r = await mk({ body: { key: 'q:2', tool: 'reply', token: 'good' }, sessionAllowed: false }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /允许范围/);
});

await ok('check-send：tool 非法 → 400（在闸之后判）', async () => {
  const r = await mk({ body: { key: 'home:1', tool: 'nope', token: 'good' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /sendGroup/);
});

await ok('check-send：工具关 → 403 且提示具体工具名', async () => {
  const r = await mk({ body: { key: 'home:1', tool: 'sendPrivate', token: 'good' }, tools: { sendPrivate: false } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /qq_send_private_message/);
});

await ok('check-send：全通过 → 200 回显 key/tool', async () => {
  const r = await mk({ body: { key: 'home:1', tool: 'sendGroup', token: 'good' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 200);
  assert.equal(r.body.tool, 'sendGroup');
});

// ── /api/tokens/* ──────────────────────────────
await ok('tokens/summary：带 agent token → 403（控制台专用）', async () => {
  const r = await mk({}).call('GET', '/api/tokens/summary', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /控制台/);
});

await ok('tokens/summary：limit 夹 1..500，附 ledger 统计', async () => {
  const m = mk({});
  const r = await m.call('GET', '/api/tokens/summary', { query: 'limit=9999' });
  assert.equal(m.calls.summary.limit, 500);
  assert.deepEqual(r.body.ledger, { ledger: 1 });
});

await ok('tokens/series：hours 上限 90 天、buckets 夹 6..120', async () => {
  const r = await mk({}).call('GET', '/api/tokens/series', { query: 'hours=99999&buckets=1' });
  assert.equal(r.body.series.hours, 24 * 90);
  assert.equal(r.body.series.maxBuckets, 6);
});

await ok('tokens/turns：找不到会话 → 404', async () => {
  const r = await mk({ turns: null }).call('GET', '/api/tokens/turns', { query: 'key=home:1' });
  assert.equal(r.status, 404);
});

await ok('tokens/recent：带价格符号', async () => {
  const r = await mk({}).call('GET', '/api/tokens/recent', { query: 'limit=3' });
  assert.equal(r.body.symbol, '¥');
  assert.deepEqual(r.body.entries, [{ entry: 3 }]);
});

await ok('tokens/reset：调账本 reset 并记日志', async () => {
  const m = mk({});
  const r = await m.call('POST', '/api/tokens/reset');
  assert.equal(m.calls.reset, 1);
  assert.equal(r.body.ok, true);
  assert.ok(m.calls.logged.some((s) => s.includes('已重置')));
});

await ok('tokens/balance：注入读取器优先，读不到是 ok:false 不是 0', async () => {
  const r = await mk({ balanceReader: () => ({ ok: false, error: 'x' }) }).call('GET', '/api/tokens/balance');
  assert.equal(r.body.ok, false);
  assert.equal(r.body.balanceYuan, undefined);
});

await ok('tokens/balance：无读取器时退回 readAccountState', async () => {
  const r = await mk({ account: { ok: true, balanceYuan: 12.5 } }).call('GET', '/api/tokens/balance');
  assert.equal(r.body.ok, true);
  assert.equal(r.body.balanceYuan, 12.5);
});

await ok('tokens/balance：读取器抛错 → 500 带原因', async () => {
  const r = await mk({ balanceReader: () => { throw new Error('boom'); } }).call('GET', '/api/tokens/balance');
  assert.equal(r.status, 500);
  assert.match(r.body.error, /boom/);
});

// ── tool-log ───────────────────────────────────
await ok('tool-log：limit 夹 1..500（-5 → 1；0 走 || 兜底 200，与原实现一致）', async () => {
  const m = mk({});
  await m.call('GET', '/api/socialV2/tool-log', { query: 'limit=-5' });
  assert.equal(m.calls.toolLog.limit, 1);
  const m0 = mk({});
  await m0.call('GET', '/api/socialV2/tool-log', { query: 'limit=0' });
  assert.equal(m0.calls.toolLog.limit, 200);
});

await ok('tool-log/clear：带 token → 403 且文件未被清', async () => {
  fs.writeFileSync(TOOL_LOG, 'keep\n', 'utf8');
  const r = await mk({}).call('POST', '/api/socialV2/tool-log/clear', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 403);
  assert.equal(fs.readFileSync(TOOL_LOG, 'utf8'), 'keep\n');
});

await ok('tool-log/clear：控制台调用 → 真清空文件', async () => {
  fs.writeFileSync(TOOL_LOG, 'a\nb\n', 'utf8');
  const r = await mk({}).call('POST', '/api/socialV2/tool-log/clear');
  assert.equal(r.body.ok, true);
  assert.equal(fs.readFileSync(TOOL_LOG, 'utf8'), '');
});

// ── feedback ───────────────────────────────────
await ok('feedback：GET 透出 entries', async () => {
  const r = await mk({ feedback: [{ id: '1' }] }).call('GET', '/api/socialV2/feedback');
  assert.equal(r.body.entries.length, 1);
});

await ok('feedback-clear：带 token → 403；控制台 → 写空数组', async () => {
  const r1 = await mk({}).call('POST', '/api/socialV2/feedback-clear', { headers: { [TOK]: 'good' } });
  assert.equal(r1.status, 403);
  const m = mk({});
  await m.call('POST', '/api/socialV2/feedback-clear');
  assert.deepEqual(m.calls.written[0].v, []);
});

await ok('feedback：缺 message → 400', async () => {
  const r = await mk({ body: { key: 'home:1' } }).call('POST', '/api/socialV2/feedback');
  assert.equal(r.status, 400);
});

await ok('feedback：level 非法降级 info；message 过 truncateText 按配置长度', async () => {
  const m = mk({ body: { key: 'home:1', level: 'fatal', message: 'x'.repeat(50) }, cfg: { socialV2: { feedback: { maxLength: 10 } } } });
  const r = await m.call('POST', '/api/socialV2/feedback');
  assert.equal(r.body.level, 'info');
  assert.equal(m.calls.truncated.n, 10);
  assert.equal(r.body.message.length, 10);
  assert.equal(m.calls.appendedFb[0].message.length, 10);
});

await ok('feedback：写入后 appendActivity 带 key 与 level', async () => {
  const m = mk({ body: { key: 'home:1', message: 'hi' } });
  await m.call('POST', '/api/socialV2/feedback');
  assert.match(m.calls.activities[0], /home:1/);
  assert.match(m.calls.activities[0], /info/);
});

await ok('feedback：限频用共享 Map —— 第 6 次 429，且计数跨调用累积', async () => {
  const m = mk({ body: { key: 'home:1', message: 'hi' } });
  for (let i = 0; i < 5; i += 1) {
    const r = await m.call('POST', '/api/socialV2/feedback');
    assert.equal(r.status, 200, `第 ${i + 1} 次应放行`);
  }
  const r6 = await m.call('POST', '/api/socialV2/feedback');
  assert.equal(r6.status, 429);
  assert.equal(m.feedbackTimes.get('home:1').length, 5, '被拒的一次不应计入窗口');
});

await ok('feedback：错误级 + notifyOwnerOnError 只记日志，不改变返回', async () => {
  const m = mk({ body: { key: 'home:1', level: 'error', message: 'bad' }, cfg: { socialV2: { feedback: { notifyOwnerOnError: true } }, ownerQQ: '10001' } });
  const r = await m.call('POST', '/api/socialV2/feedback');
  assert.equal(r.body.level, 'error');
  assert.ok(m.calls.logged.some((s) => s.includes('10001')));
});

// ── my-recent / record-sent ────────────────────
await ok('my-recent：只回 isSelf 的消息，并带 readThroughSeq', async () => {
  const state = { recentMessages: [{ isSelf: true, seq: 1 }, { isSelf: false, seq: 2 }, { isSelf: true, seq: 3 }], unread: [], readThroughSeq: 42 };
  const r = await mk({ state }).call('GET', '/api/socialV2/my-recent', { query: 'key=home:1' });
  assert.deepEqual(r.body.messages.map((m) => m.seq), [1, 3]);
  assert.equal(r.body.readThroughSeq, 42);
});

await ok('my-recent：limit 夹 1..50（-5 → 1）', async () => {
  const state = { recentMessages: Array.from({ length: 60 }, (_, i) => ({ isSelf: true, seq: i })), unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/my-recent', { query: 'key=home:1&limit=-5' });
  assert.equal(r.body.messages.length, 1);
});

await ok('record-sent：无论带不带 token 都 403（内部接口）', async () => {
  const a = await mk({}).call('POST', '/api/socialV2/record-sent');
  const b = await mk({}).call('POST', '/api/socialV2/record-sent', { headers: { [TOK]: 'good' } });
  assert.equal(a.status, 403);
  assert.equal(b.status, 403);
});

// ── message-detail ─────────────────────────────
await ok('message-detail：key 格式非法 → 400', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/message-detail', { query: 'key=bad&messageId=1' });
  assert.equal(r.status, 400);
});

await ok('message-detail：本地 seq 命中且有真实 id → 用本地，不再走 OneBot', async () => {
  const state = { recentMessages: [{ seq: 5, messageId: '999', sender: 'A', text: 'hi', userId: '1' }], unread: [], readThroughSeq: 0 };
  const m = mk({ state });
  const r = await m.call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=5' });
  assert.equal(m.calls.resolved.length, 0);
  assert.equal(r.body.info.messageId, '999');
  assert.equal(r.body.info.textTruncated, false);
});

await ok('message-detail：本地无记录 → 走 resolveReplyInfo；200 字符记为截断并补 forward 字段', async () => {
  // 本地这条 seq 命中但**没有**真实 messageId，才会去问 OneBot（有真实 id 时本地优先）。
  const state = { recentMessages: [{ seq: 6, messageId: null, text: 'x'.repeat(200), forwardIds: ['f1'], hasForward: true }], unread: [], readThroughSeq: 0 };
  const m = mk({ state, replyInfo: { sender: 'B', text: 'x'.repeat(200) } });
  const r = await m.call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=6' });
  assert.equal(m.calls.resolved.length, 1);
  assert.equal(r.body.info.textTruncated, true);
  assert.deepEqual(r.body.info.forwardIds, ['f1']);
  assert.equal(r.body.info.hasForward, true);
});

// ── forward-message ────────────────────────────
await ok('forward-message：非 reserved2 模式 → 403（先于 token 判定）', async () => {
  const r = await mk({ mode: 'closed-agent' }).call('GET', '/api/socialV2/forward-message', { query: 'key=group:1&id=x' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /reserved2/);
});

await ok('forward-message：reserved2 但没 token → 403', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/forward-message', { query: 'key=group:1&id=x' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /必须携带/);
});

await ok('forward-message：id 不在三种可见来源 → 404', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/forward-message', { query: 'key=group:1&id=zzz', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 404);
  assert.match(r.body.error, /不在当前会话可见范围/);
});

await ok('forward-message：未读里出现过即可读，并把嵌套 id 登记进共享 Map', async () => {
  const state = { recentMessages: [], unread: [{ forwardIds: ['f1'] }], readThroughSeq: 0 };
  const m = mk({ state, forward: { messages: [{ nestedForwardIds: ['n1', 'n2'] }] }, rawData: { messages: [] } });
  const r = await m.call('GET', '/api/socialV2/forward-message', { query: 'key=group:1&id=f1', headers: { [TOK]: 'good' } });
  assert.equal(r.body.ok, true);
  const set = m.seenForwardIds.get('group:1');
  assert.ok(set && set.size >= 2, `嵌套 id 应登记进共享 Map，实际 ${set ? JSON.stringify([...set]) : 'undefined'}`);
});

await ok('forward-message：botRaw 抛错 → 500 且日志带 key/id', async () => {
  const state = { recentMessages: [{ forwardIds: ['f9'] }], unread: [], readThroughSeq: 0 };
  const calls = { send: [], logged: [] };
  const routes = createDiagnosticsRoutes({
    sendJson: (b, st) => calls.send.push({ body: b, status: st ?? 200 }),
    log: (...a) => calls.logged.push(a.join(' ')),
    getCfg: () => ({ socialV2: {} }),
    getCurrentMode: () => 'reserved2',
    agentTokenOk: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    modeAllowed: () => true,
    getFeedbackTimes: () => new Map(),
    seenForwardIds: new Map(),
    getSocialV2State: () => state,
    botRaw: async () => { throw new Error('boom'); },
  });
  await routes['GET /api/socialV2/forward-message']({
    req: { method: 'GET', headers: { [TOK]: 'good' } },
    url: new URL('http://x/api/socialV2/forward-message?key=group:1&id=f9'),
  });
  const last = calls.send[calls.send.length - 1];
  assert.equal(last.status, 500);
  assert.match(last.body.error, /合并转发查询失败/);
  assert.ok(calls.logged.some((s) => s.includes('f9')));
});

// ── forward-media ──────────────────────────────
await ok('forward-media：空 media → 200 空数组（不是 400）', async () => {
  const r = await mk({ body: { key: 'group:1', media: [] } }).call('POST', '/api/socialV2/forward-media');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.images, []);
});

await ok('forward-media：非 reserved2 → 403', async () => {
  const r = await mk({ mode: 'open', body: { key: 'group:1', media: [{ url: 'u' }] } }).call('POST', '/api/socialV2/forward-media');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /reserved2/);
});

await ok('forward-media：正常取流并透传 images', async () => {
  const m = mk({ body: { key: 'group:1', media: [{ url: 'u' }] }, images: ['a', 'b'] });
  const r = await m.call('POST', '/api/socialV2/forward-media');
  assert.deepEqual(r.body.images, ['a', 'b']);
  assert.equal(m.calls.media.length, 1);
});

// ── active-members ─────────────────────────────
await ok('active-members：排除自己，按条数降序、同数按最近时间', async () => {
  const state = {
    recentMessages: [
      { isSelf: true, sender: 'me', userId: '0', time: 99 },
      { sender: 'A', userId: '1', time: 10 },
      { sender: 'B', userId: '2', time: 30 },
      { sender: 'B', userId: '2', time: 20 },
      { sender: 'A', userId: '1', time: 40 },
    ],
    unread: [], readThroughSeq: 0,
  };
  const r = await mk({ state }).call('GET', '/api/socialV2/active-members', { query: 'key=home:1' });
  assert.deepEqual(r.body.members.map((m) => m.sender), ['A', 'B']);
  assert.equal(r.body.members[0].count, 2);
  assert.equal(r.body.members[0].lastTime, 40);
});

await ok('active-members：limit 夹 1..20（-5 → 1）', async () => {
  const state = { recentMessages: [{ sender: 'A', userId: '1', time: 1 }, { sender: 'B', userId: '2', time: 2 }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/active-members', { query: 'key=home:1&limit=-5' });
  assert.equal(r.body.members.length, 1);
});

// ── group-members ──────────────────────────────
await ok('group-members：非 group 前缀 → 400', async () => {
  const r = await mk({}).call('GET', '/api/socialV2/group-members', { query: 'key=private:1' });
  assert.equal(r.status, 400);
});

await ok('group-members：closed-agent 走白名单（不是 v2SessionAllowed），白名单拒 → 403', async () => {
  const r = await mk({ mode: 'closed-agent', allowed: false }).call('GET', '/api/socialV2/group-members', { query: 'key=group:9' });
  assert.equal(r.status, 403);
});

await ok('group-members：closed-agent 白名单放行 → 200（私聊里看群成员不该回归）', async () => {
  const m = mk({ mode: 'closed-agent', allowed: true, reqData: [{ user_id: 1, nickname: 'A' }] });
  const r = await m.call('GET', '/api/socialV2/group-members', { query: 'key=group:9' });
  assert.equal(r.status, 200);
  assert.equal(m.calls.req[0].params.group_id, 9);
});

await ok('group-members：WS 挂了走 HTTP 兜底，仍能返回', async () => {
  const m = mk({ reqFails: true, httpData: { data: [{ user_id: 2, nickname: 'B' }] } });
  const r = await m.call('GET', '/api/socialV2/group-members', { query: 'key=group:9' });
  assert.equal(r.status, 200);
  assert.equal(m.calls.http.length, 1);
  assert.equal(r.body.members[0].userId, '2');
});

await ok('group-members：网关返回格式异常 → 502（不是空列表）', async () => {
  const r = await mk({ reqData: { weird: true } }).call('GET', '/api/socialV2/group-members', { query: 'key=group:9' });
  assert.equal(r.status, 502);
});

await ok('group-members：昵称/名片截 40 字，truncated 标记整体截断', async () => {
  const m = mk({ reqData: [{ user_id: 3, nickname: 'n'.repeat(60), card: 'c'.repeat(60) }, { user_id: 4 }] });
  const r = await m.call('GET', '/api/socialV2/group-members', { query: 'key=group:9&limit=1' });
  assert.equal(r.body.members.length, 1);
  assert.equal(r.body.members[0].nickname.length, 40);
  assert.equal(r.body.truncated, true);
  assert.equal(r.body.count, 2);
});

// ── 变异补杀：单缺参 × 3、工具闸放行侧、owner 通知的负例 ──────────
await ok('check-send：只缺 key（有 tool/token）→ 400', async () => {
  const r = await mk({ body: { tool: 'reply', token: 'good' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 400);
});

await ok('check-send：只缺 tool（有 key/token）→ 400', async () => {
  const r = await mk({ body: { key: 'home:1', token: 'good' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 400);
});

await ok('check-send：只缺 token（有 key/tool）→ 400 不是 403', async () => {
  const r = await mk({ body: { key: 'home:1', tool: 'reply' } }).call('POST', '/api/socialV2/check-send');
  assert.equal(r.status, 400);
});

await ok('feedback：带 token 且三闸全过 → 200（工具闸是 && 不是 ||）', async () => {
  const r = await mk({ body: { key: 'home:1', message: 'hi' } }).call('POST', '/api/socialV2/feedback', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
});

await ok('feedback：notifyOwnerOnError 未开时错误级反馈不触发 owner 通知', async () => {
  const m = mk({ body: { key: 'home:1', level: 'error', message: 'bad' }, cfg: { ownerQQ: '10001' } });
  await m.call('POST', '/api/socialV2/feedback');
  assert.ok(!m.calls.logged.some((s) => s.includes('10001')), '未开开关不该出现 owner 通知日志');
});

await ok('my-recent：带 token 且三闸全过 → 200（会话闸是 && 不是 ||）', async () => {
  const state = { recentMessages: [{ isSelf: true, seq: 1 }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/my-recent', { query: 'key=home:1', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

await ok('message-detail：带 token 且三闸全过 → 200（会话闸是 && 不是 ||）', async () => {
  const state = { recentMessages: [{ seq: 5, messageId: '999', sender: 'A', text: 'hi' }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=5', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.info.messageId, '999');
});

await ok('message-detail：text 为空时回落到 plain（|| 不是 &&）', async () => {
  const state = { recentMessages: [{ seq: 5, messageId: '999', sender: 'A', text: '', plain: 'PLAIN' }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=5' });
  assert.equal(r.body.info.text, 'PLAIN');
});

await ok('forward-message：recent 里有不带 forwardIds 的消息也不该崩（可见性判定是 &&）', async () => {
  const state = { recentMessages: [{ seq: 1 }], unread: [{ forwardIds: ['f2'] }], readThroughSeq: 0 };
  const r = await mk({ state, forward: { messages: [] } }).call('GET', '/api/socialV2/forward-message', { query: 'key=group:1&id=f2', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
});

await ok('forward-message：某条消息没有 nestedForwardIds 时遍历不崩（|| 不是 &&）', async () => {
  const state = { recentMessages: [{ forwardIds: ['f3'] }], unread: [], readThroughSeq: 0 };
  const m = mk({ state, forward: { messages: [{}, { nestedForwardIds: ['n9'] }] }, rawData: { messages: [] } });
  const r = await m.call('GET', '/api/socialV2/forward-message', { query: 'key=group:1&id=f3', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.ok(m.seenForwardIds.get('group:1')?.has('n9'));
});

await ok('message-detail：text 与 plain 都没有时给空串，不是字符串 "undefined"（|| 不是 &&）', async () => {
  const state = { recentMessages: [{ seq: 5, messageId: '999', sender: 'A' }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=5' });
  assert.equal(r.body.info.text, '');
});

await ok('active-members：带 token 且三闸全过 → 200（会话闸是 && 不是 ||）', async () => {
  const state = { recentMessages: [{ sender: 'A', userId: '1', time: 1 }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state }).call('GET', '/api/socialV2/active-members', { query: 'key=home:1', headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
});

await ok('active-members：两个都没 uid 的人不能被合并成一个（聚合键是 || 不是 &&）', async () => {
  const state = {
    recentMessages: [
      { sender: 'A', userId: '', time: 1 },
      { sender: 'B', userId: '', time: 2 },
    ],
    unread: [], readThroughSeq: 0,
  };
  const r = await mk({ state }).call('GET', '/api/socialV2/active-members', { query: 'key=home:1' });
  assert.equal(r.body.members.length, 2);
  assert.deepEqual(r.body.members.map((m) => m.sender).sort(), ['A', 'B']);
});

await ok('forward-media：带 token 且三闸全过 → 200（会话闸是 && 不是 ||）', async () => {
  const m = mk({ body: { key: 'group:1', media: [{ url: 'u' }] }, images: ['a'] });
  const r = await m.call('POST', '/api/socialV2/forward-media', { headers: { [TOK]: 'good' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.images, ['a']);
});

await ok('message-detail：无真实 id 且 OneBot 也查不到 → 回落本地 text/plain（|| 不是 &&）', async () => {
  // 这条走的是 else 分支里的兜底（`if (!info && found)`），与「本地优先」分支是两处相同表达式，
  // 必须各自有用例覆盖 —— 只测一处时另一处的变异体会存活（251 行就是这么漏的）。
  const state = { recentMessages: [{ seq: 6, messageId: null, sender: 'A', text: '', plain: 'P2' }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state, replyInfo: null }).call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=6' });
  assert.equal(r.body.info.text, 'P2');
  assert.equal(r.body.info.messageId, null);
});

await ok('message-detail：无真实 id 且本地无正文 → 空串不是 "undefined"', async () => {
  const state = { recentMessages: [{ seq: 7, messageId: null, sender: 'A' }], unread: [], readThroughSeq: 0 };
  const r = await mk({ state, replyInfo: null }).call('GET', '/api/socialV2/message-detail', { query: 'key=group:1&messageId=7' });
  assert.equal(r.body.info.text, '');
});

console.log(`\n${pass} passed`);