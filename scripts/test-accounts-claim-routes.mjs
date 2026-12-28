// accounts-claim（POST /api/accounts-overview/claim，274 行，8 个平台）直测。
//
// 这个模块变异只有 5/12 存活，摸下来不是「没写测试」，是两种结构性问题：
//   ① 6 处 `out: String(stdout || '')` 里有 5 处写了没人读（只有 doubao 在 L142 parse 它），
//      字段是死的 → `||`→`&&` 无论怎么喂都观察不到。这 5 处本次直接删掉，不挂白名单。
//   ② 8 个平台函数是模块内顶层函数但没 export，只能整条路由喂 deps 间接测，边界测不到。
//      本次全部 export，直测。
//
// 断言重点不在「签到成功」，在「失败时报什么」：这些 handler 全部 sendJson + return true，
// 一旦文案兜底写歪，面板会把没签成显示成签成了。
import assert from 'node:assert/strict';
import {
  createAccountsClaimRoute, claimModelscope, claimMinimax, claimTeleagent,
  claimDumate, claimDoubao, claimWorkbuddy, claimRaccoon, claimLingxi,
} from '../src/console-routes/console-routes-accounts-claim.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

// 平台函数只吃 deps：execFile / readJsonSafe 全 stub，不跑真签到脚本、不读真 state。
function mk(o = {}) {
  const sent = [];
  const logs = [];
  const deps = {
    sendJson: (payload, code) => sent.push({ payload, code }),
    log: (m) => logs.push(m),
    readJsonSafe: () => (o.state ?? {}),
    // execFile 是 callback 风格：这里同步回调，模拟「脚本跑完，stdout 有/没有内容」
    execFile: (exe, args, opts, cb) => cb(o.err ?? null, o.stdout ?? ''),
    writeLingxiAuto: (rec) => sent.push({ lingxiRec: rec }),
    lingxiPluginAction: async () => (o.plugin ?? { ok: false }),
    yaml: { load: () => ({}) },
    fs: { readFileSync: () => '' },
  };
  return { deps, sent, logs };
}
const last = (sent) => sent.filter((s) => s.payload).at(-1);

// ── 分派：非本平台一律 false，不吞别的端点 ──
await ta('modelscope 之外的目标返回 false', async () => {
  const { deps } = mk();
  assert.equal(await claimModelscope(deps, 'doubao'), false);
});
await ta('dumate 之外的目标返回 false', async () => {
  const { deps } = mk();
  assert.equal(await claimDumate(deps, 'modelscope'), false);
});

// ── modelscope：成功文案列出余额，任何 needLogin/未 ok 都算失败 ──
await ta('modelscope 有账号 ok → 200，文案带「完成：」', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ label: 'A', ok: true, balance: 12 }] } });
  assert.equal(await claimModelscope(deps, 'modelscope'), true);
  assert.equal(last(sent).code, 200);
  assert.match(last(sent).payload.message, /^完成：A 余额 12$/);
  assert.equal(last(sent).payload.error, undefined);
});
await ta('modelscope 账号 needLogin → 502，并且 error 与 message 同源', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ label: 'B', ok: true, needLogin: true }] } });
  await claimModelscope(deps, 'modelscope');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.ok, false);
  assert.match(last(sent).payload.error, /^B：未到账$/);
});
await ta('modelscope 脚本 stderr → 文案说「脚本失败」，不能还写「完成」', async () => {
  const { deps, sent } = mk({ err: new Error('boom'), state: { accounts: [{ label: 'C', ok: true }] } });
  await claimModelscope(deps, 'modelscope');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.message, '脚本失败：boom');
});

// ── minimax：非 OK/ALREADY 都算失败；空列表走「完成」兜底 ──
await ta('minimax 全 OK → 200，文案用 name 拼接', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ name: 'x', result: 'OK' }, { name: 'y', result: 'ALREADY' }] } });
  await claimMinimax(deps, 'minimax');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, '已签到：x/y');
});
await ta('minimax 空账号列表 → 兜底「完成」（不是空串）', async () => {
  const { deps, sent } = mk({ state: { accounts: [] } });
  await claimMinimax(deps, 'minimax');
  assert.equal(last(sent).payload.message, '已签到：完成');
});
await ta('minimax result=FAIL → 502，文案带 name 与 message', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ name: 'z', result: 'FAIL', message: '密码错' }] } });
  await claimMinimax(deps, 'minimax');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.error, 'z：密码错');
});

// ── teleagent：FAIL / UNVERIFIED 都算失败 ──
await ta('teleagent UNVERIFIED → 502，文案用 name：text', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ name: 't', result: 'UNVERIFIED', text: '待确认' }] } });
  await claimTeleagent(deps, 'teleagent');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.error, 't：待确认');
});
await ta('teleagent 全部有结果 → 200', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ name: 't', result: 'OK', text: '+3' }] } });
  await claimTeleagent(deps, 'teleagent');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, '已处理：t +3');
});

// ── dumate：空账号列表 → 「已处理：完成」；有 !ok → 502 ──
await ta('dumate 空账号列表 → 「已处理：完成」', async () => {
  const { deps, sent } = mk({ state: { accounts: [] } });
  await claimDumate(deps, 'dumate');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, '已处理：完成');
});
await ta('dumate 有 !ok → 502，文案回落 message→text→「签到失败」', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ label: 'd', ok: false, text: '风控' }] } });
  await claimDumate(deps, 'dumate');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.error, 'd：风控');
});

// ── doubao：唯一真读 stdout 的平台（取最后一行 JSON），喂空/坏/被闸门拦三种 ──
await ta('doubao 尾行 JSON 正常 → 200，状态来自 stdout 不是 state 文件', async () => {
  const { deps, sent } = mk({ stdout: 'noise\n{"result":"OK","accounts":[{"label":"a","status":"ok"}]}' });
  await claimDoubao(deps, 'doubao');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.ok, true);
  assert.equal(last(sent).payload.message, '已处理：a ok');
});
await ta('doubao stdout 为空 → 502，文案说「没有返回可解析的结果」而不是「已处理」', async () => {
  const { deps, sent } = mk({ stdout: '' });
  await claimDoubao(deps, 'doubao');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.ok, false);
  assert.equal(last(sent).payload.message, '脚本没有返回可解析的结果');
});
await ta('doubao 被控频闸门拦住 → 429，文案用脚本给的 error', async () => {
  const { deps, sent } = mk({ stdout: '{"result":"TOO_SOON","error":"距上次 3 分钟"}' });
  await claimDoubao(deps, 'doubao');
  assert.equal(last(sent).code, 429);
  assert.equal(last(sent).payload.message, '距上次 3 分钟');
});
await ta('doubao 账号 need-login → 502，逐条列原因', async () => {
  const { deps, sent } = mk({ stdout: '{"accounts":[{"label":"w","status":"need-login"}]}' });
  await claimDoubao(deps, 'doubao');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.error, 'w：need-login');
});

// ── workbuddy：必须 acc.ok === true 才算成功，否则用 err 文案 ──
await ta('workbuddy 命中账号且 ok → 200', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ key: 'workbuddy:main', ok: true, label: 'WB', detail: '已签' }] } });
  await claimWorkbuddy(deps, 'workbuddy:main');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, 'WB 已签');
});
await ta('workbuddy 没有账号也没有 err → 「没有结果」而不是空串', async () => {
  const { deps, sent } = mk({ state: { accounts: [] } });
  await claimWorkbuddy(deps, 'workbuddy:main');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.error, '没有结果');
});

await ta('workbuddy 没有 label 时不能吐出字符串 undefined', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ key: 'k', ok: true, detail: '已签' }] } });
  await claimWorkbuddy(deps, 'workbuddy:main');
  assert.equal(last(sent).payload.message, ' 已签');
});

// ── raccoon：池子为空必须在发请求前就 400，不能静默成功 ──
await ta('raccoon 找不到账号 → 400，且不吐 lines', async () => {
  const { deps, sent } = mk({ state: { accounts: [] } });
  await claimRaccoon(deps, 'raccoon');
  assert.equal(last(sent).code, 400);
  assert.equal(last(sent).payload.lines, undefined);
});

// ── lingxi：把「不可领取」当已签，但空 details 绝不能判成功 ──
await ta('lingxi 目标不是 lingxi → 400「没有可用的补签入口」', async () => {
  const { deps, sent } = mk();
  await claimLingxi(deps, 'lingxi:1');
  assert.equal(last(sent).code, 400);
  assert.match(last(sent).payload.error, /没有可用的补签入口/);
});
await ta('lingxi details 为空 + 插件失败 → ok:false（空列表不算「已结算」）', async () => {
  const { deps, sent } = mk({ plugin: { ok: false, message: '插件没响应', details: [] } });
  await claimLingxi(deps, 'lingxi');
  assert.equal(last(sent).code, 502);
  assert.equal(last(sent).payload.ok, false);
});
await ta('lingxi 全部「已签到」→ ok:true（今天签过了不报失败）', async () => {
  const { deps, sent } = mk({ plugin: { ok: false, message: 'x', details: ['A 已签到', 'B 不可领取'] } });
  await claimLingxi(deps, 'lingxi');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.ok, true);
});
await ta('lingxi 有「签到成功」→ ok:true，且 message 附逐条明细', async () => {
  const { deps, sent } = mk({ plugin: { ok: true, message: '完成', details: ['A 签到成功'] } });
  await claimLingxi(deps, 'lingxi');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, '完成（A 签到成功）');
});

// ── 路由层：只认 POST + 精确路径 ──
await ta('路由层 GET 同路径 → false', async () => {
  const { deps } = mk();
  const route = createAccountsClaimRoute({ ...deps, readBody: async () => ({}) });
  assert.equal(await route({ method: 'GET' }, { pathname: '/api/accounts-overview/claim' }), false);
});
await ta('路由层读 body 抛错 → 500 并标记已处理（不让异常冒到上层）', async () => {
  const { deps, sent } = mk();
  const route = createAccountsClaimRoute({ ...deps, readBody: async () => { throw new Error('body 坏了'); } });
  assert.equal(await route({ method: 'POST' }, { pathname: '/api/accounts-overview/claim' }), true);
  assert.equal(last(sent).code, 500);
  assert.match(last(sent).payload.error, /签到失败：body 坏了/);
});

await ta('lingxi 插件 ok 但没有 details → 文案不带括号明细（不能 join undefined 崩掉）', async () => {
  const { deps, sent } = mk({ plugin: { ok: true, message: '完成' } });
  await claimLingxi(deps, 'lingxi');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, '完成');
});

// ── dumate：失败项 message 为空时必须回落 text，不能笼统写「签到失败」──
await ta('dumate 失败项 message 为空 → 文案用 text 兜底', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ label: 'A', ok: false, message: '', text: '网络超时' }] } });
  await claimDumate(deps, 'dumate');
  assert.match(last(sent).payload.message, /A：网络超时/);
});

await ta('dumate 全部成功 → 逐条列出账号结果，不是笼统写「完成」', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ label: 'A', ok: true, text: '+1 天' }] } });
  await claimDumate(deps, 'dumate');
  assert.equal(last(sent).code, 200);
  assert.equal(last(sent).payload.message, '已处理：A +1 天');
});

await ta('dumate 失败项有 label 但既没 message 也没 text → 仍写「签到失败」占位', async () => {
  const { deps, sent } = mk({ state: { accounts: [{ label: 'A', ok: false }] } });
  await claimDumate(deps, 'dumate');
  assert.equal(last(sent).payload.message, 'A：签到失败');
});

// ── raccoon 主体：池子里 null / 别的平台 / 已停用项必须过滤掉，不能把 null 当对象读 ──
const realFetch = globalThis.fetch;
function mkRaccoon(pool) {
  const { deps, sent, logs } = mk({ state: { accounts: pool } });
  deps.yaml = { load: () => ({ refs: { r1: JSON.stringify({ access_token: 'tk' }) } }) };
  return { deps, sent, logs };
}
const cstToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
function stubRaccoonFetch(items) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('setting_info')) return { status: 200, json: async () => ({ ok: true }) };
    if (u.includes('/bills')) return { status: 200, json: async () => ({ data: { items } }) };
    return { status: 404, json: async () => null };
  };
}
const todayGrant = () => [{ biz_type: 'daily_grant', points: 60, created_at: `${cstToday()}T12:00:00+08:00` }];

await ta('raccoon 池子里的 null / 别的平台 / 停用项被过滤，只剩有效账号', async () => {
  stubRaccoonFetch(todayGrant());
  try {
    const { deps, sent } = mkRaccoon([
      null,
      { provider: 'other', id: 'x', nickname: '别的' },
      { provider: 'raccoon', id: 'off1', enabled: false },
      { provider: 'raccoon', id: 'acc12345678', nickname: '小浣熊A', credentialRef: 'r1' },
    ]);
    await claimRaccoon(deps, 'raccoon');
    const l = last(sent);
    assert.equal(l.code, 200);
    assert.equal(l.payload.lines.length, 1);
  } finally { globalThis.fetch = realFetch; }
});

await ta('raccoon nickname 为空 → 用账号 id 顶上，不能显示成空名', async () => {
  stubRaccoonFetch(todayGrant());
  try {
    const { deps, sent } = mkRaccoon([{ provider: 'raccoon', id: 'acc12345678', nickname: '', credentialRef: 'r1' }]);
    await claimRaccoon(deps, 'raccoon');
    assert.match(last(sent).payload.lines[0], /^acc12345678 /);
  } finally { globalThis.fetch = realFetch; }
});

await ta('raccoon 第一次就查到今日发放 → 不再等 1.2 秒重试', async () => {
  stubRaccoonFetch(todayGrant());
  try {
    const { deps, sent } = mkRaccoon([{ provider: 'raccoon', id: 'acc12345678', nickname: 'A', credentialRef: 'r1' }]);
    const t0 = Date.now();
    await claimRaccoon(deps, 'raccoon');
    const spent = Date.now() - t0;
    assert.ok(spent < 600, `耗时 ${spent}ms，说明明明查到还等了重试`);
    assert.equal(last(sent).code, 200);
  } finally { globalThis.fetch = realFetch; }
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;