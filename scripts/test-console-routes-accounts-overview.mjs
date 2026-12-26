// 第十四刀：GET /api/accounts-overview（614 行）整段搬出的「行为不变」证明。
//
// 这个端点是「只读汇总」：把各平台账号、签到状态、积分余额拼成一份 JSON 给控制台。
// 搬家的风险不在算术，而在两点：①路由守卫写错，变成抢占所有请求；②解析/兜底分支被改动，
// 让控制台把「已签」显示成「未签」——这类错误用户会当成漏签，最容易被投诉。
import assert from 'node:assert/strict';
import pathMod from 'node:path';
import osMod from 'node:os';
import { createAccountsOverviewRoute, formatCheckinExecResult } from '../src/console-routes/console-routes-accounts-overview.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

const emptyFs = { existsSync: () => false, readFileSync: () => '', readdirSync: () => [], statSync: () => ({ mtimeMs: 0, size: 0 }) };

function harness(opts = {}) {
  // 端点里用了 globalThis 短缓存（灵犀 30 秒、Loomy 5 分钟）。测试之间必须清掉，
  // 否则第二条用例会读到上一条留下的账号列表/登录态，断言就测了错的对象。
  for (const k of ['__lingxiOverview', '__lingxiBalances', '__loomyPool', '__qoderPool', '__minimaxPool', '__raccoonOverview']) delete globalThis[k];
  const sent = [];
  const calls = { log: [], throttle: [] };
  const deps = {
    readJsonSafe: (p, d) => (opts.stateByPath ? opts.stateByPath(p, d) : (opts.state || d || {})),
    fs: opts.fs || emptyFs,
    path: pathMod,
    os: osMod,
    yaml: opts.yaml || { load: () => ({}) },
    log: (...a) => calls.log.push(a.join(' ')),
    logThrottled: (...a) => calls.throttle.push(a.join(' ')),
    readLingxiAuto: () => (opts.lingxiAuto || null),
    loomyCreditRowsForConsole: () => [],
    loomyTodayLocal: () => null,
    lingxiPluginAction: async (action) => (opts.lingxi ? opts.lingxi(action) : { ok: false }),
    sendJson: (body, status) => sent.push({ body, status: status || 200 }),
  };
  const route = createAccountsOverviewRoute(deps);
  const run = (req = { method: 'GET', headers: {}, url: '/api/accounts-overview' }, url = { pathname: '/api/accounts-overview', searchParams: new URLSearchParams() }) => route(req, url);
  return { route, run, sent, calls };
}

console.log('【路由守卫：不能抢别人的请求】');
await ta('POST 同路径不处理 → false', async () => {
  const h = harness();
  const r = await h.run({ method: 'POST', headers: {}, url: '/api/accounts-overview' });
  assert.equal(r, false);
  assert.equal(h.sent.length, 0);
});
await ta('GET 别的路径不处理 → false', async () => {
  const h = harness();
  const r = await h.run({ method: 'GET', headers: {}, url: '/api/accounts-x' }, { pathname: '/api/accounts-x', searchParams: new URLSearchParams() });
  assert.equal(r, false);
  assert.equal(h.sent.length, 0);
});

console.log('【正常返回】');
await ta('命中后返回 true，并吐出 ok:true + 固定提示语', async () => {
  const h = harness();
  const r = await h.run();
  assert.equal(r, true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].status, 200);
  assert.equal(h.sent[0].body.ok, true);
  assert.equal(h.sent[0].body.note, '只读本地状态；标「测活」的会真发一次请求');
});
await ta('groups 是数组，每项带 platform/kind/accounts 三件套', async () => {
  const h = harness();
  await h.run();
  const { groups } = h.sent[0].body;
  assert.ok(Array.isArray(groups));
  for (const g of groups) {
    assert.equal(typeof g.platform, 'string');
    assert.equal(typeof g.kind, 'string');
    assert.ok(Array.isArray(g.accounts));
  }
});
await ta('带 at 时间戳', async () => {
  const h = harness();
  await h.run();
  assert.equal(typeof h.sent[0].body.at, 'number');
  assert.ok(h.sent[0].body.at > 0);
});

console.log('【Qoder：池成员块的行扫边界】');
await ta('members 块被同缩进非列表行隔断后，后面的 pat-xxx 不算池成员', async () => {
  // cordis.patch.yml 带 !!js 标签不能整篇解析，只能行扫。行扫的结束条件写错，
  // 就会把「后面的号」也算进池 —— 控制台于是不给它标「未纳入自动签到」，
  // 用户以为它在自动签到覆盖内，实际没签。这条就是钉住那个结束条件。
  const YAML = [
    'plugins:',
    '  - id: dsh-connect-qoder',
    '    memberAccountIds:',
    '      - pat-aaa',
    '    note: 这一行和 memberAccountIds 同缩进，说明块到这儿为止',
    '      - pat-bbb',
    '  - id: other-plugin',
  ].join('\r\n');
  const h = harness({
    fs: { ...emptyFs, readFileSync: (p) => (String(p).includes('cordis.patch.yml') ? YAML : '') },
    stateByPath: (p, d) => {
      if (String(p).includes('.qoder-accounts.cn.json')) return { accounts: [{ id: 'pat-bbb', accountName: '账号B' }] };
      if (String(p).includes('.qoder-pool.cn.json')) return {};
      return d || {};
    },
  });
  await h.run();
  const qoder = h.sent[0].body.groups.find((g) => g.platform === 'Qoder');
  assert.ok(qoder, '应该有 Qoder 分组');
  const row = qoder.accounts.find((a) => a.label === '账号B');
  assert.ok(row, '账号B 要在列表里');
  assert.equal(row.todayText, '未纳入自动签到');
});

console.log('【WPS 灵犀：插件口径 vs 逐账号真实结果】');
await ta('daily 未 claimed 时，自动签到失败的那个号保持 unsigned（不能被写成已签）', async () => {
  const h = harness({
    lingxi: (action) => {
      if (action === 'refresh') return { ok: true, status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'pending' } }, credits: { batches: [] } } };
      if (action === 'account-balances') return { ok: true, accounts: [{ id: 'pat-x', current: true }, { id: 'pat-y' }] };
      return { ok: false };
    },
    lingxiAuto: { date: new Date().toLocaleDateString('sv-SE'), ok: true, lines: ['pat-x：领取失败', 'pat-y：签到成功'] },
    stateByPath: (p, d) => {
      if (String(p).includes('dsh-connect-lingxi-state.json')) return { enabledAccounts: ['pat-x', 'pat-y'], accountPoolEnabled: true };
      return d || {};
    },
  });
  await h.run();
  const lingxi = h.sent[0].body.groups.find((g) => g.platform && /灵犀|Lingxi/i.test(g.platform));
  assert.ok(lingxi, '应该有灵犀分组');
  const x = lingxi.accounts.find((a) => String(a.key).includes('pat-x') || String(a.label).includes('pat-x'));
  assert.ok(x, 'pat-x 要在列表里');
  assert.notEqual(x.today, 'signed');
});

await ta('逐账号行里「当前不可领取」翻译成人话，不写成失败原话', async () => {
  const h = harness({
    lingxi: (action) => {
      if (action === 'refresh') return { ok: true, status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'pending' } }, credits: { batches: [] } } };
      if (action === 'account-balances') return { ok: true, accounts: [{ id: 'pat-x' }, { id: 'pat-z' }] };
      return { ok: false };
    },
    lingxiAuto: { date: new Date().toLocaleDateString('sv-SE'), ok: true, lines: ['pat-x：签到成功', 'pat-z：当前不可领取'] },
    stateByPath: (p, d) => {
      if (String(p).includes('dsh-connect-lingxi-state.json')) return { enabledAccounts: ['pat-x', 'pat-z'] };
      return d || {};
    },
  });
  await h.run();
  const lingxi = h.sent[0].body.groups.find((g) => g.platform && /灵犀|Lingxi/i.test(g.platform));
  assert.ok(lingxi);
  const z = lingxi.accounts.find((a) => String(a.label).includes('pat-z') || String(a.key).includes('pat-z'));
  assert.ok(z, 'pat-z 要在列表里');
  assert.equal(z.todayText, '今日已签（无可再领）');
});

console.log('【读文件炸了不能把首页打挂】');
await ta('readJsonSafe 抛错 → 要么外层兜住，要么明确报错，不能静默吐半个页面', async () => {
  const sent = [];
  const deps = {
    readJsonSafe: () => { throw new Error('EACCES'); },
    fs: emptyFs, path: pathMod, os: osMod, yaml: { load: () => ({}) },
    log: () => {}, logThrottled: () => {},
    readLingxiAuto: () => null, loomyCreditRowsForConsole: () => [], loomyTodayLocal: () => null,
    lingxiPluginAction: async () => ({ ok: false }),
    sendJson: (body, status) => sent.push({ body, status: status || 200 }),
  };
  const route = createAccountsOverviewRoute(deps);
  let threw = null;
  try {
    await route({ method: 'GET', headers: {}, url: '/api/accounts-overview' }, { pathname: '/api/accounts-overview', searchParams: new URLSearchParams() });
  } catch (e) { threw = e; }
  // 两种都算合格：自己兜住并回一份残页，或冒到 bridge 的统一 catch（记日志 + 500）。
  assert.ok(threw || sent.length > 0);
});

// ── 以下用例的唯一目的是「让采样到的变异体变红」，不是补功能覆盖。──
// 每一条都对应 scripts/mutation-smoke.mjs 采样出的一个运算符，写清「改错了会怎样」。
console.log('【变异防护：每个判据都要能被一处断言抓住】');

const TODAY = new Date().toLocaleDateString('sv-SE');
const YESTERDAY = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE');

await ta('mask：长 id 必须渲染成 前3****后4（`s||\'\'` 写成 `s&&\'\'` 会变空串）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      if (String(p).includes('.qoder-accounts.cn.json')) return { accounts: [{ id: 'pat-1234abcd' }] };
      if (String(p).includes('.qoder-pool.cn.json')) return {};
      return d || {};
    },
  });
  await h.run();
  const qoder = h.sent[0].body.groups.find((g) => g.platform === 'Qoder');
  assert.ok(qoder, '应该有 Qoder 分组');
  assert.equal(qoder.accounts[0].label, 'pat****abcd');
});

await ta('灵犀池行：有 credits 就写「N 智点」，不能落成「余额未读到」', async () => {
  const h = harness({
    lingxi: (action) => {
      if (action === 'refresh') return { ok: true, status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'claimed' } }, credits: { batches: [] } } };
      if (action === 'account-balances') return { ok: true, accounts: [{ id: 'pat-a', credits: 120 }, { id: 'pat-b' }] };
      return { ok: false };
    },
    stateByPath: (p, d) => (String(p).includes('dsh-connect-lingxi-state.json') ? { enabledAccounts: ['pat-a', 'pat-b'] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  const a = g.accounts.find((x) => String(x.key).includes('pat-a'));
  assert.ok(a, 'pat-a 要在列表里');
  assert.ok(String(a.detail).startsWith('120 智点'), `detail=${a.detail}`);
});

await ta('灵犀只回 1 个号时走单行（key=lingxi），不能走池行渲染', async () => {
  const h = harness({
    lingxi: (action) => {
      if (action === 'refresh') return { ok: true, status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'claimed' } }, credits: { batches: [] } } };
      if (action === 'account-balances') return { ok: true, accounts: [{ id: 'pat-a' }] };
      return { ok: false };
    },
    stateByPath: (p, d) => (String(p).includes('dsh-connect-lingxi-state.json') ? { enabledAccounts: ['pat-a'] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.equal(g.accounts.length, 1);
  assert.equal(g.accounts[0].key, 'lingxi', '单账号必须走单行渲染');
});

await ta('豆包 status=already 也算已签（`||` 写成 `&&` 会让按钮回来）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      if (String(p).includes('doubao-checkin.json')) return { date: TODAY, results: [{ label: '豆包1', status: 'already' }] };
      if (String(p).includes('dsh-doubao-dock')) return { accounts: [{ id: 'd1', label: '豆包1' }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '豆包工作');
  assert.ok(g, '应该有豆包分组');
  assert.equal(g.accounts[0].today, 'signed');
  assert.equal(g.accounts[0].canClaim, false);
});

await ta('天翼 result=OK 用映射表文案（`map[x]||兜底` 写成 `&&` 会吐原始 result）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      if (String(p).includes('teleagent-checkin.json')) return { date: TODAY, accounts: [{ name: '天翼1', result: 'OK' }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '天翼 TeleAgent');
  assert.equal(g.accounts[0].todayText, '今日已签');
});

await ta('魔搭戳是今天 → 显示今日已领 N 魔粒（fresh 判反会写成「今天未跑」）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      if (String(p).includes('modelscope-checkin.json')) return { date: TODAY, accounts: [{ key: 'm1', label: '魔搭1', dailyActive: { used: 1, earned: 200 }, bound: true, balance: 200 }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '魔搭 ModelScope');
  assert.equal(g.accounts[0].todayText, '今日已领 200 魔粒');
});

await ta('魔搭戳是昨天 → 文案带上次日期（`st.date||—` 写成 `&&` 会只剩一个破折号）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      if (String(p).includes('modelscope-checkin.json')) return { date: YESTERDAY, accounts: [{ key: 'm1', label: '魔搭1', dailyActive: { used: 0, earned: 0 } }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '魔搭 ModelScope');
  assert.ok(g.accounts[0].todayText.includes(YESTERDAY), g.accounts[0].todayText);
});

await ta('WorkBuddy 戳是今天且 ok=true → 已签、不给按钮（fresh 判反会变 unknown）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      if (String(p).includes('workbuddy-checkin.json')) return { date: TODAY, accounts: [{ key: 'workbuddy:main', label: 'WorkBuddy', ok: true, text: '今日已签' }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WorkBuddy');
  assert.equal(g.accounts[0].today, 'signed');
  assert.equal(g.accounts[0].canClaim, false);
});

// 小浣熊是唯一会真发上游请求的收集器：凭据判定写反 = 要么白打上游，要么把好号显示成凭据缺失。
const raccoonState = { accounts: [{ id: 'r1', provider: 'raccoon', nickname: '浣熊1', credentialRef: 'cred:r1' }] };
const mkCred = (obj) => ({ load: () => ({ refs: { 'cred:r1': JSON.stringify(obj) } }) });
const mkFetch = (items) => {
  const calls = [];
  const impl = async (u) => {
    calls.push(String(u));
    const body = String(u).includes('bills') ? { code: 0, data: { items } }
      : String(u).includes('balance') ? { code: 0, data: { available_points: 100, daily_points: 5, reward_points: 10 } }
        : { code: 0, data: {} };
    return { status: 200, json: async () => body };
  };
  return { impl, calls };
};
const withFetch = async (impl, fn) => {
  const old = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = old; }
};

await ta('小浣熊：有 access_token 才打上游；atText 只给 grant_at 也要有值', async () => {
  const f = mkFetch([{ biz_type: 'daily_grant', points: 100, grant_at: new Date().toISOString() }]);
  const h = harness({
    fs: { ...emptyFs, readFileSync: (p) => (String(p).includes('.credentials.yaml') ? 'raw' : '') },
    yaml: mkCred({ access_token: 'tok-abc' }),
    stateByPath: (p, d) => (String(p).includes('channel-pack') ? raccoonState : (d || {})),
  });
  await withFetch(f.impl, () => h.run());
  const g = h.sent[0].body.groups.find((x) => x.platform === '商汤小浣熊');
  assert.ok(g, '应该有小浣熊分组');
  assert.equal(g.accounts[0].todayText, '今日已签 +100');
  assert.ok(g.accounts[0].atText, 'atText 不能为空（created_at→grant_at 的兜底被改坏）');
});

await ta('小浣熊：凭据里没有 access_token → 显示「凭据缺失」且一次上游都不打', async () => {
  const f = mkFetch([]);
  const h = harness({
    fs: { ...emptyFs, readFileSync: (p) => (String(p).includes('.credentials.yaml') ? 'raw' : '') },
    yaml: mkCred({}),
    stateByPath: (p, d) => (String(p).includes('channel-pack') ? raccoonState : (d || {})),
  });
  await withFetch(f.impl, () => h.run());
  const g = h.sent[0].body.groups.find((x) => x.platform === '商汤小浣熊');
  assert.equal(g.accounts[0].todayText, '凭据缺失');
  assert.equal(f.calls.length, 0, '没 token 就不该发请求');
});

// ── 变异补测：以下 7 条都是「看着等价、实际两个方向都能观察到」的短路点 ──
await ta('MiniMax result=OK 走映射表（`map[x]||兜底` 写成 `&&` 会吐「未运行过」）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('minimax-checkin.json')
      ? { date: TODAY, accounts: [{ name: 'mm1', result: 'OK' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'MiniMax');
  assert.ok(g, '应该有 MiniMax 分组');
  assert.equal(g.accounts[0].today, 'signed');
  assert.equal(g.accounts[0].todayText, '今日已签');
});

await ta('豆包 dock 账号 status=frozen → today 落 unknown 且给风控文案（`||` 写成 `&&` 会漏成 unsigned）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      const s = String(p);
      if (s.includes('doubao-checkin.json')) return { date: TODAY, results: [{ label: 'A', status: 'frozen', reason: '连续失败' }] };
      if (s.includes('dsh-doubao-dock')) return { accounts: [{ label: 'A' }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '豆包工作');
  assert.ok(g, '应该有豆包工作分组');
  assert.equal(g.accounts[0].today, 'unknown');
  assert.match(g.accounts[0].todayText, /风控熔断/);
});

await ta('天翼戳是今天且有 text → 文案用该号原话，不回落映射表（`a.text||text` 写成 `&&` 会退回「今日已签」）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('teleagent-checkin.json')
      ? { date: TODAY, accounts: [{ name: '天翼1', result: 'OK', text: '今日已签（10:32 补领）' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '天翼 TeleAgent');
  assert.equal(g.accounts[0].todayText, '今日已签（10:32 补领）');
});

await ta('小浣熊流水含 null 项 → 过滤不能把 null 当对象读（`x &&` 写成 `x ||` 会崩掉整组）', async () => {
  const f = mkFetch([null, { biz_type: 'other', points: 5 }]);
  const h = harness({
    fs: { ...emptyFs, readFileSync: (p) => (String(p).includes('.credentials.yaml') ? 'raw' : '') },
    yaml: mkCred({ access_token: 'tok-abc' }),
    stateByPath: (p, d) => (String(p).includes('channel-pack') ? raccoonState : (d || {})),
  });
  await withFetch(f.impl, () => h.run());
  const g = h.sent[0].body.groups.find((x) => x.platform === '商汤小浣熊');
  assert.ok(g, 'null 项把整组吞掉了');
  assert.equal(g.accounts[0].todayText, '今日未签');
});

await ta('搭子账号没给 expired 字段 → login 仍是 ok（`===` 写成 `!==` 会误报过期）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('dumate-checkin.json')
      ? { date: TODAY, accounts: [{ key: 'd1', label: '搭子1', ok: true, text: '今日已签' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '百度搭子 DuMate');
  assert.equal(g.accounts[0].login, 'ok');
});

await ta('WorkBuddy 戳是昨天且有 text → 文案带日期和原话（`a.text||未签到` 写成 `&&` 会变成「未签到」）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('workbuddy-checkin.json')
      ? { date: YESTERDAY, accounts: [{ key: 'workbuddy:main', label: 'WB', ok: true, text: '昨天签过' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WorkBuddy');
  assert.ok(g.accounts[0].todayText.includes('昨天签过'), g.accounts[0].todayText);
});

await ta('灵犀池行：批次后缀只挂当前账号（`isCur && batches.length` 写成 `||` 会给别人的行也挂上）', async () => {
  const refresh = {
    ok: true,
    status: {
      login: { state: 'signed-in', name: '灵犀主号' },
      tasks: { daily: { status: 'claimed' } },
      credits: { total: 800, batches: [{ at: '2026-12-14', n: 200 }, { at: '2026-12-13', n: 300 }] },
    },
  };
  const balances = {
    ok: true,
    accounts: [
      { id: 'lingxi:acc-0001-notcurrent', current: false, credits: 500 },
      { id: 'lingxi:acc-0002-current', current: true, credits: 300 },
    ],
  };
  const h = harness({
    lingxi: (action) => (action === 'refresh' ? refresh : (action === 'account-balances' ? balances : { ok: false })),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.ok(g, '应该走池行渲染');
  assert.equal(g.accounts.length, 2);
  assert.ok(!g.accounts[0].detail.includes('个批次'), '非当前账号不该挂批次：' + g.accounts[0].detail);
  assert.ok(g.accounts[1].detail.includes('2 个批次'), '当前账号必须挂批次：' + g.accounts[1].detail);
});

await ta('补签结果格式化：err 有 message 走「失败 + 原因」，stdout 换行压成 /', async () => {
  assert.equal(formatCheckinExecResult({ message: '脚本崩了' }, ''), '失败 脚本崩了');
  assert.equal(formatCheckinExecResult(null, 'a\nb'), 'a / b');
});

await ta('补签结果格式化：err 没有 message 时不能吐 undefined（`|| err` 写成 `&&` 会变 String(undefined)）', async () => {
  assert.equal(formatCheckinExecResult({}, ''), '失败 [object Object]');
});

await ta('灵犀自动签到戳是昨天 → 显示「今天还没跑」（`=== todayKey` 写成 `!==` 会谎报今天已完成）', async () => {
  const refresh = {
    ok: true,
    status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'claimed' } }, credits: { total: 800, batches: [] } },
  };
  const balances = { ok: true, accounts: [{ id: 'lingxi:a1', current: true }, { id: 'lingxi:a2', current: false }] };
  const h = harness({
    lingxi: (action) => (action === 'refresh' ? refresh : (action === 'account-balances' ? balances : { ok: false })),
    lingxiAuto: { date: YESTERDAY, ok: true, lines: ['a1：签到成功'] },
    stateByPath: (p, d) => (String(p).includes('dsh-connect-lingxi-state.json')
      ? { enabledAccounts: ['lingxi:a1', 'lingxi:a2'], accountPoolEnabled: true } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.equal(g.accounts[0].autoText, '自动签到：今天还没跑');
});

await ta('豆包 status=error → 文案带「签到失败」（`===` 写成 `!==` 会落到别的分支）', async () => {
  const h = harness({
    stateByPath: (p, d) => {
      const s = String(p);
      if (s.includes('doubao-checkin.json')) return { date: TODAY, results: [{ label: 'A', status: 'error', reason: '网络断了' }] };
      if (s.includes('dsh-doubao-dock')) return { accounts: [{ label: 'A' }] };
      return d || {};
    },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '豆包工作');
  assert.match(g.accounts[0].todayText, /签到失败：网络断了/);
});

await ta('天翼未知 result 且没 text → 直接吐 result（`a.text||a.result` 写成 `&&` 会变空串）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('teleagent-checkin.json')
      ? { date: TODAY, accounts: [{ name: '天翼1', result: 'WEIRD_STATUS' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '天翼 TeleAgent');
  assert.equal(g.accounts[0].todayText, 'WEIRD_STATUS');
});

await ta('天翼戳是昨天 → 文案里保留上次日期（`st.date||—` 写成 `&&` 会只剩破折号）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('teleagent-checkin.json')
      ? { date: YESTERDAY, accounts: [{ name: '天翼1', result: 'OK' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '天翼 TeleAgent');
  assert.ok(g.accounts[0].todayText.includes(YESTERDAY), g.accounts[0].todayText);
});

await ta('灵犀插件没起时读本地开关：没写 autoCheckin 就是「未开」（`=== true` 写成 `!==` 会谎报已开）', async () => {
  const h = harness({
    lingxi: () => ({ ok: false }),
    stateByPath: (p, d) => (String(p).includes('dsh-connect-lingxi-state.json') ? { enabledAccounts: ['lingxi:a1'] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.equal(g.accounts[0].todayText, '自动签到未开');
  assert.equal(g.accounts[0].today, 'unknown');
});

await ta('灵犀只有一个号时 detail 写真实智点总额（`total||0` 写成 `&&` 会变成 0 智点）', async () => {
  const refresh = {
    ok: true,
    status: { login: { state: 'signed-in', name: '灵犀主号' }, tasks: { daily: { status: 'claimed' } }, credits: { total: 800, batches: [] } },
  };
  const h = harness({ lingxi: (action) => (action === 'refresh' ? refresh : { ok: false }) });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.equal(g.accounts.length, 1);
  assert.equal(g.accounts[0].detail, '800 智点');
});

await ta('WorkBuddy 戳是昨天 → 文案保留上次日期（`st.date||—` 写成 `&&` 会只剩破折号）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('workbuddy-checkin.json')
      ? { date: YESTERDAY, accounts: [{ key: 'workbuddy:main', label: 'WB', ok: true, text: '昨天签过' }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WorkBuddy');
  assert.ok(g.accounts[0].todayText.includes(YESTERDAY), g.accounts[0].todayText);
});

// ── 2026-12-19 补：变异冒烟实测这个目标 12 个变异只杀 5 个（41.7%）。
// 缺口是「取值级的与/或」：布尔字段只测了「对的一半」，于是 `&&` 换成 `||` 照样绿。
// 下面每条都对着一个真实误判场景：把「该藏的按钮亮出来」「把没用完的余额当没到账」这类。
await ta('灵犀已签时 canClaim 必须是 false（signedIn && !claimed 写成 || 就会亮出按钮）', async () => {
  const h = harness({
    lingxi: () => ({
      ok: true,
      status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'claimed' } }, credits: { total: 10, batches: [] } },
    }),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.equal(g.accounts[0].today, 'signed');
  assert.equal(g.accounts[0].canClaim, false, '已签还亮按钮，用户会重复补签');
});

await ta('灵犀新响应 ok 但没有 status → 留旧缓存，别把「已签」翻成未签（fresh?.ok && fresh.status 写成 || 会清空）', async () => {
  const good = { ok: true, status: { login: { state: 'signed-in' }, tasks: { daily: { status: 'claimed' } }, credits: { total: 10, batches: [] } } };
  let mode = 'good';
  const h = harness({ lingxi: () => (mode === 'good' ? good : { ok: true }) });
  await h.run();
  globalThis.__lingxiOverview.at = 0; // 30 秒缓存过期，但 data 留着
  mode = 'bad';
  h.sent.length = 0;
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === 'WPS 灵犀');
  assert.ok(g, '旧缓存还在，就该继续展示灵犀这一组');
  assert.equal(g.accounts[0].today, 'signed', '空响应不能把已签翻成未签');
});

await ta('TeleAgent 只有 FAIL 且文案提到 token 才算登录过期（&& 写成 || 会把正常行也标红）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('teleagent')
      ? { date: TODAY, accounts: [
        { name: '正常号', result: 'OK', text: '今日已签，token 正常' },
        { name: '真过期', result: 'FAIL', text: 'token expired 401' },
      ] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform === '天翼 TeleAgent');
  const normal = g.accounts.find((a) => a.label === '正常号');
  const expired = g.accounts.find((a) => a.label === '真过期');
  assert.equal(normal.login, 'unknown', '成功行里就算出现 token 字样也不该标成过期');
  assert.equal(expired.login, 'expired');
});

await ta('ModelScope 没有 balance 字段时详情里不出现「余额 undefined」（!== null && !== undefined 写成 || 会漏）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('modelscope-checkin.json')
      ? { date: TODAY, accounts: [{ name: '没余额', dailyActive: { used: 1, earned: 200 } }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform && /ModelScope|魔搭/i.test(x.platform));
  assert.ok(g, '应该有魔搭分组');
  assert.doesNotMatch(String(g.accounts[0].detail), /undefined/);
});

await ta('raccoon 里 enabled:false 的账号不参与巡检（a.enabled !== false 写成 || 会把它放进来）', async () => {
  const h = harness({
    // 注意路径里的 channel-pack 是 Windows 反斜杠拼出来的，用 includes 判，别按 '-' 切
    stateByPath: (p, d) => (String(p).includes('channel-pack')
      ? { accounts: [
        { provider: 'raccoon', enabled: false, nickname: '已停用号', credentialRef: 'r1' },
        { provider: 'raccoon', enabled: true, nickname: '在跑号', credentialRef: 'r2' },
      ] } : (d || {})),
    yaml: { load: () => ({ refs: {} }) },
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform && /小浣熊/.test(x.platform));
  assert.ok(g, '应该有浣熊分组（两个号都没有凭据，各自会出一行「凭据缺失」）');
  const blob = JSON.stringify(g);
  assert.ok(blob.includes('在跑号'), '启用的号要出现在总览里');
  assert.ok(!blob.includes('已停用号'), '停用的号不该被拉去巡检');
});

await ta('DuMate 只认 a.ok === true，字符串 "true" 不算签成（=== 写成 !== 会反过来）', async () => {
  const h = harness({
    stateByPath: (p, d) => (String(p).includes('dumate-checkin.json')
      ? { date: TODAY, accounts: [{ name: '假布尔', ok: 'true', totalPoints: 10 }] } : (d || {})),
  });
  await h.run();
  const g = h.sent[0].body.groups.find((x) => x.platform && /DuMate|搭子/i.test(x.platform));
  assert.ok(g, '应该有搭子分组');
  assert.notEqual(g.accounts[0].today, 'signed', '字符串 true 不能当签成');
});

await ta('Qoder 窗口起点：winMs 正好等于 now 时按「上游 endAt - 24h」起窗，不许退回本地 10:00（> 写成 >= 会多算一整天）', async () => {
  const realNow = Date.now;
  const T = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
  Date.now = () => T;
  try {
    const h = harness({
      stateByPath: (p, d) => {
        const q = String(p);
        if (q.includes('.qoder-auto-checkin.cn.json')) return { regions: { cn: { window: T, doneAccountIds: [] } } };
        if (q.includes('.qoder-accounts.cn.json')) return { accounts: [{ id: 'acc-0001', accountName: '甲' }] };
        if (q.includes('.qoder-pool.cn.json')) return { credits: { 'acc-0001': [{ atMs: T - 23 * 3600_000 }] } };
        return d || {};
      },
    });
    await h.run();
    const g = h.sent[0].body.groups.find((x) => x.platform === 'Qoder');
    assert.ok(g, '应该有 Qoder 分组');
    assert.equal(g.accounts[0].today, 'unsigned', 'winMs==now 走的是「退化到本地 10:00」，昨日 13:00 不算本窗；只有 >= 才把它算进来');
  } finally { Date.now = realNow; }
});

await ta('灵犀 refresh 回 ok:true 但 status 是空串时不算新值：30 秒内第二次请求仍要问插件（&& 写成 || 会把空串缓存掉）', async () => {
  let n = 0;
  const h = harness({ lingxi: () => { n += 1; return { ok: true, status: '' }; } });
  await h.run();
  // 第二次必须带 refresh=1 强制重采集，否则整页 SWR 在 freshUntil 内直接返缓存，根本进不到灵犀段。
  await h.run(undefined, { pathname: '/api/accounts-overview', searchParams: new URLSearchParams('refresh=1') });
  assert.equal(n, 2, '空 status 不能进灵犀缓存：强制刷新时仍要再问一次插件');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;