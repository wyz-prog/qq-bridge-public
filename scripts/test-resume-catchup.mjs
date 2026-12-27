// 挂起恢复补历史（2026-12-24）
//
// 现场：12-24 11:50 他发了「刚醒」+ 图片，她到 11:57 没动静。桥接日志 09:04~11:57 一行没有，
// 说明机器睡了近三小时；而桥接进程从 01:58 起没退过，于是「上线补历史」那次开机一次性触发
// （getHistoryCatchupBootDone）永远不再跑，OneBot 在睡眠期间也不重推 —— 消息只留在 QQ 历史里。
// 这里钉的就是新加的判据：相邻两次 5 秒心跳的墙钟差超过 90 秒 = 被挂起，此时必须补一次历史；
// 正常间隔不许补（否则每 5 秒补一次，既费请求也把她吵醒）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPollSnowlumaStatus } from '../src/bridge-poll-snowluma-status.js';

/** 造一份最小依赖：网络用假 fetch，补历史用计数，首次开机补历史关掉（只测挂起这条路）。 */
function harness({ bootDone = true } = {}) {
  const calls = [];
  const poll = createPollSnowlumaStatus({
    noteReceiveHealth: () => {},
    reportSnowlumaHealth: () => {},
    cfg: { snowluma: { httpUrl: 'http://dsh.test.invalid:1', accessToken: 'test-token' } },
    snowlumaHealth: {},
    setHistoryCatchupBootDone: () => {},
    getHistoryCatchupBootDone: () => bootDone,
    catchUpLostHistory: (reason) => { calls.push(reason); },
  });
  return { poll, calls };
}

const ONLINE_BODY = { status: 'ok', data: { online: true, good: {} } };

function stubFetch() {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ONLINE_BODY });
  return () => { globalThis.fetch = real; };
}

test('正常 5 秒心跳：不补历史', async () => {
  const restore = stubFetch();
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const { poll, calls } = harness();
    await poll();
    now += 5_000;
    await poll();
    now += 5_000;
    await poll();
    assert.deepEqual(calls, [], '心跳正常时报了补历史，会把每次轮询都变成一次拉历史');
  } finally { Date.now = realNow; restore(); }
});

test('墙钟跳 10 分钟（睡过）：补一次，且只说一次', async () => {
  const restore = stubFetch();
  const realNow = Date.now;
  let now = 2_000_000;
  Date.now = () => now;
  try {
    const { poll, calls } = harness();
    await poll();
    now += 10 * 60_000;
    await poll();
    assert.deepEqual(calls, ['挂起恢复']);
    now += 5_000;
    await poll();
    assert.equal(calls.length, 1, '恢复后心跳恢复正常间隔，不该再补');
  } finally { Date.now = realNow; restore(); }
});

test('刚好 90 秒不触发（门槛是「超过」，不是「等于」）', async () => {
  const restore = stubFetch();
  const realNow = Date.now;
  let now = 3_000_000;
  Date.now = () => now;
  try {
    const { poll, calls } = harness();
    await poll();
    now += 90_000;
    await poll();
    assert.deepEqual(calls, []);
  } finally { Date.now = realNow; restore(); }
});

test('开机那条路仍然独立：bootDone=false 时照旧补「上线」', async () => {
  const restore = stubFetch();
  const realNow = Date.now;
  Date.now = () => 4_000_000;
  try {
    const { poll, calls } = harness({ bootDone: false });
    await poll();
    assert.deepEqual(calls, ['上线']);
  } finally { Date.now = realNow; restore(); }
});
