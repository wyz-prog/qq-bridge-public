// 2026-12-09 A/B/C/D 私聊「已读不回」修复的回归用例。
// 全部跑真实 bridge 源码 + 隔离文件 + fixture 对端，不连生产进程：
//   B：私聊未回先标读 → 拒绝；allowSilent 或真回过话 → 放行。
//   A：回合零发送且已读被吞 / 忙标记僵尸 → 退回未读并重投一次；有真在途不打断。
//   C：消息类唤醒原因折叠成一条（定时器类不合并）。
//   D：/api/status 暴露 pendingWakeStats / 最长等待 / 每会话最老未读年龄。
import assert from 'node:assert/strict';
import http from 'node:http';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const KEY = 'private:123';
let failures = 0;
let tests = 0;

async function withHarness(run) {
  const h = await bridgeHarness({ config: { socialV2: {
    wake: { preSleepWaitEnabled: false, privateTurnWatchdogMs: 60000 },
    wait: { minMs: 100, maxMs: 2000, minQuietAfterNewMs: 0 },
    proactive: { enabled: false },
    sticker: { enabled: false },
  } } });
  h.setMode('reserved2');
  const st = h.getSocialV2State(KEY);
  const server = h.startConsoleServer();
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const request = (route, { body, token = st.agentToken, key = KEY, admin = false } = {}) => new Promise((resolve, reject) => {
    const headers = { 'x-console-token': 'fixture-console-token' };
    if (!admin) headers['x-agent-token'] = token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port,
      path: `${route.startsWith('/') ? route : `/api/socialV2/${route}`}?key=${encodeURIComponent(key)}`,
      method: body === undefined ? 'GET' : 'POST', headers,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('fixture HTTP request timed out')));
    req.end(body === undefined ? undefined : JSON.stringify({ key, ...body }));
  });
  const append = (text) => {
    h.appendSocialV2Message(KEY, 'fixture-person', text, text, false, false, `fixture-${st.lastUnreadSeq + 1}`, [], '789', []);
    return st.lastUnreadSeq;
  };
  try { await run({ h, st, request, append }); }
  finally {
    if (st.pendingWakeTimer) { clearTimeout(st.pendingWakeTimer); st.pendingWakeTimer = null; }
    await new Promise((resolve) => server.close(resolve));
    await h.close();
  }
}

async function test(name, run) {
  tests++;
  try { await withHarness(run); console.log('PASS', name); }
  catch (error) { failures++; console.error('FAIL', name, error.stack); }
}

await test('B：私聊未回先标读被拒，allowSilent 才放行', async ({ st, request, append }) => {
  append('在吗');
  st.wakeTurn = { at: Date.now(), reason: 'private', hadUnread: true, sent: 0, incoming: 0 };
  const read = await request('unread');
  const throughSeq = read.data.readThroughSeq;
  const blocked = await request('mark-read', { body: { throughSeq } });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.needReply, true);
  assert.equal(st.unread.length, 1, '被拒后未读必须保留');
  const allowed = await request('mark-read', { body: { throughSeq, allowSilent: true } });
  assert.equal(allowed.status, 200);
  assert.equal(st.unread.length, 0);
  assert.equal(st.wakeTurn?.silentAllowed, true);
});

await test('B：已经回过话（lastAiReplyAt 晚于消息）时标读正常', async ({ st, request, append }) => {
  append('晚安');
  const read = await request('unread');
  const throughSeq = read.data.readThroughSeq;
  // 模拟「她先发了一条」：本轮已开口 + lastAiReplyAt 晚于消息到达时间。
  st.wakeTurn = { at: Date.now() - 1000, reason: 'private', hadUnread: true, sent: 1, incoming: 0 };
  st.lastAiReplyAt = Date.now() + 1000;
  const marked = await request('mark-read', { body: { throughSeq } });
  assert.equal(marked.status, 200);
  assert.equal(marked.data.markedCount, 1);
});

function setupSwallowed(st, append) {
  append('被吞掉的一条');
  const msg = { ...st.unread[0] };
  const turnAt = Date.now() - 10 * 60_000;
  st.wakeTurn = { at: turnAt, reason: 'private', hadUnread: true, sent: 0, incoming: 0 };
  // 快照拍在 mark_read 之前（水位 0），之后水位被推到 1 → 典型「先标读、零发送」。
  st.readSnapshot = { at: turnAt, lastReadThroughSeq: 0, lastUnreadSeq: msg.seq, unread: [msg] };
  st.lastReadThroughSeq = msg.seq;
  st.unread = [];
  return turnAt;
}

await test('A：已读被吞 → 退回未读并重投一次', async ({ h, st, append }) => {
  const turnAt = setupSwallowed(st, append);
  h.privateTurnWatchdog.set(KEY, { turnAt, since: Date.now() - 120000, lastFireAt: 0, strikes: 0 });
  h.privateTurnWatchdogTick();
  assert.equal(st.unread.length, 1, '应该退回未读');
  assert.equal(st.lastReadThroughSeq, 0, '读水位应该回滚');
  assert.equal(st.pendingWakeReason, 'privateWatchdog', '应该重投一次');
  assert.ok(st.pendingWakeTimer, '应该挂上计划唤醒');
});

await test('A：有真实在途（prompt 正在跑）时不打断', async ({ h, st, append }) => {
  const turnAt = setupSwallowed(st, append);
  h.promptQueues.set(KEY, { running: true, queue: [] });
  h.privateTurnWatchdog.set(KEY, { turnAt, since: Date.now() - 120000, lastFireAt: 0, strikes: 0 });
  h.privateTurnWatchdogTick();
  h.promptQueues.delete(KEY);
  assert.equal(st.unread.length, 0, '在途时不改状态');
  assert.equal(st.pendingWakeReason, undefined);
});

await test('A：本轮已经开过口 / 显式静默时不重投', async ({ h, st, append }) => {
  const turnAt = setupSwallowed(st, append);
  st.wakeTurn.sent = 1;
  h.privateTurnWatchdog.set(KEY, { turnAt, since: Date.now() - 120000, lastFireAt: 0, strikes: 0 });
  h.privateTurnWatchdogTick();
  assert.equal(st.unread.length, 0);
  assert.equal(st.pendingWakeReason, undefined);

  const turnAt2 = setupSwallowed(st, append);
  st.wakeTurn.silentAllowed = true;
  h.privateTurnWatchdog.set(KEY, { turnAt: turnAt2, since: Date.now() - 120000, lastFireAt: 0, strikes: 0 });
  h.privateTurnWatchdogTick();
  assert.equal(st.unread.length, 0);
  assert.equal(st.pendingWakeReason, undefined);
});

await test('C：消息类唤醒原因折叠成一条，定时器类不合并', async ({ h, st }) => {
  h.enqueuePendingWakeReasonV2(st, 'anyMessage', 3);
  const firstAt = st.pendingWakeReasons[0].firstAt;
  h.enqueuePendingWakeReasonV2(st, 'question', 4);
  h.enqueuePendingWakeReasonV2(st, 'atMention', 5);
  assert.equal(st.pendingWakeReasons.length, 1, '消息类必须只有一条');
  const merged = st.pendingWakeReasons[0];
  assert.equal(merged.merged, true);
  assert.equal(merged.reason, 'atMention', '主因取优先级最高');
  assert.equal(Array.from(merged.reasons).join(','), 'atMention,question,anyMessage');
  assert.equal(merged.seq, 5);
  assert.equal(merged.firstAt, firstAt, 'firstAt 不能被后续消息刷新');
  h.enqueuePendingWakeReasonV2(st, 'timeout', 5);
  assert.equal(st.pendingWakeReasons.length, 2, '定时器类单独保留');
  assert.equal(h.pendingWakeStats.merged >= 2, true);
});

await test('D：/api/status 暴露暂存计数、最长等待与最老未读年龄', async ({ h, st, request, append }) => {
  append('压着的一条');
  h.enqueuePendingWakeReasonV2(st, 'private', st.lastUnreadSeq);
  const status = await request('/api/status', { admin: true });
  assert.equal(status.status, 200);
  assert.equal(typeof status.data.pendingWakeStats, 'object');
  assert.equal(typeof status.data.pendingWakeLongestWaitMs, 'number');
  // steer 观测：未触发时也应有结构（captured/messages/lastAt/lastKey）。
  assert.equal(typeof status.data.steer, 'object');
  assert.equal(status.data.steer.captured, 0);
  assert.equal(status.data.steer.messages, 0);
  const row = status.data.pendingWakes.find((item) => item.key === KEY);
  assert.ok(row, '应该列出有积压的会话');
  assert.equal(row.queued, 1);
  assert.equal(typeof row.oldestUnreadAgeMs, 'number');
  assert.equal(row.unreadCount, 1);
});

console.log(`\n${tests - failures}/${tests} passed`);
if (failures) process.exitCode = 1;
