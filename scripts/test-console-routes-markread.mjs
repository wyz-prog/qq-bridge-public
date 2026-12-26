#!/usr/bin/env node
// test-console-routes-markread：钉住 mark-read 这条写端点（第六刀）。
// 它一条请求同时动五样东西，且在它前面挂着三道闸；这里每条断言都对着一种「静默坏掉」：
//   · 私聊没回就标读 → 未读被清空、积压巡检再也看不见 → 人端「已读不回」且不自愈
//   · 沉睡前观察闸被绕过 → 聊两句又去潜水
//   · 醒来一句没说就收尾 → 一整轮上下文白花钱
//   · infinite/sleepUntil 兜底写反 → 无定时器无触发条件的静默态
//   · replyReceipt 不落 → DSH 恢复补投整轮重放
import assert from 'node:assert/strict';
import { createMarkReadRoute } from '../src/console-routes/console-routes-social-markread.js';

let pass = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const req = (token) => ({ headers: token ? { 'x-agent-token': token } : {} });

const makeRoute = (over = {}) => {
  const calls = { send: [], ack: [], save: 0, ensure: [], logs: [], keys: [] };
  const st = over.state || {
    unread: [{ seq: 7, text: 'hi' }],
    wakeConfig: { infinite: false, sleepUntil: null, noActionCount: 3, confirmedAt: 0, confirmedBy: '' },
    wakeTurn: { id: 't1' },
    lastActionAt: 0,
  };
  const markReadCalledKeys = new Set();
  const deps = {
    readBody: async () => over.body || { key: 'private:1' },
    sendJson: (b, s) => calls.send.push({ body: b, status: s }),
    agentTokenOk: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    getSocialV2State: (k) => { calls.keys.push(k); return st; },
    requestedReadThroughSeqV2: () => (over.throughSeq === undefined ? null : over.throughSeq),
    isPrivateKey: () => (over.private === undefined ? true : over.private),
    unreadNewerThanReplyV2: () => (over.unreplied || []),
    isSleepingConfigV2: () => !!over.sleeping,
    preSleepWaitBlockedV2: () => !!over.sleepBlocked,
    preSleepWaitMsV2: () => 15 * 60 * 1000,
    preSleepRemainingMs: () => 5 * 60 * 1000,
    describePreSleepBlock: () => '刚被唤醒 2 分钟',
    formatRemainingMs: (ms) => `${Math.round(ms / 60000)} 分钟`,
    speakGateBlockV2: () => over.speakBlock || '',
    acknowledgeMessagesV2: (s, seq) => { calls.ack.push(seq); return 1; },
    ensureWakeableV2: (s, opts) => calls.ensure.push(opts),
    markReadCalledKeys,
    readThroughSeqV2: () => 7,
    saveSocialV2State: () => { calls.save += 1; },
    computeWakeSafetyV2: () => ({ guaranteed: true, why: 'ok' }),
    log: (m) => calls.logs.push(m),
    ...over.deps,
  };
  return { run: createMarkReadRoute(deps), calls, st, markReadCalledKeys };
};

t('空 key → 400，且不读状态、不落盘', async () => {
  const { run, calls } = makeRoute({ body: { key: '  ' } });
  await run({ req: req('tok') });
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.send[0].body.error, 'key 不能为空');
  assert.deepEqual(calls.keys, []);
  assert.equal(calls.save, 0);
});

t('agent token 不认这个会话 → 403，不读状态', async () => {
  const { run, calls } = makeRoute({ deps: { agentTokenOk: () => false } });
  await run({ req: req('tok') });
  assert.equal(calls.send[0].status, 403);
  assert.equal(calls.send[0].body.error, 'agent token 无效');
  assert.deepEqual(calls.keys, []);
});

t('模式不允许 / 工具未启用 → 403，文案带工具名 qq_mark_read', async () => {
  const a = makeRoute({ deps: { v2SessionAllowed: () => false } });
  await a.run({ req: req('tok') });
  assert.equal(a.calls.send[0].body.error, '目标不在当前模式允许范围内');

  const b = makeRoute({ deps: { v2ToolEnabled: () => false } });
  await b.run({ req: req('tok') });
  assert.equal(b.calls.send[0].body.error, '工具未启用：qq_mark_read');
});

t('私聊有未回消息且本次会清掉它 → 400 needReply，不标读、不落盘', async () => {
  const { run, calls } = makeRoute({
    body: { key: 'private:1' },
    unreplied: [{ seq: 9 }],
    throughSeq: 9,
  });
  await run({ req: req() });
  const r = calls.send[0];
  assert.equal(r.status, 400);
  assert.equal(r.body.needReply, true);
  assert.equal(r.body.pendingSeq, 9);
  assert.match(r.body.error, /qq_send_message/, '错误里必须写死下一步动作，模型才知道怎么解');
  assert.match(r.body.error, /allowSilent=true/);
  assert.deepEqual(calls.ack, [], '拦下就不能标读——清空未读后积压巡检再也看不见');
  assert.equal(calls.save, 0);
  assert.ok(calls.logs.some((m) => /私聊标读硬闸拦下/.test(m)), '拦下要留痕');
});

t('throughSeq 只标到更早的位置（不清掉未回那条）→ 放行', async () => {
  const { run, calls } = makeRoute({ body: { key: 'private:1' }, unreplied: [{ seq: 9 }], throughSeq: 5 });
  await run({ req: req() });
  assert.equal(calls.send[0].body.ok, true);
  assert.deepEqual(calls.ack, [5]);
});

t('throughSeq 为 null 且没有未回 → 放行（旧 preset 的清空语义保留）', async () => {
  const { run, calls } = makeRoute({ body: { key: 'private:1' }, unreplied: [], throughSeq: null });
  await run({ req: req() });
  assert.deepEqual(calls.ack, [null]);
});

t('显式 allowSilent=true → 越过私聊硬闸（正式声明这条不接）', async () => {
  const { run, calls } = makeRoute({ body: { key: 'private:1', allowSilent: true }, unreplied: [{ seq: 9 }], throughSeq: 9 });
  await run({ req: req() });
  assert.equal(calls.send[0].body.ok, true, 'allowSilent 是给人留的正式出口');
});

t('群聊不触发私聊闸（哪怕有未回）', async () => {
  const { run, calls } = makeRoute({ body: { key: 'group:1' }, private: false, unreplied: [{ seq: 9 }], throughSeq: 9 });
  await run({ req: req() });
  assert.equal(calls.send[0].body.ok, true);
});

t('潜水态 + 观察窗口未满 → 400，带剩余时间与原因，不标读', async () => {
  const { run, calls } = makeRoute({
    body: { key: 'group:1' }, private: false, sleeping: true, sleepBlocked: true,
  });
  await run({ req: req() });
  const r = calls.send[0];
  assert.equal(r.status, 400);
  assert.equal(r.body.preSleepWaitMs, 900000);
  assert.equal(r.body.preSleepWaitRemainingMs, 300000);
  assert.match(r.body.error, /5 分钟/);
  assert.match(r.body.error, /刚被唤醒 2 分钟/, '原因要透出来，否则模型只能瞎猜');
  assert.equal(r.body.preSleepBlockReason, 'see error');
  assert.deepEqual(calls.ack, []);
  assert.ok(calls.logs.some((m) => /沉睡前观察闸门拦下/.test(m)));
});

t('「醒来说话」闸 → 400 needSpeak，不标读', async () => {
  const { run, calls } = makeRoute({ speakBlock: '本轮唤醒有新消息却一句没说', throughSeq: 7 });
  await run({ req: req() });
  assert.equal(calls.send[0].status, 400);
  assert.equal(calls.send[0].body.needSpeak, true);
  assert.deepEqual(calls.ack, []);
});

t('正常收尾：水位、唤醒配置、回执、集合、落盘一次全对', async () => {
  const { run, calls, st, markReadCalledKeys } = makeRoute({ throughSeq: 7 });
  await run({ req: req() });
  const r = calls.send[0].body;
  assert.equal(r.ok, true);
  assert.equal(r.markedCount, 1);
  assert.equal(r.readThroughSeq, 7);
  assert.equal(r.wakeGuaranteed, true);
  assert.deepEqual(calls.ack, [7]);
  assert.equal(st.wakeConfig.confirmedBy, 'mark_read');
  assert.equal(st.wakeConfig.noActionCount, 0);
  assert.ok(st.wakeConfig.confirmedAt > 0);
  assert.ok(st.lastActionAt > 0);
  assert.deepEqual(calls.ensure, [{ key: 'private:1' }]);
  assert.deepEqual(st.replyReceipt, { seq: 7, at: st.replyReceipt.at });
  assert.equal(calls.save, 1, '只落盘一次');
  assert.ok(markReadCalledKeys.has('private:1'));
  assert.match(r.hint, /qq_set_wake_config/);
  assert.match(r.hint, /别先 mark_read 再补设/, '防「收尾两步走」的提示必须贴在返回值里');
});

t('兜底：有限潜水且 sleepUntil 已空 → 必须置 infinite，否则无定时器无触发条件', async () => {
  const { run, st } = makeRoute({ throughSeq: 7, state: {
    unread: [], wakeConfig: { infinite: false, sleepUntil: null, noActionCount: 1 }, wakeTurn: {}, lastActionAt: 0,
  } });
  await run({ req: req() });
  assert.equal(st.wakeConfig.infinite, true);
});

t('已经是无限潜水 → 不改写 infinite（别把显式配置改掉）', async () => {
  const { run, st } = makeRoute({ throughSeq: 7, state: {
    unread: [], wakeConfig: { infinite: true, sleepUntil: 123, noActionCount: 1 }, wakeTurn: {}, lastActionAt: 0,
  } });
  await run({ req: req() });
  assert.equal(st.wakeConfig.infinite, true);
  assert.equal(st.wakeConfig.sleepUntil, 123);
});

t('allowSilent=true 且 wakeTurn 是对象 → 打上 silentAllowed（看门狗据此不强投）', async () => {
  const { run, st } = makeRoute({ body: { key: 'group:1', allowSilent: true }, private: false, throughSeq: 7 });
  await run({ req: req() });
  assert.equal(st.wakeTurn.silentAllowed, true);
});

t('wakeTurn 不是对象时不抛错（脏状态不能把收尾整个卡死）', async () => {
  const { run, calls } = makeRoute({ body: { key: 'group:1', allowSilent: true }, private: false, throughSeq: 7, state: {
    unread: [], wakeConfig: { infinite: true, noActionCount: 0 }, wakeTurn: null, lastActionAt: 0,
  } });
  await run({ req: req() });
  assert.equal(calls.send[0].body.ok, true);
});

t('不带 x-agent-token 时工具闸也跳过（本地控制台/人手动点收尾不能被工具开关挡住）', async () => {
  const { run, calls } = makeRoute({ throughSeq: 7, deps: { v2ToolEnabled: () => false } });
  await run({ req: req() });
  assert.equal(calls.send[0].body.ok, true);
});

t('潜水态但观察窗口已满足 → 放行（闸门是「睡 AND 还没等够」，不是「睡就拦」）', async () => {
  const { run, calls } = makeRoute({ body: { key: 'group:1' }, private: false, sleeping: true, sleepBlocked: false, throughSeq: 7 });
  await run({ req: req() });
  assert.equal(calls.send[0].body.ok, true);
});

t('allowSilent 原样传给「醒来说话」闸（传反了就等于把免责声明当成禁言）', async () => {
  const seen = [];
  const over = { deps: { speakGateBlockV2: (st, allow) => { seen.push(allow); return ''; } } };
  await makeRoute({ ...over, throughSeq: 7 }).run({ req: req() });
  await makeRoute({ ...over, body: { key: 'private:1', allowSilent: true }, throughSeq: 7 }).run({ req: req() });
  assert.deepEqual(seen, [false, true]);
});

t('有限潜水但有 sleepUntil → 不动 infinite（有定时器就不需要兜底开关）', async () => {
  const { run, st } = makeRoute({ throughSeq: 7, state: {
    unread: [], wakeConfig: { infinite: false, sleepUntil: 123, noActionCount: 1 }, wakeTurn: {}, lastActionAt: 0,
  } });
  await run({ req: req() });
  assert.equal(st.wakeConfig.infinite, false, '已有 sleepUntil 时不该把它改成无限潜水');
  assert.equal(st.wakeConfig.sleepUntil, 123);
});

for (const [name, fn] of tests) {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`); } catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log(`\n${process.exitCode ? '❌' : '✅'} ${pass}/${tests.length} 条断言通过`);