// 判据：模型链 / 健康 / 人格训练 / 诊断 8 个端点（src/console-routes-model-chain.js）
// 口径：这些端点全是「看状态、改状态」，错了不报错——页面显示可用、真调用熔断；或者手动解除
// 隔离只解了一半（tier 解了、provider 没解）。所以每条断言都钉到具体字段与调用参数。
//   M1 /api/model-health 合并三份快照，rate.snapshot 必须收到 cfg
//   M2 /api/model-picker 原样透传
//   M3 clear-quarantine：缺参 400；按 tier/provider 只清命中的；落盘 + 递增 epoch
//   M4 quarantine：缺 minutes 400；tier 与 provider 两条路；strikes 累加、冷却删除、until 精度
//   M5 /api/model-chain：会话并集/排序、四种链、issues 判据、sources 时间戳、异常 500
//   M6 persona-train / run：注入 loader、脚本缺失 500、spawn 参数（detached/unref/pid）
//   M7 hfapi-models：无 key 502、Bearer 头、非 JSON 走 rawPreview、请求异常 502
import { createModelChainRoutes } from '../src/console-routes/console-routes-model-chain.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };

const bodyReq = (payload, headers = {}) => ({
  method: 'POST',
  headers,
  async *[Symbol.asyncIterator]() { yield typeof payload === 'string' ? payload : JSON.stringify(payload); },
});
const getReq = (headers = {}) => ({ method: 'GET', headers });

const mk = (over = {}) => {
  const calls = { sendJson: [], log: [], save: 0, bump: 0, spawnArgs: [], rate: [] };
  const deps = {
    sendJson: (body, code) => calls.sendJson.push({ body, code }),
    log: (m) => calls.log.push(String(m)),
    cfg: { ownerQQ: '123', dsh: {} },
    state: { sessions: {} },
    fs: { existsSync: () => true },
    path: { resolve: (...a) => a.join('/'), join: (...a) => a.join('/') },
    spawn: () => ({ pid: 42, unref() {} }),
    fetch: async () => ({ status: 200, text: async () => '{"data":[]}' }),
    AbortController: globalThis.AbortController,
    __dirname: '/repo/src',
    readJsonSafe: () => ({}),
    readCredential: () => 'KEY',
    healthSnapshot: () => ({ tiers: [] }),
    concurrencySnapshot: () => ({}),
    chainRate: { snapshot: (o) => { calls.rate.push(o); return { q: 1 }; } },
    modelPickerSnapshot: () => ({ pick: 1 }),
    isTierBlocked: () => false,
    providerOf: (t) => String(t).split('/')[0],
    tiersOfProvider: () => [],
    modelTierQuarantine: new Map(),
    modelTierCooldown: new Map(),
    modelTierFailAt: new Map(),
    tierQuotaStrikes: new Map(),
    modelProviderQuarantine: new Map(),
    MODEL_CHAIN_STATE_PATH: '/state/model-chain-state.json',
    QUOTA_MONITOR_PATH: '/state/quota.json',
    resolveModelChain: () => [],
    modelChainIndexOf: () => 0,
    saveModelChainState: () => { calls.save += 1; },
    bumpModelSelectionEpoch: () => { calls.bump += 1; },
    loadPersonaTrain: async () => ({ buildDashboard: () => ({ ok: true, n: 1 }) }),
    ...over,
  };
  return { deps, calls, routes: createModelChainRoutes(deps) };
};
const hit = (routes, key) => routes[key];

// ── M1 health ────────────────────────────────────────────────────────────────
{
  const cfg = { ownerQQ: '1' };
  const hs = { tiers: [{ tier: 'a/b', score: 90 }] };
  const cs = { cap: 3 };
  const { routes, calls } = mk({ cfg, healthSnapshot: () => hs, concurrencySnapshot: () => cs });
  await hit(routes, 'GET /api/model-health')({ req: getReq() });
  const r = calls.sendJson[0];
  ok('M1 三份快照合并', r && r.body.tiers[0].tier === 'a/b' && r.body.concurrency.cap === 3 && r.body.rate.q === 1, JSON.stringify(r?.body));
  ok('M1b rate.snapshot 收到当前 cfg（不是空对象）', calls.rate.length === 1 && calls.rate[0].cfg === cfg, JSON.stringify(calls.rate[0]));
  // 非 GET 不处理
  const before = calls.sendJson.length;
  await hit(routes, 'GET /api/model-health')({ req: bodyReq({}) });
  ok('M1c 非 GET 不响应', calls.sendJson.length === before);
}

// ── M2 picker ────────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ modelPickerSnapshot: () => ({ pick: 7 }) });
  await hit(routes, 'GET /api/model-picker')({ req: getReq() });
  ok('M2 原样透传', calls.sendJson.length === 1 && calls.sendJson[0].body.pick === 7 && calls.sendJson[0].code === undefined, JSON.stringify(calls.sendJson[0]));
}

// ── M3 clear-quarantine ──────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'POST /api/model-chain/clear-quarantine')({ req: bodyReq({}) });
  const r = calls.sendJson[0];
  ok('M3 缺参 400 且不落盘', r.code === 400 && r.body.error === '需要 tier 或 provider' && calls.save === 0 && calls.bump === 0, JSON.stringify(r));
}
{
  const quar = new Map([['p1/m1', 1], ['p2/m2', 2]]);
  const cool = new Map([['p1/m1', 1], ['p2/m2', 2]]);
  const strikes = new Map([['p1/m1', 3], ['p2/m2', 4]]);
  const prov = new Map([['p1', 1], ['p2', 2]]);
  const { routes, calls } = mk({
    modelTierQuarantine: quar, modelTierCooldown: cool, tierQuotaStrikes: strikes, modelProviderQuarantine: prov,
  });
  await hit(routes, 'POST /api/model-chain/clear-quarantine')({ req: bodyReq({ provider: 'p1' }) });
  const r = calls.sendJson[0];
  ok('M3b 只清 provider 命中的 tier/冷却/厂商隔离',
    r.body.cleared.tiers.join() === 'p1/m1' && r.body.cleared.cooldowns.join() === 'p1/m1' && r.body.cleared.providers.join() === 'p1'
    && quar.has('p2/m2') && cool.has('p2/m2') && strikes.has('p2/m2') && prov.has('p2'), JSON.stringify(r.body));
  ok('M3c 落盘一次 + epoch 递增一次', calls.save === 1 && calls.bump === 1, `save=${calls.save} bump=${calls.bump}`);
  ok('M3d 日志含来源 console 与清空清单', calls.log.length === 1 && calls.log[0].includes('来源 console') && calls.log[0].includes('p1/m1'), calls.log[0]);
}
{
  const { routes, calls } = mk({ modelTierQuarantine: new Map([['p/m', 1]]), modelProviderQuarantine: new Map([['p', 1]]) });
  await hit(routes, 'POST /api/model-chain/clear-quarantine')({ req: bodyReq({ tier: 'p/m' }, { 'x-restart-source': 'cli' }) });
  ok('M3e tier 路径 + 来源取 header', calls.sendJson[0].body.cleared.tiers.join() === 'p/m' && calls.log[0].includes('来源 cli'), calls.log[0]);
}

{
  const prov = new Map([['p1', 1], ['p2', 2]]);
  const { routes, calls } = mk({ modelProviderQuarantine: prov });
  await hit(routes, 'POST /api/model-chain/clear-quarantine')({ req: bodyReq({ tier: 'p1/m1', provider: 'p1' }) });
  ok('M3f tier+provider 同时给：只解 providerOf(tier) 这一家', calls.sendJson[0].body.cleared.providers.join() === 'p1' && prov.has('p2') && !prov.has('p1'), JSON.stringify(calls.sendJson[0].body));
}

// ── M4 quarantine ────────────────────────────────────────────────────────────
{
  const { routes, calls } = mk();
  await hit(routes, 'POST /api/model-chain/quarantine')({ req: bodyReq({ tier: 'p/m' }) });
  ok('M4 缺 minutes 400 且不落盘', calls.sendJson[0].code === 400 && calls.save === 0, JSON.stringify(calls.sendJson[0]));
}
{
  const quar = new Map(); const cool = new Map([['p/m', 1]]); const strikes = new Map([['p/m', 2]]);
  const { routes, calls } = mk({ modelTierQuarantine: quar, modelTierCooldown: cool, tierQuotaStrikes: strikes });
  const t0 = Date.now();
  await hit(routes, 'POST /api/model-chain/quarantine')({ req: bodyReq({ tier: 'p/m', minutes: 5 }) });
  const r = calls.sendJson[0].body;
  const until = quar.get('p/m');
  ok('M4b tier 路径写入隔离', r.ok === true && r.tiers.join() === 'p/m' && typeof until === 'number');
  ok('M4c until = now + 5 分钟（±2s）', until >= t0 + 5 * 60000 && until <= Date.now() + 5 * 60000 + 2000, `${until - t0}`);
  ok('M4d strikes 累加、冷却删除', strikes.get('p/m') === 3 && !cool.has('p/m'), `strikes=${strikes.get('p/m')} cool=${cool.has('p/m')}`);
  ok('M4e 落盘 + 递增 epoch + 日志', calls.save === 1 && calls.bump === 1 && calls.log[0].includes('手动置隔离 5 分钟'), calls.log[0]);
}
{
  const quar = new Map();
  const { routes, calls } = mk({ modelTierQuarantine: quar, tiersOfProvider: () => [{ tier: 'p/a' }, { tier: 'p/b' }] });
  await hit(routes, 'POST /api/model-chain/quarantine')({ req: bodyReq({ provider: 'p', minutes: 1, reason: '欠费' }) });
  const r = calls.sendJson[0].body;
  ok('M4f provider 路径展开成各档', r.tiers.join() === 'p/a,p/b' && quar.size === 2 && calls.log[0].includes('原因 欠费'), calls.log[0]);
}

// ── M5 model-chain ───────────────────────────────────────────────────────────
{
  const readJsonSafe = (p) => (p === '/state/model-chain-state.json'
    ? { keys: { 'private:123': { demotedAt: 5 } }, savedAt: 9 }
    : {
      tiers: {
        'p/m': { kind: 'quota', ratio: 0.5, reqUsed: 3, reqLimit: 10, balance: 900, balanceUnit: '积分', balanceExpireAt: 1767225600000 },
        'x/y': { kind: 'hard' },
        'q/r': { kind: 'quota' },
        'f/g': { kind: 'fail' },
        'b/h': { kind: 'hard' },
      },
      lastRunAt: 7,
    });
  const { routes, calls } = mk({
    readJsonSafe,
    state: { sessions: { 'group:0': {}, 'private:123': {} } },
    resolveModelChain: (key) => (key === 'internal:0'
      ? [{ provider: 'i', model: 'm' }, { provider: 'q', model: 'r' }, { provider: 'f', model: 'g' }, { provider: 'b', model: 'h' }]
      : [{ provider: 'p', model: 'm' }, { provider: 'x', model: 'y' }]),
    modelChainIndexOf: (key) => (key === 'private:123' ? 1 : 0),
    healthSnapshot: () => ({ tiers: [{ tier: 'p/m', score: 88, streakBad: 1 }] }),
    isTierBlocked: (t) => t === 'p/m' || t === 'b/h',
    cfg: { ownerQQ: '123', dsh: { housekeepingChain: [{ provider: 'h', model: 'm' }] } },
  });
  await hit(routes, 'GET /api/model-chain')({ req: getReq() });
  const b = calls.sendJson[0].body;
  ok('M5 ok + 四个链', b.ok === true && b.profiles.map((p) => p.id).join() === 'group,private,internal,housekeeping', JSON.stringify(b.profiles?.map((p) => p.id)));
  const priv = b.profiles.find((p) => p.id === 'private');
  ok('M5b 私聊链 probeKey 用 ownerQQ', priv.tiers.length === 2 && b.profiles.find((p) => p.id === 'group').currentIndex === 0, JSON.stringify(priv));
  ok('M5c 会话并集 + 排序 + 当前档', b.stats.sessions === 2 && priv.currentIndexes.join() === '1', JSON.stringify(b.stats));
  ok('M5d 额度字段透出（积分/比率）', priv.tiers[0].balance === 900 && priv.tiers[0].ratio === 0.5 && priv.tiers[0].reqUsed === 3 && priv.tiers[0].balanceExpireAt === '1767225600000', JSON.stringify(priv.tiers[0]));
  // 健康分必须来自 healthSnapshot 的映射（healthMap 建错就是这里变 null，页面上「健康 0 分」）
  ok('M5d2 健康分与空字段兜底', priv.tiers[0].score === 88 && priv.tiers[0].detail === '' && priv.tiers[0].streakOk === 0 && priv.tiers[0].kind === 'quota', JSON.stringify(priv.tiers[0]));
  ok('M5e blocked 走 isTierBlocked + issues 命中', priv.tiers[0].blocked === true && b.stats.issues.some((i) => i.tier === 'p/m' && i.kind === 'quota' && i.blocked === true && i.streakBad === 1), JSON.stringify(b.stats.issues));
  // issues 的五个 or 支路各管一种：blocked / quota / hard / fail / streakBad>=2。
  // 少任何一支，页面上就有一种「坏档」静默消失——所以每个支路都单独喂一个只命中它的档。
  const allTiersInIssues = b.stats.issues.map((i) => i.tier).join();
  ok('M5e2 五条判据各管一种坏档', b.stats.issues.length === 5 && allTiersInIssues === 'p/m,x/y,q/r,f/g,b/h', allTiersInIssues);
  ok('M5f sources 时间戳', b.sources.chainSavedAt === 9 && b.sources.quotaProbeAt === 7, JSON.stringify(b.sources));
}
{
  const { routes, calls } = mk({ readJsonSafe: () => { throw new Error('磁盘坏了'); } });
  await hit(routes, 'GET /api/model-chain')({ req: getReq() });
  const r = calls.sendJson[0];
  ok('M5g 读失败 500 且带前缀', r.code === 500 && r.body.error.startsWith('模型链快照读取失败') && r.body.error.includes('磁盘坏了'), JSON.stringify(r.body));
}

// ── M6 persona-train ─────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ loadPersonaTrain: async () => ({ buildDashboard: () => ({ ok: true, scopes: 3 }) }) });
  await hit(routes, 'GET /api/persona-train')({ req: getReq() });
  ok('M6 仪表盘走注入 loader', calls.sendJson[0].body.scopes === 3 && calls.sendJson[0].body.ok === true, JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ loadPersonaTrain: async () => { throw new Error('模块炸了'); } });
  await hit(routes, 'GET /api/persona-train')({ req: getReq() });
  ok('M6b loader 抛错 500', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '模块炸了', JSON.stringify(calls.sendJson[0]));
}
{
  const spawned = [];
  const { routes, calls } = mk({
    spawn: (cmd, args, opt) => { spawned.push({ cmd, args, opt }); return { pid: 42, unref() {} }; },
  });
  await hit(routes, 'POST /api/persona-train/run')({ req: bodyReq({}) });
  const s = spawned[0];
  ok('M6c 触发跑批的 spawn 参数', s && s.args[0] === '/repo/src/../scripts/persona-train.mjs' && s.args.slice(1).join(' ') === 'daily --force'
    && s.opt.detached === true && s.opt.stdio === 'ignore' && s.opt.windowsHide === true && s.opt.cwd === '/repo/src/..', JSON.stringify(s));
  ok('M6d 回 started + pid', calls.sendJson[0].body.ok === true && calls.sendJson[0].body.started === true && calls.sendJson[0].body.pid === 42, JSON.stringify(calls.sendJson[0]));
  ok('M6e 日志留痕', calls.log[0].includes('[persona-train]'), calls.log[0]);
}
{
  const { routes, calls } = mk({ fs: { existsSync: () => false } });
  await hit(routes, 'POST /api/persona-train/run')({ req: bodyReq({}) });
  ok('M6f 脚本不存在 500', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === '训练脚本不存在', JSON.stringify(calls.sendJson[0]));
}
{
  const { routes, calls } = mk({ spawn: () => { throw new Error('spawn 失败'); } });
  await hit(routes, 'POST /api/persona-train/run')({ req: bodyReq({}) });
  ok('M6g spawn 抛错 500', calls.sendJson[0].code === 500 && calls.sendJson[0].body.error === 'spawn 失败', JSON.stringify(calls.sendJson[0]));
}

// ── M7 hfapi-models ──────────────────────────────────────────────────────────
{
  const { routes, calls } = mk({ readCredential: () => '' });
  await hit(routes, 'GET /api/diagnostics/hfapi-models')({ req: getReq() });
  const r = calls.sendJson[0];
  ok('M7 无 key 502 且点明变量名', r.code === 502 && r.body.ok === false && r.body.error.includes('HFAPI_API_KEY'), JSON.stringify(r.body));
}
{
  const seen = [];
  const { routes, calls } = mk({
    readCredential: () => 'SEC',
    fetch: async (u, o) => { seen.push({ u, o }); return { status: 200, text: async () => JSON.stringify({ data: [{ id: 'm1', owned_by: 'x', object: 'model', credits: 5 }, { noid: 1 }] }) }; },
  });
  await hit(routes, 'GET /api/diagnostics/hfapi-models')({ req: getReq() });
  const b = calls.sendJson[0].body;
  ok('M7b Bearer 头 + 只回元数据', seen[0].u === 'https://hfapi.cloud/v1/models' && seen[0].o.headers.Authorization === 'Bearer SEC' && b.count === 1 && b.models[0].id === 'm1' && b.models[0].credits === 5, JSON.stringify(b));
  ok('M7c 有数据时不给 rawPreview', b.rawPreview === undefined && b.httpStatus === 200, JSON.stringify(b));
}
{
  const txt = '<html>' + 'x'.repeat(900) + '</html>';
  const { routes, calls } = mk({ fetch: async () => ({ status: 502, text: async () => txt }) });
  await hit(routes, 'GET /api/diagnostics/hfapi-models')({ req: getReq() });
  const b = calls.sendJson[0].body;
  ok('M7d 非 JSON → rawPreview 截 800 且 count 0', b.count === 0 && b.rawPreview === txt.slice(0, 800) && b.httpStatus === 502, JSON.stringify(b).slice(0, 80));
}
{
  const { routes, calls } = mk({ fetch: async () => { throw new Error('网络断了'); } });
  await hit(routes, 'GET /api/diagnostics/hfapi-models')({ req: getReq() });
  ok('M7e 请求异常 502', calls.sendJson[0].code === 502 && calls.sendJson[0].body.error === '网络断了', JSON.stringify(calls.sendJson[0]));
}

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
if (fails.length) process.exit(1);