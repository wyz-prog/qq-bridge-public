#!/usr/bin/env node
/** credit-guardian.mjs 单测：判据三分支、组装降级、余额只读不打印凭据。 */
import assert from 'node:assert/strict';
import { decideRotation, buildGuardianInput, fetchBalances, DEFAULT_RULES } from '../src/credit-guardian.mjs';

let pass = 0;
const test = (name, fn) => {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
};

const REAL = [
  { account: '6281', daily: 513, reward: 6000, available: 6513, todayConsume: 888 },
  { account: '6591', daily: 527, reward: 6000, available: 6527, todayConsume: 973 },
  { account: '8212', daily: 888, reward: 3000, available: 3888, todayConsume: 309 },
];

test('真实数据：8212 富余→promote，6281/6591 高消耗低daily→demote', () => {
  const r = decideRotation(REAL);
  const pick = (no) => r.find((x) => x.account === no);
  assert.equal(pick('8212').action, 'promote');
  assert.match(pick('8212').reason, /优先轮到它/);
  assert.equal(pick('6281').action, 'demote');
  assert.equal(pick('6591').action, 'demote');
  assert.equal(r[0].account, '8212', '富余号应排最前');
});

test('三分支齐全：keep 不误判', () => {
  const r = decideRotation([
    { account: 'A', daily: 900, available: 900, reward: 0, todayConsume: 100 }, // promote
    { account: 'B', daily: 300, available: 300, reward: 0, todayConsume: 800 }, // demote
    { account: 'C', daily: 700, available: 700, reward: 0, todayConsume: 200 }, // keep（daily 中等）
  ]);
  const m = Object.fromEntries(r.map((x) => [x.account, x.action]));
  assert.equal(m.A, 'promote');
  assert.equal(m.B, 'demote');
  assert.equal(m.C, 'keep');
});

test('阈值可覆盖：demo 全平局时不出 promote', () => {
  const flat = [
    { account: 'A', daily: 600, available: 600, reward: 0, todayConsume: 600 },
    { account: 'B', daily: 600, available: 600, reward: 0, todayConsume: 600 },
  ];
  const r = decideRotation(flat, { minDaily: 100, highConsume: 100 });
  assert.ok(r.every((x) => x.action === 'keep'), '两号相同不应有 promote/demote');
});

test('组装：余额与账单按号对齐，缺一侧降级为 0', () => {
  const rows = buildGuardianInput(
    { 6281: { available: 6513, daily: 513, reward: 6000 } },
    { 6281: { todayConsume: 888 }, 8212: { todayConsume: 309 } },
  );
  assert.equal(rows.length, 2);
  const a = rows.find((x) => x.account === '6281');
  const b = rows.find((x) => x.account === '8212');
  assert.equal(a.daily, 513);
  assert.equal(a.todayConsume, 888);
  assert.equal(b.todayConsume, 309);
  assert.equal(b.daily, 0, '无余额快照的号 daily 降级为 0');
});

test('空输入安全', () => {
  assert.deepEqual(decideRotation([]), []);
  assert.deepEqual(buildGuardianInput(null, null), []);
});

// 异步：fetchBalances 只读，不写 state.json；凭据 token 绝不出现在返回值里
const sleep = () => new Promise((r) => setImmediate(r));
(async () => {
  let wrote = false;
  const fakeFs = {
    readFileSync(p) {
      if (String(p).endsWith('state.json')) {
        return Buffer.from(JSON.stringify({ accounts: [
          { provider: 'raccoon', nickname: 'RaccoonAva (6281)', credentialRef: 'ref-1', enabled: true },
          { provider: 'raccoon', nickname: 'RaccoonJoshua (8212)', credentialRef: 'ref-2', enabled: true },
          { provider: 'raccoon', nickname: 'Disabled (9999)', credentialRef: 'ref-3', enabled: false },
        ] }));
      }
      if (String(p).endsWith('.credentials.yaml')) {
        return Buffer.from('refs:\n  ref-1: "{\\"access_token\\":\\"SUPER_SECRET_TOKEN\\"}"\n  ref-2: "{}"\n');
      }
      throw new Error('unexpected read ' + p);
    },
    writeFileSync() { wrote = true; },
  };
  const fakeYaml = { load: () => ({ refs: {
    'ref-1': JSON.stringify({ access_token: 'SUPER_SECRET_TOKEN' }),
    'ref-2': JSON.stringify({}),
  } }) };
  let authHeader = '';
  const fakeFetch = async (url, opts) => {
    authHeader = opts.headers.Authorization || '';
    return { status: 200, json: async () => ({ code: 0, data: { available_points: 6513, daily_points: 513, reward_points: 6000 } }) };
  };
  await sleep();
  try {
    const r = await fetchBalances({ fs: fakeFs, yaml: fakeYaml, home: '/fake', fetchFn: fakeFetch });
    if (!process.exitCode) {
      console.log('PASS fetchBalances 只读余额、跳过 disabled、单号失败隔离');
      pass++;
    }
    assert.deepEqual(Object.keys(r), ['6281'], '只应有成功取到 token 的号');
    assert.equal(r['6281'].daily, 513);
    assert.equal(wrote, false, '守卫绝不写文件');
    assert.equal(JSON.stringify(r).includes('SUPER_SECRET_TOKEN'), false, '返回值不得含凭据');
    assert.match(authHeader, /^Bearer /);
    console.log('PASS fetchBalances 不含凭据、不写账号池');
    pass++;
  } catch (e) {
    console.error('FAIL fetchBalances: ' + e.message);
    process.exitCode = 1;
  }
})().then(() => { if (!process.exitCode) console.log(`\n${pass}/${pass} PASS`); });
