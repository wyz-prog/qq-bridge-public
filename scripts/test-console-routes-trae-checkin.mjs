// Trae 签到路由搬出后的功能校验（2026-12-15 第三刀）。
//
// 这里的判据不是「函数被调用了」，而是「行为没变」：
//   · 没命中的路径必须原样交给下游（返回 false），否则后面几十个路由全哑；
//   · GET 必须还能拼出 ok/accounts/daemon 三个字段的结构；
//   · 60 秒缓存必须还在（面板 5 秒轮询一次，没缓存就变成每 5 秒打三遍 Trae 上游）。
//
// 刻意不测 POST 的成功路径 —— 2026-12-19 起这条限制取消了：路由现在接受注入的外部执行器
// （deps.execFile），假执行器不会真跑 D:/TraeAccounts/daily-checkin.mjs 去签到，
// 于是「成功 / 业务失败 / 脚本不存在」三条路都能验，而且不联网、不碰账号库。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTraeCheckinRoutes } from '../src/console-routes/console-routes-trae-checkin.js';

const makeDeps = () => {
  const sent = [];
  return {
    sent,
    deps: {
      sendJson: (d, c) => sent.push({ d, c }),
      // 返回空账号库：面板结构照常拼，但不会真的去连 Trae 上游
      readJsonSafe: (file, dflt) => (file.endsWith('accounts.json') ? {} : dflt),
      readBody: async () => ({}),
      log: () => {},
    },
  };
};

test('未命中的路径返回 false，交给下游', async () => {
  const { deps } = makeDeps();
  const routes = createTraeCheckinRoutes(deps);
  assert.equal(await routes({ req: { method: 'GET' }, url: { pathname: '/api/status' } }), false);
  assert.equal(await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin/claim/extra' } }), false);
});

test('方法不匹配也算未命中', async () => {
  const { deps } = makeDeps();
  const routes = createTraeCheckinRoutes(deps);
  assert.equal(await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin' } }), false);
  assert.equal(await routes({ req: { method: 'GET' }, url: { pathname: '/api/trae-checkin/claim' } }), false);
});

test('GET /api/trae-checkin 还能拼出 ok/accounts/daemon', async () => {
  globalThis.__traeCheckin = { at: 0, data: null };
  const { deps, sent } = makeDeps();
  const routes = createTraeCheckinRoutes(deps);
  assert.equal(await routes({ req: { method: 'GET' }, url: { pathname: '/api/trae-checkin' } }), true);
  assert.equal(sent.length, 1);
  const body = sent[0].d;
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.accounts));
  assert.equal(typeof body.daemon.alive, 'boolean');
  assert.equal(typeof body.daemon.intervalH, 'number');
});

test('GET 有 60 秒缓存：第二次直接回同一份，不再重算', async () => {
  globalThis.__traeCheckin = { at: 0, data: null };
  const { deps, sent } = makeDeps();
  const routes = createTraeCheckinRoutes(deps);
  await routes({ req: { method: 'GET' }, url: { pathname: '/api/trae-checkin' } });
  const at1 = sent[0].d.at;
  await routes({ req: { method: 'GET' }, url: { pathname: '/api/trae-checkin' } });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].d.at, at1, '第二次应该命中缓存（时间戳不变）');
});

test('POST claim：userId 格式不对时 400，且绝不执行签到脚本', async () => {
  const { deps, sent } = makeDeps();
  deps.readBody = async () => ({ userId: 'abc' });
  const routes = createTraeCheckinRoutes(deps);
  assert.equal(await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin/claim' } }), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].d.ok, false);
  assert.match(sent[0].d.error, /userId 格式不对/);
  assert.equal(sent[0].c, 400);
});

// ── 以下 2026-12-19 补：变异冒烟实测这个目标 12 个变异只杀 1 个（8.3%）。
// 原因不是「没测」，而是原测试只验了「路由挂得上、字段在」，字段怎么映射、
// 英文错误怎么翻、库里没这个号怎么挡，全都裸奔 —— 把 `||` 改成 `&&`、`===` 改成 `!==`
// 照样全绿。下面四组断言是按「能区分行为」写的，不是按覆盖率写的。
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
// 注意形状：账号库是 `{ uid: <快照> }`，而 statusOfAccount 拿到的形参是 `{ uid, acct: <快照> }`，
// 所以这里给的必须是「快照本身」，多包一层 `{acct:…}` 会让 label 悄悄回退成 uid 前三位。
const webAcct = (token) => ({ source: 'web', label: '152', token, deviceId: 'dev-abcdef' });

/** 打桩 fetch：这些分支要是真去连 api.trae.cn，CI 上就是网状脆弱测试。 */
const withFetch = async (impl, fn) => {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
};

const getOnce = async (readJsonSafe, fetchImpl, run) => {
  globalThis.__traeCheckin = { at: 0, data: null };
  const { deps, sent } = makeDeps();
  deps.readJsonSafe = readJsonSafe;
  if (run) deps.execFile = run;
  await withFetch(fetchImpl, async () => {
    const routes = createTraeCheckinRoutes(deps);
    assert.equal(await routes({ req: { method: 'GET' }, url: { pathname: '/api/trae-checkin' } }), true);
  });
  return sent[0].d;
};

/** 假的外部脚本执行器：记录每笔调用，按 handler 决定这次是成功还是失败。 */
const fakeRun = (handler) => {
  const calls = [];
  const fn = (file, args, opts, cb) => {
    const rec = { file, args, opts };
    calls.push(rec);
    handler(rec, cb);
  };
  fn.calls = calls;
  return fn;
};

const claimOnce = async (run) => {
  const { deps, sent } = makeDeps();
  deps.readBody = async () => ({});
  deps.execFile = run;
  const routes = createTraeCheckinRoutes(deps);
  await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin/claim' } });
  return sent[0];
};

test('web 账号：句柄/别名/设备尾号/剩余时长/额度都对，且不走解密那条路', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const body = await getOnce(
    (file, dflt) => (file.endsWith('accounts.json')
      ? { user_123456789: webAcct(`h.${b64url({ exp })}.s`) }
      : { at: new Date().toISOString() }),
    async () => ({ status: 200, json: async () => ({ checked_in: true, credits: 7 }) }),
  );
  const a = body.accounts[0];
  assert.equal(a.key, '456789');
  assert.equal(a.label, '152', '有 label 就用 label 前三位');
  assert.equal(a.source, '网页版');
  assert.equal(a.deviceTail, 'cdef');
  assert.equal(a.checkedIn, true);
  assert.equal(a.credits, 7);
  assert.equal(a.error, '', '成功时不该有错误文案');
  assert.ok(a.tokenLeftH > 0.9 && a.tokenLeftH < 1.1, `剩余应约 1 小时，实际 ${a.tokenLeftH}`);
  assert.equal(body.daemon.alive, true, '心跳是刚刚的，守护应该算活着');
});

test('上游给英文 message 时翻成人话；返回非 JSON / 网络异常各回各的话', async () => {
  const readLib = (file, dflt) => (file.endsWith('accounts.json')
    ? { user_123456789: webAcct('h.e30.s') }
    : { at: new Date().toISOString() });
  const cases = [
    {
      name: '9001 登录失效',
      impl: async () => ({ status: 200, json: async () => ({ checked_in: false, message: 'not able to authenticate' }) }),
      check: (a) => {
        assert.match(a.error, /登录态已失效/, '英文原文不该直接甩给用户');
        assert.equal(a.checkedIn, false);
        assert.equal(a.credits, null, '上游没给额度就别编一个');
      },
    },
    {
      name: '非 JSON',
      impl: async () => ({ status: 200, json: async () => null }),
      check: (a) => assert.match(a.error, /接口返回非 JSON/),
    },
    {
      name: '网络抛错',
      impl: async () => { throw new Error('boom'); },
      check: (a) => assert.equal(a.error, 'boom', '异常文案只透 message，不该带上 Error: 前缀'),
    },
    {
      name: '非 200',
      impl: async () => ({ status: 502, json: async () => ({}) }),
      check: (a) => assert.match(a.error, /status HTTP 502/),
    },
  ];
  for (const c of cases) {
    const body = await getOnce(readLib, c.impl);
    assert.equal(body.ok, true, `${c.name}：整轮读取本身还是成功的`);
    c.check(body.accounts[0]);
  }
});

test('POST claim：账号库里没这个句柄时回 400，且绝不执行签到脚本', async () => {
  const { deps, sent } = makeDeps();
  deps.readBody = async () => ({ userId: '456789' });
  // 返回 null 而不是 {}：这条同时守住「账号库读坏了也不许把请求打成 500」
  deps.readJsonSafe = () => null;
  const routes = createTraeCheckinRoutes(deps);
  await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin/claim' } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].c, 400);
  assert.match(sent[0].d.error, /找不到该账号/);
});

test('POST claim：后缀撞出两个号时不猜，直接报 400', async () => {
  const { deps, sent } = makeDeps();
  deps.readBody = async () => ({ userId: '456789' });
  deps.readJsonSafe = () => ({ a_123456789: {}, b_223456789: {} });
  const routes = createTraeCheckinRoutes(deps);
  await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin/claim' } });
  assert.equal(sent[0].c, 400);
  assert.match(sent[0].d.error, /句柄不唯一/);
});

test('claim 全量成功：ok/exitCode/lines 都对，且把旧缓存作废', async () => {
  globalThis.__traeCheckin = { at: 123, data: { ok: true } };
  const run = fakeRun((c, cb) => cb(null, '[10:00] 签到完成：3/3\n'));
  const r = await claimOnce(run);
  assert.equal(r.d.ok, true);
  assert.equal(r.d.exitCode, 0);
  assert.deepEqual(r.d.lines, ['签到完成：3/3'], '输出首的时间前缀要去掉');
  assert.equal(run.calls[0].opts.env.TRAE_CHECKIN_ONLY, '', '不传号就是全量，必须给空串而不是 undefined');
  assert.equal(globalThis.__traeCheckin.at, 0, '签到后旧缓存必须作废，否则按钮点了卡片还显示未签');
});

test('claim 业务失败（退出码 1）不算执行错误：ok=false、error 空、exitCode 透出来', async () => {
  const err = Object.assign(new Error('Command failed'), { code: 1 });
  const r = await claimOnce(fakeRun((c, cb) => cb(err, '9074 活动限流\n')));
  assert.equal(r.d.ok, false);
  assert.equal(r.d.error, undefined, '退出码 1 是「有号没签成」，不是脚本跑不起来');
  assert.equal(r.d.exitCode, 1);
  assert.deepEqual(r.d.lines, ['9074 活动限流']);
});

test('claim 脚本根本不存在（ENOENT）时把原因透出来，不当成业务失败', async () => {
  const err = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
  const r = await claimOnce(fakeRun((c, cb) => cb(err, '')));
  assert.equal(r.d.ok, false);
  assert.equal(r.d.error, 'spawn ENOENT', '执行错误只透 message，不带 Error: 前缀');
  assert.equal(r.d.exitCode, 0);
  assert.deepEqual(r.d.lines, []);
});

test('客户端快照账号：解密成功才发请求，快照串原样交给解密脚本', async () => {
  const run = fakeRun((c, cb) => cb(null, 'DECRYPT_RESULT:tok-abc\n'));
  const body = await getOnce(
    (file, dflt) => (file.endsWith('accounts.json')
      ? { user_987654321: { source: 'desktop', label: '131', snapshot: 'SNAP-1' } }
      : dflt),
    async () => ({ status: 200, json: async () => ({ checked_in: true, credits: 3 }) }),
    run,
  );
  const a = body.accounts[0];
  assert.equal(run.calls.length, 1, '解密只该跑一次');
  assert.equal(run.calls[0].opts.env.TRAE_CHECKIN_STORAGE, 'SNAP-1', '快照串要原样传，不能被 && 之类的改动吃掉');
  assert.equal(a.source, '客户端快照');
  assert.equal(a.checkedIn, true);
  assert.equal(a.credits, 3);
  assert.equal(a.tokenLeftH, null, '客户端快照型拿不到 token 剩余时长');
});

test('解密没吐出结果：报「解密结果为空」，且一次上游都不打', async () => {
  let hits = 0;
  const body = await getOnce(
    (file, dflt) => (file.endsWith('accounts.json')
      ? { user_987654321: { source: 'desktop', snapshot: 'SNAP-2' } }
      : dflt),
    async () => { hits += 1; return { status: 200, json: async () => ({}) }; },
    fakeRun((c, cb) => cb(null, 'nothing useful\n')),
  );
  const a = body.accounts[0];
  assert.equal(hits, 0, '没拿到 token 就不该去打上游');
  assert.equal(a.checkedIn, null);
  assert.match(a.error, /凭据解密失败：解密结果为空/);
})

test('缓存超过 60 秒就要重算，不是「有 data 就一直用」', async () => {
  globalThis.__traeCheckin = { at: Date.now() - 61_000, data: { ok: true, at: 1, accounts: [], daemon: {} } };
  const { deps, sent } = makeDeps();
  const routes = createTraeCheckinRoutes(deps);
  await routes({ req: { method: 'GET' }, url: { pathname: '/api/trae-checkin' } });
  assert.notEqual(sent[0].d.at, 1, '过期缓存必须重算，否则面板永远显示半小时前的状态');
  assert.ok(sent[0].d.at > Date.now() - 5000);
});

test('心跳：有就回原始时间；没有就给空串，别把 null 甩给页面', async () => {
  const withHb = await getOnce(
    (f, d) => (f.endsWith('accounts.json') ? {} : { at: '2026-12-19T00:00:00.000Z' }),
    async () => ({ status: 200, json: async () => ({}) }),
  );
  assert.equal(withHb.daemon.lastAt, '2026-12-19T00:00:00.000Z');
  assert.equal(withHb.daemon.alive, false, '很久以前的心跳不算活着');
  assert.equal(withHb.daemon.intervalH, 4);

  const noHb = await getOnce(
    (f, d) => (f.endsWith('accounts.json') ? {} : null),
    async () => ({ status: 200, json: async () => ({}) }),
  );
  assert.equal(noHb.daemon.lastAt, '');
  assert.equal(noHb.daemon.alive, false);
});

test('claim 的日志要带最后一行输出，不能一律写「无输出」', async () => {
  const logs = [];
  const { deps } = makeDeps();
  deps.log = (m) => logs.push(m);
  deps.readBody = async () => ({});
  deps.execFile = fakeRun((c, cb) => cb(null, '签到完成：1/3\n'));
  const routes = createTraeCheckinRoutes(deps);
  await routes({ req: { method: 'POST' }, url: { pathname: '/api/trae-checkin/claim' } });
  assert.match(logs[0], /签到完成：1\/3/);
  assert.doesNotMatch(logs[0], /无输出/);
});

test.after(() => { delete globalThis.__traeCheckin; });