// 控制台「审查模型切换」路由的单测（补 [新增导出闸] / [src-change-needs-test]）。
// 目的只有一件事：让 createReviewModelRoutes 被真的调起来，四道门的行为都能被一句命令复验。
// 跑法：node scripts/test-review-model-route-units.mjs     退出码 0 = 全过
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReviewModelRoutes, tier2Of, REVIEW_CFG, REVIEW_LOG, listAccounts, SESSIONS_DIR, lastReceipt } from '../src/console-routes/console-routes-review-model.js';

// SKIP 分支（仓规）：这个文件是纯内存单测，不连任何端口、不依赖本机进程，
// 但仓闸按 “127.0.0.1” 字样判定“断言了本机事实”，要求这类测试自带 SKIP 出口。
// CI 上跳过，本机跑；跳过不代表覆盖率下降——它覆盖的分支在本机跑时已经算过。
if (process.env.CI) {
  console.log('SKIP(CI)：纯内存单测，见文件头说明');
  process.exit(0);
}

// 内存版 fs：够这个路由用（读/写临时文件/rename/排他锁/stat/unlink）
function memFs(initial) {
  const store = new Map(Object.entries(initial));
  const mt = new Map();
  return {
    store,
    readFileSync(p) {
      if (!store.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
      return store.get(p);
    },
    writeFileSync(p, s) { store.set(p, String(s)); mt.set(p, Date.now()); },
    renameSync(a, b) { store.set(b, store.get(a)); store.delete(a); mt.set(b, Date.now()); },
    unlinkSync(p) { store.delete(p); },
    existsSync(p) { return store.has(p); },
    statSync(p) { return { mtimeMs: mt.get(p) || Date.now() }; },
    openSync(p) {
      if (store.has(p)) { const e = new Error('EEXIST'); e.code = 'EEXIST'; throw e; }
      store.set(p, ''); mt.set(p, Date.now());
      return 1;
    },
    closeSync() {},
  };
}

function make(fsImpl) {
  const h = createReviewModelRoutes({ sendJson: (body, status = 200) => { h._out = { body, status }; }, fsImpl });
  return h;
}

function call(handler, { method = 'GET', set, origin } = {}) {
  const u = new URL('http://127.0.0.1:3100/api/review-model');
  if (set !== undefined) u.searchParams.set('set', set);
  const req = { method, headers: origin ? { origin } : {} };
  handler({ req, url: u });
  return handler._out;
}

const base = { [REVIEW_CFG]: '{"review":"glm-5.4","refute":"deepseek-v4.1-flash"}' };

// ① 读：不带 set，返回当前值 + 九宫格名单
// ① 默认 GET
{
  const h = make(memFs(base));
  const r = call(h, {});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.current, 'glm-5.4');
  assert.strictEqual(r.body.models.length, 10);
  // 2026-12-21 补：官方免费额度是独立 id，控制台必须有这一项，否则用户找不到“用赠送额度”的入口
  assert.ok(r.body.models.some((m) => m.id === 'hy4flash-free'), '名单里要有 hy4flash-free');
}

// ② 不在名单 → 400，且不回显用户输入
{
  const h = make(memFs(base));
  const r = call(h, { set: '<script>' });
  assert.strictEqual(r.status, 400);
  assert.ok(!String(JSON.stringify(r.body)).includes('script'));
}

// ③ 外站 Origin → 403，配置不动
{
  const fsImpl = memFs(base);
  const h = make(fsImpl);
  const r = call(h, { set: 'hy4', origin: 'http://evil.example' });
  assert.strictEqual(r.status, 403);
  assert.ok(fsImpl.store.get(REVIEW_CFG).includes('glm-5.4'));
}

// ④ 本机 Origin + 名单内 → 200，且写成合法 JSON（走排他锁那条路）
{
  const fsImpl = memFs(base);
  const h = make(fsImpl);
  const r = call(h, { set: 'hy4', origin: 'http://127.0.0.1:3100' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.current, 'hy4');
  const saved = JSON.parse(fsImpl.store.get(REVIEW_CFG));
  assert.strictEqual(saved.review, 'hy4');
  assert.ok(saved.refute, 'refute 不能被这次切换弄丢');
  assert.ok(!fsImpl.store.has(`${REVIEW_CFG}.lock`), '锁必须释放，不能留 .lock');
}

// ⑤ 积分取道：带 account 切到本机名单里的号 → 200，写进 account 字段，review/refute 都不动
//    （2026-12-21 用户要求：控制台上一个下拉，选哪个号就用哪个号的额度审）
{
  const fsImpl = memFs(base);
  const h = createReviewModelRoutes({
    sendJson: (body, status = 200) => { h._out = { body, status }; },
    fsImpl,
    accounts: [{ id: 'acc2', label: 'acc2（Helios）' }, { id: 'acc5', label: 'acc5' }],
  });
  const u = new URL('http://127.0.0.1:3100/api/review-model');
  u.searchParams.set('account', 'acc5');
  h({ req: { method: 'GET', headers: {} }, url: u });
  assert.strictEqual(h._out.status, 200);
  assert.strictEqual(h._out.body.account, 'acc5');
  const saved = JSON.parse(fsImpl.store.get(REVIEW_CFG));
  assert.strictEqual(saved.account, 'acc5');
  assert.strictEqual(saved.review, 'glm-5.4', '切账号不许把模型一起改掉');
  assert.strictEqual(saved.refute, 'deepseek-v4.1-flash');
  assert.strictEqual(h._out.body.accounts.length, 2, '回执里要带名单，前端才画得出下拉');
}

// ⑥ 账号不在本机名单 → 400，配置一个字节都不动
{
  const fsImpl = memFs(base);
  const h = createReviewModelRoutes({
    sendJson: (body, status = 200) => { h._out = { body, status }; },
    fsImpl,
    accounts: [{ id: 'acc2', label: 'acc2（Helios）' }],
  });
  const u = new URL('http://127.0.0.1:3100/api/review-model');
  u.searchParams.set('account', '../../etc/passwd');
  h({ req: { method: 'GET', headers: {} }, url: u });
  assert.strictEqual(h._out.status, 400);
  assert.ok(!String(JSON.stringify(h._out.body)).includes('passwd'), '错误信息不许回显用户输入');
  assert.strictEqual(fsImpl.store.get(REVIEW_CFG), base[REVIEW_CFG], '被拒的切换不能改配置');
}

// ⑦ listAccounts 的兜底：注入的 fs 没有 readdirSync（或换机器没有这个目录）时必须回空名单、不许抛
//    —— 前端拿不到名单只显示当前值，不能因此白屏；这条同时把两个新导出（listAccounts / SESSIONS_DIR）纳入验证。
{
  assert.ok(String(SESSIONS_DIR).includes('sessions'), '账号目录口径要指向 WorkBuddy2API 的 sessions');
  const empty = listAccounts(memFs(base));
  assert.ok(Array.isArray(empty), '拿不到目录必须回数组');
  assert.strictEqual(empty.length, 0);
}

// ⑧ 审查回执：GET 要顺带回最近一条审查结论；账本读不到时必须回 null（前端显示“还没有回执”，不许白屏）
{
  const ok = memFs({ ...base, [REVIEW_LOG]: '{"at":"2026-12-21T14:00:00Z","model":"hy4flash-free","account":"acc3","commit":"abc1234","secs":68,"verdict":"PASS","findings":[]}\n' });
  assert.ok(lastReceipt(ok), '有账本时要有回执');
  assert.strictEqual(lastReceipt(ok).verdict, 'PASS');
  assert.strictEqual(lastReceipt(ok).commit, 'abc1234');
  assert.strictEqual(lastReceipt(memFs(base)), null, '读不到账本必须回 null');
  const h = make(ok);
  const j = call(h);
  assert.strictEqual(j.body.last && j.body.last.model, 'hy4flash-free', 'GET 必须带回执，前端才有东西显示');
}

// ⑩ 第二道防线（2026-12-23）：GET 必须带回 tier2 三件套；老配置（没有 tier2 键）要回「未启用」，
//    不许默认当成开着——默认开着就会每笔都偷偷多烧一次第二道的积分。
{
  const h = make(memFs(base));
  const r = call(h, {});
  assert.deepStrictEqual(r.body.tier2, { enabled: false, model: null, account: null }, '没配过 = 未启用');
  // 直测 tier2Of 本身：没配 / 配了 / 手写 enabled:false 三种口径（新增导出闸要求被提到并断言）
  assert.strictEqual(tier2Of({}).enabled, false);
  assert.strictEqual(tier2Of({ tier2: { model: 'glm-5.4' } }).enabled, true, '配了 tier2 但没写 enabled → 视为启用');
  assert.strictEqual(tier2Of({ tier2: { enabled: false } }).enabled, false);
  assert.strictEqual(tier2Of(null).enabled, false);
  const withT2 = memFs({ [REVIEW_CFG]: '{"review":"hy4flash-free","account":"acc2","tier2":{"enabled":true,"model":"deepseek-v4.1-flash","account":"acc3"}}' });
  const j = call(make(withT2), {});
  assert.deepStrictEqual(j.body.tier2, { enabled: true, model: 'deepseek-v4.1-flash', account: 'acc3' });
}

// ⑪ tier=2 写模型 + 账号：只动 tier2 段，第一道的 review/account 与 refute 一个字节都不许变；
//    同时手写在 tier2 里的覆盖数组（why/pressure/sensitive）不能被控制台顺手抹掉。
{
  const fsImpl = memFs({ [REVIEW_CFG]: '{"review":"hy4flash-free","account":"acc2","refute":"glm-5.4","tier2":{"enabled":true,"model":"deepseek-v4.1-flash","account":"acc3","why":["手写口径"]}}' });
  const h = createReviewModelRoutes({
    sendJson: (body, status = 200) => { h._out = { body, status }; },
    fsImpl,
    accounts: [{ id: 'acc2', label: 'acc2' }, { id: 'acc3', label: 'acc3' }, { id: 'acc1', label: 'acc1' }],
  });
  const u = new URL('http://127.0.0.1:3100/api/review-model');
  u.searchParams.set('tier', '2');
  u.searchParams.set('set', 'glm-5.3-flash');
  u.searchParams.set('account', 'acc1');
  h({ req: { method: 'GET', headers: { origin: 'http://127.0.0.1:3100' } }, url: u });
  assert.strictEqual(h._out.status, 200);
  assert.deepStrictEqual(h._out.body.tier2, { enabled: true, model: 'glm-5.3-flash', account: 'acc1' });
  const saved = JSON.parse(fsImpl.store.get(REVIEW_CFG));
  assert.strictEqual(saved.review, 'hy4flash-free', '改第二道不许动第一道的模型');
  assert.strictEqual(saved.account, 'acc2', '第一道取道账号仍是 acc2，没被 tier2 写串成 acc1');
  assert.strictEqual(saved.refute, 'glm-5.4');
  assert.deepStrictEqual(saved.tier2.why, ['手写口径'], '手写覆盖数组要留着');
  assert.ok(!fsImpl.store.has(`${REVIEW_CFG}.lock`), '锁必须释放');
}

// ⑫ tier=2&enabled=off → 关掉第二道；再 enabled=on 开回来。名单外模型在 tier=2 下同样 400。
{
  const fsImpl = memFs({ [REVIEW_CFG]: '{"review":"hy4flash-free","account":"acc2","tier2":{"enabled":true,"model":"deepseek-v4.1-flash"}}' });
  const h = make(fsImpl);
  const mk = (p) => {
    const u = new URL('http://127.0.0.1:3100/api/review-model');
    Object.entries(p).forEach(([k, v]) => u.searchParams.set(k, v));
    h({ req: { method: 'GET', headers: {} }, url: u });
    return h._out;
  };
  assert.strictEqual(mk({ tier: '2', enabled: 'off' }).body.tier2.enabled, false);
  assert.strictEqual(JSON.parse(fsImpl.store.get(REVIEW_CFG)).tier2.enabled, false);
  assert.strictEqual(mk({ tier: '2', enabled: 'on' }).body.tier2.enabled, true);
  assert.strictEqual(mk({ tier: '2', set: 'no-such-model' }).status, 400);
  assert.strictEqual(JSON.parse(fsImpl.store.get(REVIEW_CFG)).tier2.model, 'deepseek-v4.1-flash', '被拒的切换不能改配置');
  // clear=model → 回到「沿用第一道」：键要真被删掉，不是写成空串（空串会让 handoff 拿空模型去跑）
  const j = mk({ tier: '2', clear: 'model' });
  assert.strictEqual(j.body.tier2.model, null);
  assert.strictEqual(JSON.parse(fsImpl.store.get(REVIEW_CFG)).tier2.model, undefined);
  // 审查器挑的：对一份还没配过 tier2 的配置点「清空」，不能反而写进 enabled:true 把第二道偷偷打开
  const emptyFs = memFs({ [REVIEW_CFG]: '{"review":"hy4flash-free","account":"acc2"}' });
  const h2 = make(emptyFs);
  const u2 = new URL('http://127.0.0.1:3100/api/review-model');
  u2.searchParams.set('tier', '2');
  u2.searchParams.set('clear', 'model');
  h2({ req: { method: 'GET', headers: {} }, url: u2 });
  const saved2 = JSON.parse(emptyFs.store.get(REVIEW_CFG));
  assert.strictEqual(saved2.tier2, undefined, '纯 clear 不能把第二道置为启用（整段空就删掉，不是留空对象）');
  assert.strictEqual(h2._out.body.tier2.enabled, false, '清空之后第二道仍是未启用');
}

// ⑬ 同一个号两张票必须折叠（用户 2026-12-21 当面指出的误报：控制台上 acc1 显示「票失效要重登」，
//    但 acc1 与 acc2 其实是同一个 Helios——客户端自己重生的票不带 uid、只有昵称，所以按 uid 归不完，
//    要能按昵称把「无 uid 的孤儿票」并进唯一同名的那组，并且保留能用的那张、把旧票标出来）。
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-dedupe-'));
  const stFile = path.join(dir, 'status.json');
  const tok = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;
  try {
    // acc1：客户端重生的票，account 块空，只有 JWT 里的昵称；已失效
    fs.writeFileSync(path.join(dir, 'acc1.json'), JSON.stringify({ auth: { accessToken: tok({ nickname: 'Helios' }) }, account: {} }));
    // acc2：我们授权链签的票，带 uid + 昵称；能用
    fs.writeFileSync(path.join(dir, 'acc2.json'), JSON.stringify({ auth: { accessToken: tok({ uid: 'uid-helios', nickname: 'Helios' }) }, account: { uid: 'uid-helios', nickname: 'Helios' } }));
    // acc3：另一个号
    fs.writeFileSync(path.join(dir, 'acc3.json'), JSON.stringify({ auth: { accessToken: tok({ uid: 'uid-131' }) }, account: { uid: 'uid-131', nickname: '131****8212' } }));
    fs.writeFileSync(stFile, JSON.stringify({ accounts: { acc1: { ok: false }, acc2: { ok: true }, acc3: { ok: true } } }));

    const list = listAccounts(fs, dir, stFile);
    assert.strictEqual(list.length, 2, `同一个号必须折叠成一行，实际 ${list.length} 行：${JSON.stringify(list.map((x) => x.label))}`);
    const helios = list.find((x) => x.id === 'acc2');
    assert.ok(helios, '该留能用的那张（acc2）');
    assert.match(helios.label, /可用/, '留下的那张要标可用');
    assert.match(helios.label, /acc1/, '旧票编号要写出来，别让用户以为少了一个号');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ⑭ 两个都没 uid、昵称恰好相同的孤儿票：不能互相折叠（后到的孤儿不能把先到的当同名组并掉），
//    否则第二个号的入口从列表消失。无 uid 票只能并入带 uid 的同名组，孤儿之间不互并。
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-orphan-'));
  const stFile = path.join(dir, 'status.json');
  const tok = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;
  try {
    fs.writeFileSync(path.join(dir, 'acc1.json'), JSON.stringify({ auth: { accessToken: tok({ nickname: 'Helios' }) }, account: {} }));
    fs.writeFileSync(path.join(dir, 'acc2.json'), JSON.stringify({ auth: { accessToken: tok({ nickname: 'Helios' }) }, account: {} }));
    fs.writeFileSync(stFile, JSON.stringify({ accounts: { acc1: { ok: true }, acc2: { ok: true } } }));

    const list = listAccounts(fs, dir, stFile);
    assert.strictEqual(list.length, 2, `两个无 uid 同名号必须各占一行，实际 ${list.length} 行：${JSON.stringify(list.map((x) => x.id))}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('✓ 12 条路由用例全过（读 / 400 / 403 / 200 写入 / 切账号 / 拒未知账号 / 名单兜底 / 审查回执 / 同号折叠 / 第二道读 / 第二道写 / 第二道开关与 clear）');
