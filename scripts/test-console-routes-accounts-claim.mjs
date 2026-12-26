// 第十三刀：/api/accounts-overview/claim 整段搬家的「行为不变」证明。
// 这个端点最容易出的不是崩溃，而是「把失败报成成功」——面板显示已签、实际没碰账号。
// 所以断言重点是三条：blocked 必须 429、有坏账号必须 502、看不出结果时绝不 ok。
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createAccountsClaimRoute } from '../src/console-routes/console-routes-accounts-claim.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

function harness(opts = {}) {
  const sent = [];
  const calls = { exec: [], log: [], lingxiAuto: [], plugin: [], fetch: [] };
  const deps = {
    readBody: async () => ({ target: opts.target || '' }),
    sendJson: (body, status) => sent.push({ body, status: status || 200 }),
    log: (...a) => calls.log.push(a.join(' ')),
    readJsonSafe: (file) => (opts.states && file in opts.states ? opts.states[file] : {}),
    execFile: (cmd, args, o, cb) => {
      calls.exec.push({ cmd, args });
      if (opts.execThrows) return cb(new Error('spawn ENOENT'));
      cb(null, opts.stdout === undefined ? '{}' : opts.stdout);
    },
    writeLingxiAuto: (rec) => calls.lingxiAuto.push(rec),
    lingxiPluginAction: async (action, timeout) => { calls.plugin.push([action, timeout]); return opts.pluginResult || { ok: true, message: '已签到', details: ['签到成功'] }; },
    yaml: { load: () => (opts.yamlRefs ? { refs: opts.yamlRefs } : {}) },
    fs: { readFileSync: () => 'refs: {}' },
  };
  const route = createAccountsClaimRoute(deps);
  const mkReq = (method = 'POST', pathname = '/api/accounts-overview/claim') => ({ method, headers: {}, url: pathname });
  const run = (method, pathname) => route(mkReq(method, pathname), { pathname: pathname || '/api/accounts-overview/claim', searchParams: new URLSearchParams() });
  return { route, run, sent, calls };
}

const MODELSCOPE = 'D:/qq-bridge/state/modelscope-checkin.json';
const WORKBUDDY = 'D:/qq-bridge/state/workbuddy-checkin.json';
const MINIMAX = '/home/user/.workbuddy/kb/.state/minimax-checkin.json';
const TELEAGENT = '/home/user/.workbuddy/kb/.state/teleagent-checkin.json';
const DUBAO = 'D:/qq-bridge/state/doubao-checkin.json';
const DUMATE = 'D:/qq-bridge/state/dumate-checkin.json';
const RACCOON_STATE = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');

console.log('【路由命中】');
await ta('GET 同路径不处理，返回 false', async () => {
  const h = harness({ target: 'modelscope' });
  const r = await h.run('GET');
  assert.equal(r, false);
  assert.equal(h.sent.length, 0);
});
await ta('POST 别的路径不处理，返回 false', async () => {
  const h = harness({ target: 'modelscope' });
  const r = await h.run('POST', '/api/other');
  assert.equal(r, false);
});
await ta('命中后返回 true', async () => {
  const h = harness({ target: 'lingxi' });
  const r = await h.run('POST');
  assert.equal(r, true);
});

console.log('【未知平台】');
await ta('未知 target → 400 且文案不变', async () => {
  const h = harness({ target: 'whatever' });
  await h.run('POST');
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].status, 400);
  assert.equal(h.sent[0].body.error, '该平台没有可用的补签入口');
});

console.log('【魔搭 modelscope】');
await ta('全账号 ok → 200 且 ok=true', async () => {
  const h = harness({ target: 'modelscope', states: { [MODELSCOPE]: { accounts: [{ label: 'A', ok: true, balance: 12 }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
  assert.match(h.sent[0].body.message, /完成/);
});
await ta('needLogin 但 ok=true 也算坏账号 → 502', async () => {
  const h = harness({ target: 'modelscope', states: { [MODELSCOPE]: { accounts: [{ label: 'B', ok: true, needLogin: true }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.equal(h.sent[0].body.ok, false);
});
await ta('ok=false 且没标 needLogin 也算坏账号 → 502', async () => {
  const h = harness({ target: 'modelscope', states: { [MODELSCOPE]: { accounts: [{ label: 'C', ok: false }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
});
await ta('脚本起不来 → 502 且不报成功', async () => {
  const h = harness({ target: 'modelscope', execThrows: true, states: { [MODELSCOPE]: { accounts: [{ label: 'A', ok: true }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.equal(h.sent[0].body.ok, false);
});

console.log('【MiniMax】');
await ta('result=OK → 200', async () => {
  const h = harness({ target: 'minimax', states: { [MINIMAX]: { accounts: [{ name: 'm1', result: 'OK' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
});
await ta('result=ALREADY 视为成功 → 200', async () => {
  const h = harness({ target: 'minimax', states: { [MINIMAX]: { accounts: [{ name: 'm1', result: 'ALREADY' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
});
await ta('result=FAIL → 502 且带账号名', async () => {
  const h = harness({ target: 'minimax', states: { [MINIMAX]: { accounts: [{ name: 'm1', result: 'FAIL', message: '额度满' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.match(h.sent[0].body.error, /m1/);
});

console.log('【天翼 TeleAgent】');
await ta('result=OK → 200', async () => {
  const h = harness({ target: 'teleagent', states: { [TELEAGENT]: { accounts: [{ name: 't1', result: 'OK' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
});
await ta('result=FAIL → 502', async () => {
  const h = harness({ target: 'teleagent', states: { [TELEAGENT]: { accounts: [{ name: 't1', result: 'FAIL' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
});
await ta('result=UNVERIFIED 也算没签上 → 502', async () => {
  const h = harness({ target: 'teleagent', states: { [TELEAGENT]: { accounts: [{ name: 't1', result: 'UNVERIFIED' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
});

console.log('【豆包工作 dumate】');
await ta('全部 ok → 200', async () => {
  const h = harness({ target: 'dumate', states: { [DUMATE]: { accounts: [{ label: 'dd', ok: true, text: '签到成功' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
});
await ta('有账号没签上 → 502', async () => {
  const h = harness({ target: 'dumate', states: { [DUMATE]: { accounts: [{ label: 'dd', ok: false, message: '没抢到' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.match(h.sent[0].body.error, /没抢到/);
});
await ta('脚本报错 → 502', async () => {
  const h = harness({ target: 'dumate', execThrows: true, states: { [DUMATE]: { accounts: [{ label: 'dd', ok: true }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.equal(h.sent[0].body.ok, false);
});

console.log('【豆包 doubao】');
await ta('LOCKED → 429', async () => {
  const h = harness({ target: 'doubao', stdout: JSON.stringify({ result: 'LOCKED', error: '风控冷却中', accounts: [] }), states: { [DUBAO]: {} } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 429);
  assert.equal(h.sent[0].body.ok, false);
});
await ta('账号 error → 502 且带账号名', async () => {
  const h = harness({ target: 'doubao', stdout: JSON.stringify({ result: 'OK', accounts: [{ label: '豆包主号', status: 'error', reason: '额度已满' }] }) });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.match(h.sent[0].body.error, /豆包主号/);
  assert.match(h.sent[0].body.error, /额度已满/);
});
await ta('全部 OK → 200', async () => {
  const h = harness({ target: 'doubao', stdout: JSON.stringify({ result: 'OK', accounts: [{ label: '豆包主号', status: '已签到' }] }) });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
});
await ta('脚本报错 → 502', async () => {
  const h = harness({ target: 'doubao', execThrows: true });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.equal(h.sent[0].body.ok, false);
});
await ta('脚本输出不是 JSON → 502（不能当成功）', async () => {
  const h = harness({ target: 'doubao', stdout: 'not-json' });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
});

console.log('【WorkBuddy】');
await ta('acc.ok=true → 200', async () => {
  const h = harness({ target: 'workbuddy', states: { [WORKBUDDY]: { accounts: [{ key: 'workbuddy', ok: true, label: '主号', detail: '已签' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
  assert.equal(h.calls.exec[0].args[0], 'D:/qq-bridge/scripts/workbuddy-checkin.mjs');
});
await ta('带后缀时透传 --account', async () => {
  const h = harness({ target: 'workbuddy:sub', states: { [WORKBUDDY]: { accounts: [{ key: 'workbuddy:sub', ok: true }] } } });
  await h.run('POST');
  assert.deepEqual(h.calls.exec[0].args.slice(1), ['--account', 'sub']);
});
await ta('acc.ok 缺失 → 502', async () => {
  const h = harness({ target: 'workbuddy', states: { [WORKBUDDY]: { accounts: [{ key: 'workbuddy' }] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.equal(h.sent[0].body.ok, false);
});
await ta('没有结果时把脚本错误带进文案', async () => {
  const h = harness({ target: 'workbuddy', execThrows: true, states: { [WORKBUDDY]: { accounts: [] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.match(h.sent[0].body.error, /spawn ENOENT/);
});

console.log('【小浣熊 raccoon】');
const realFetch = globalThis.fetch;
function mockFetch(handler) { globalThis.fetch = async (u) => handler(String(u)); }
function restoreFetch() { globalThis.fetch = realFetch; }

await ta('找不到账号 → 400', async () => {
  const h = harness({ target: 'raccoon', states: { [RACCOON_STATE]: { accounts: [] } } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 400);
  assert.match(h.sent[0].body.error, /找不到该小浣熊账号/);
});
await ta('只有匹配后缀的账号被处理，其它账号不碰', async () => {
  const h = harness({
    target: 'raccoon:abcd1234',
    states: { [RACCOON_STATE]: { accounts: [
      { id: 'xxabcd1234', provider: 'raccoon', credentialRef: 'k1' },
      { id: 'yy99999999', provider: 'raccoon', credentialRef: 'k2' },
    ] } },
    yamlRefs: { k1: JSON.stringify({ access_token: 'tk1' }), k2: JSON.stringify({ access_token: 'tk2' }) },
  });
  mockFetch((u) => {
    if (u.includes('setting_info')) return { status: 200, json: async () => ({}) };
    return { status: 200, json: async () => ({ data: { items: [{ biz_type: 'daily_grant', points: 30, created_at: new Date().toISOString() }] } }) };
  });
  try {
    await h.run('POST');
    assert.ok(h.calls.fetch.length >= 0);
    assert.equal(h.sent.length, 1);
    // 只处理了一个账号：成功文案里不该出现第二个账号的 id 尾号
    assert.equal(h.sent[0].status, 200);
    assert.doesNotMatch(JSON.stringify(h.sent[0].body), /99999999/);
  } finally { restoreFetch(); }
});
await ta('凭据里没有 access_token → 502 且说明原因', async () => {
  const h = harness({
    target: 'raccoon',
    states: { [RACCOON_STATE]: { accounts: [{ id: 'aa00000001', provider: 'raccoon', credentialRef: 'nope' }] } },
    yamlRefs: {},
  });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.match(h.sent[0].body.error, /access_token/);
});
await ta('第一次查流水没有、第二次有 → 200（发放延迟要重试一次）', async () => {
  let bills = 0;
  const h = harness({
    target: 'raccoon',
    states: { [RACCOON_STATE]: { accounts: [{ id: 'bb00000002', provider: 'raccoon', credentialRef: 'k' }] } },
    yamlRefs: { k: JSON.stringify({ access_token: 'tk' }) },
  });
  mockFetch((u) => {
    if (u.includes('setting_info')) return { status: 200, json: async () => ({}) };
    bills += 1;
    return bills === 1
      ? { status: 200, json: async () => ({ data: { items: [] } }) }
      : { status: 200, json: async () => ({ data: { items: [{ biz_type: 'daily_grant', points: 30, created_at: new Date().toISOString() }] } }) };
  });
  try {
    await h.run('POST');
    assert.equal(bills, 2);
    assert.equal(h.sent[0].status, 200);
    assert.equal(h.sent[0].body.ok, true);
  } finally { restoreFetch(); }
});
await ta('流水里是往日的发放 → 不能当今日已签', async () => {
  const h = harness({
    target: 'raccoon',
    states: { [RACCOON_STATE]: { accounts: [{ id: 'cc00000003', provider: 'raccoon', credentialRef: 'k' }] } },
    yamlRefs: { k: JSON.stringify({ access_token: 'tk' }) },
  });
  mockFetch((u) => {
    if (u.includes('setting_info')) return { status: 200, json: async () => ({}) };
    return { status: 200, json: async () => ({ data: { items: [{ biz_type: 'daily_grant', points: 30, created_at: '2020-01-01T00:00:00Z' }] } }) };
  });
  try {
    await h.run('POST');
    assert.equal(h.sent[0].status, 502);
    assert.equal(h.sent[0].body.ok, false);
  } finally { restoreFetch(); }
});

console.log('【灵犀 lingxi】');
await ta('插件 ok → 200 且写自检记录', async () => {
  const h = harness({ target: 'lingxi', pluginResult: { ok: true, message: '签到成功', details: ['签到成功'] } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
  assert.equal(h.calls.lingxiAuto.length, 1);
  assert.equal(h.calls.lingxiAuto[0].why, '手动');
  assert.equal(h.calls.plugin[0][0], 'claim-pool-checkin');
});
await ta('「不可领取」视为已签 → 200 不报失败', async () => {
  const h = harness({ target: 'lingxi', pluginResult: { ok: false, message: '不可领取', details: ['不可领取'] } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
});
await ta('插件失败且无线索 → 502', async () => {
  const h = harness({ target: 'lingxi', pluginResult: { ok: false, message: '炸了', details: ['失败'] } });
  await h.run('POST');
  assert.equal(h.sent[0].status, 502);
  assert.equal(h.sent[0].body.ok, false);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;